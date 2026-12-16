import type { VdtNode } from "@vdt-studio/vdt-core";
import type { DataTable } from "@vdt-studio/data-harness";
import { SOURCE_PAGE_SIZE, type FileAction, type FileHistory, type SourceInspection, type SourceKpi } from "@/lib/file-inspection";
import { openVdtStorageDatabase } from "../vdt/storage-database";
import { buildFileProof, parseProofTables } from "./file-proof";
import { readProofRevision } from "./file-revision";
import { ownerQuery, readDataOwner, readDatasetFileOwner, requireLocalFileRequest } from "./request-context";
import {
  checkAnalysisCancellation, DataApiError, fileAssociations, listSourceReviews, requireDataId, sourceDownloadUrl,
  withRetainedDatasetForAnalysis, type DataOwner, type DatasetFileOwner, type StoredDatasetFile
} from "./store";

type Proof = ReturnType<typeof buildFileProof>[number];
type Tree = ReturnType<typeof readProofRevision>;

function checkFile(source: StoredDatasetFile | undefined, query: URLSearchParams) {
  if (!source) throw new DataApiError("File not found.", 404, "DATASET_NOT_FOUND");
  if (source.metadata.contentHash !== query.get("hash")) {
    throw new DataApiError("This source version no longer matches the file. Reopen it from Files.", 409, "DATA_SOURCE_INTEGRITY_FAILED");
  }
  return source;
}

async function linkedTrees(owner: DatasetFileOwner, datasetId: string) {
  const { current, former } = await fileAssociations(owner, datasetId);
  const database = openVdtStorageDatabase(process.cwd());
  try {
    return database.listVdts(owner.projectId).filter(tree => current.has(tree.id) || former.has(tree.id))
      .map(tree => ({ vdtId: tree.id, name: tree.name, attached: current.has(tree.id) }))
      .sort((a, b) => Number(b.attached) - Number(a.attached) || a.name.localeCompare(b.name));
  } finally { database.close(); }
}

function calculationSteps(node: VdtNode | undefined): string[] {
  const map = node?.dataMapping?.incomingKpi;
  if (!map) return [];
  const steps: string[] = [];
  if (map.rowFilter) steps.push(`Include ${map.rowFilter.column} = ${map.rowFilter.value}`);
  if (map.period) steps.push(`${map.dateColumn ?? "Reporting period"} · ${map.period.start} – ${map.period.end}`);
  if (map.eventIdColumn) steps.push(`Checked unique IDs in ${map.eventIdColumn}`);
  if (map.classification) {
    const mapping = map.classification.entries.filter(entry => entry.group === map.path[0]?.value);
    if (mapping.length) steps.push(`Mapped ${map.classification.column} · ${mapping.map(item => item.value).join(", ")} → ${map.path[0]?.value}`);
  }
  if (map.path.length) steps.push(map.path.map(item => `${item.column} = ${item.value || "(blank)"}`).join(" → "));
  const measure = map.duration.mode === "column"
    ? `${map.duration.column} (${map.duration.unit === "target" ? "source units" : map.duration.unit})`
    : `${map.duration.endColumn} − ${map.duration.startColumn} (hours)`;
  const divisor = map.normalization.mode === "per_day"
    ? ` ÷ ${map.denominator} ${map.normalization.basis.replaceAll("_", " ")}` : "";
  steps.push(`Sum ${measure}${map.factor === 1 ? "" : ` × ${map.factor}`}${divisor} → ${map.unit}`);
  return steps;
}

function summarize(proof: Proof, node: VdtNode | undefined, table: DataTable | undefined): SourceKpi {
  const { nodeId, name, unit, tableId, savedValue, calculatedValue, difference, calculation, issue, kind } = proof;
  return { nodeId, name, unit, tableId, savedValue, calculatedValue, difference, calculation, issue, kind,
    included: proof.rowIndexes.length, total: table?.rows.length ?? 0, steps: issue ? [] : calculationSteps(node) };
}

function rowsPage(tables: DataTable[], proofs: Proof[], query: URLSearchParams): SourceInspection["page"] {
  const nodeId = query.get("nodeId") ?? undefined;
  const proof = nodeId ? proofs.find(item => item.nodeId === nodeId) : undefined;
  if (nodeId && !proof) {
    throw new DataApiError("The selected KPI is not linked to this file in the saved tree. Save the current tree and reopen it.", 409, "DATA_TARGET_NOT_FOUND");
  }
  const tableId = query.get("tableId") ?? proof?.tableId ?? tables[0]?.tableId;
  const table = tables.find(item => item.tableId === tableId);
  if (!table || (proof && (proof.tableId !== tableId || proof.issue))) {
    throw new DataApiError("No verifiable source rows for this KPI on the selected sheet.", 409, "DATA_TABLE_NOT_FOUND");
  }
  const offset = Number(query.get("offset") ?? 0);
  const scope = query.get("scope") ?? (proof ? "included" : "all");
  if ((!proof && scope !== "all") || !["all", "included", "excluded"].includes(scope)
      || !Number.isSafeInteger(offset) || offset < 0 || offset > table.rows.length) {
    throw new DataApiError("Choose a valid row range and filter.");
  }
  const selected = proof && new Set(proof.rowIndexes);
  const excluded = new Map(proof?.excludedRows?.map(row => [row.index, row.reason]));
  const rows: SourceInspection["page"]["rows"] = [];
  let total = 0;
  for (const [index, row] of table.rows.entries()) {
    const included = selected?.has(index);
    if ((scope === "included" && !included) || (scope === "excluded" && included)) continue;
    if (total++ < offset || rows.length >= SOURCE_PAGE_SIZE) continue;
    rows.push({
      number: table.sourceRows?.[index] ?? index + 2,
      cells: table.columns.map(column => row[column] ?? ""),
      status: !proof ? undefined : included ? "included" : excluded.get(index) ?? "category"
    });
  }
  return { tableId: table.tableId, columns: table.columns, rows, total, offset, scope: scope as SourceInspection["page"]["scope"], nodeId };
}

export async function inspectSource(request: Request, datasetId: string): Promise<SourceInspection> {
  requireLocalFileRequest(request);
  const query = new URL(request.url).searchParams;
  const owner = query.has("vdtId") ? readDataOwner(ownerQuery(request))! : readDatasetFileOwner(ownerQuery(request));
  if (query.has("revisionId") && !owner.vdtId) throw new DataApiError("A saved tree is required to review a revision.");
  return withRetainedDatasetForAnalysis(datasetId, owner, request.signal, async source => {
    const file = checkFile(source, query);
    const trees = await linkedTrees(owner, datasetId);
    const tables = await parseProofTables(file, request.signal);
    checkAnalysisCancellation(request.signal);
    const expectedRevisionId = query.has("revisionId") ? requireDataId(query.get("revisionId"), "revisionId") : undefined;
    const tree = owner.vdtId ? readProofRevision(owner as DataOwner, expectedRevisionId) : undefined;
    const proofs = tree ? buildFileProof(file, tables, tree.project) : [];
    const nodes = new Map(tree?.project.graph.nodes.map(node => [node.id, node]));
    return {
      file: { datasetId, hash: file.metadata.contentHash, name: file.metadata.fileName,
        uploadedAt: file.metadata.uploadedAt, download: sourceDownloadUrl(datasetId, owner) },
      trees,
      tree: tree && { vdtId: owner.vdtId!, revisionId: tree.revisionId, revisionNo: tree.revisionNo, name: tree.name, createdAt: tree.createdAt },
      kpis: proofs.map(proof => summarize(proof, nodes.get(proof.nodeId), tables.find(table => table.tableId === proof.tableId))),
      tables: tables.map(({ tableId, name, rows }) => ({ tableId, name, rowCount: rows.length })),
      page: rowsPage(tables, proofs, query)
    };
  });
}

const TOOL_TITLES: Record<string, string> = {
  "data.inspect": "Inspected source columns and example rows",
  "data.read_rows": "Read source rows",
  "data.aggregate": "Calculated an aggregate",
  "data.write_inputs": "Prepared KPI values",
  "data.open_file_import": "Opened a file review",
  "data.apply_file_branch": "Processed a file breakdown"
};

function sourceEvents(owner: DataOwner, file: StoredDatasetFile) {
  const database = openVdtStorageDatabase(process.cwd());
  try {
    return database.listSourceEvents(owner.projectId, owner.vdtId, file.datasetId, file.metadata.contentHash);
  } finally { database.close(); }
}

function savedTarget(tree: Tree, nodeId?: string) {
  return tree.project.graph.nodes.find(node => node.id === nodeId)?.name;
}

export async function inspectHistory(request: Request, datasetId: string): Promise<FileHistory> {
  requireLocalFileRequest(request);
  const query = new URL(request.url).searchParams;
  const owner = readDataOwner(ownerQuery(request))!;
  const revisionId = requireDataId(query.get("revisionId"), "revisionId");
  return withRetainedDatasetForAnalysis(datasetId, owner, request.signal, async source => {
    const file = checkFile(source, query);
    const { reviews, truncated } = await listSourceReviews(owner, datasetId, file.metadata.contentHash, request.signal);
    const tree = readProofRevision(owner, revisionId);
    const events = sourceEvents(owner, file);
    const actions: FileAction[] = reviews.map(review => {
      const target = savedTarget(tree, review.targetNodeId);
      const status = review.status === "succeeded" ? "validated for preview" : review.status.replaceAll("_", " ");
      const { coverage } = review;
      return {
        at: review.updatedAt, actor: review.usedModel ? "Agent" : "Import",
        title: `${target ?? "File mapping"} · ${status}`,
        detail: coverage ? `${coverage.includedRows} of ${coverage.totalRows} rows included` : "Source analysis",
        steps: [
          ...(review.categories.length ? [review.categories.join(" → ")] : []),
          ...(review.calculation ? [review.calculation] : []),
          ...review.operations
        ]
      };
    });
    for (const event of events.slice(0, 100)) {
      const tool = String(event.metadata?.toolName ?? "");
      if (!Object.hasOwn(TOOL_TITLES, tool)) continue;
      const steps = (event.metadata?.fileOperation as { steps?: unknown } | undefined)?.steps;
      actions.push({ at: event.createdAt, actor: "Agent", title: TOOL_TITLES[tool]!, detail: tool,
        steps: Array.isArray(steps) ? steps.filter((value): value is string => typeof value === "string") : [] });
    }
    return { actions: actions.sort((a, b) => b.at.localeCompare(a.at)), truncated: truncated || events.length > 100 };
  });
}
