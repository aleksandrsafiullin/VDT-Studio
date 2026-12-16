import { createHash } from "node:crypto";
import { z } from "zod";
import { agentDataQuerySchema, aggregateAgentData } from "@vdt-studio/vdt-agent-runtime";
import { parseRetainedDataset, replayIncomingKpiRows, type DataTable } from "@vdt-studio/data-harness";
import { calculateGraph, extractFormulaReferences, type VdtIncomingKpiLineage, type VdtNode, type VdtProject } from "@vdt-studio/vdt-core";
import { assertFileIntegrity, DataApiError, type StoredDatasetFile } from "./store";

type AgentMetric = z.infer<typeof agentDataQuerySchema>["metrics"][number];
type Exclusion = { index: number; reason: "filter" | "period" | "category" };

export interface FileProofKpi {
  nodeId: string;
  name: string;
  unit: string;
  tableId: string;
  rowIndexes: number[];
  excludedRows?: Exclusion[] | undefined;
  savedValue: number | null;
  calculatedValue: number | null;
  difference: number | null;
  calculation: string;
  issue?: string | undefined;
  kind: "source" | "subtotal" | "dependent";
  /** Internal, never derived from a formula string in the workbook. */
  recipe?: { incoming: VdtIncomingKpiLineage } | { metric: AgentMetric; criteria?: Array<{ column: string; value: string }> };
}

export async function parseProofTables(file: StoredDatasetFile, signal?: AbortSignal): Promise<DataTable[]> {
  assertFileIntegrity(file);
  const parsed = await parseRetainedDataset({
    datasetId: file.datasetId, file: file.metadata, bytes: file.bytes, entryContext: { purpose: "incoming_kpis" }, signal
  });
  if (!parsed.tables.length || parsed.tables.some(t => t.truncated) || parsed.warnings.some(w => w.severity === "error")) {
    throw new DataApiError("The original source could not be read in full. Check the workbook layout and upload limits.", 422, "DATA_SOURCE_INCOMPLETE");
  }
  return parsed.tables;
}

const queryNote = z.object({
  contentHash: z.string(), query: agentDataQuerySchema, metric: z.string(), group: z.array(z.string()).max(3),
  totalRows: z.number().int(), matchedRows: z.number().int()
});

function findTable(tables: DataTable[], id: string) {
  const table = tables.find(t => t.tableId === id);
  if (!table || table.truncated || table.layoutIssue) throw new Error("Incomplete source table.");
  return table;
}

function measureDescription(lineage: VdtIncomingKpiLineage) {
  const { duration, rowFilter, path, period, dateColumn, factor, denominator, classification, normalization } = lineage;
  const measure = duration.mode === "column" ? duration.column : `${duration.endColumn} − ${duration.startColumn} (h)`;
  return [
    `SUM(${measure}) × ${factor} / ${denominator}`,
    ...(normalization.mode === "per_day" ? [normalization.basis] : []),
    ...(rowFilter ? [`${rowFilter.column} = ${rowFilter.value}`] : []),
    ...(period ? [`${dateColumn ?? (duration.mode === "column" ? "Extract" : "Interval")} ${period.start}…${period.end}`] : []),
    ...(classification ? [`Classification by ${classification.column}`] : []),
    ...path.map(p => `${p.column} = ${p.value || "(blank)"}`)
  ].join(" · ");
}

type Replayed = Pick<FileProofKpi, "tableId" | "calculatedValue" | "rowIndexes" | "excludedRows" | "recipe" | "calculation">;

function replayAgent(file: StoredDatasetFile, node: VdtNode, tables: DataTable[]): Replayed {
  const { query, metric, group, contentHash, totalRows, matchedRows } = queryNote.parse(JSON.parse(node.valueSource!.note ?? ""));
  const key = createHash("sha256").update(JSON.stringify(query)).digest("hex");
  if (node.valueSource?.catalogRef !== `${file.datasetId}:sha256:${key}` || contentHash !== file.metadata.contentHash ||
      query.datasetId !== file.datasetId || group.length !== (query.groupBy?.length ?? 0)) throw new Error("Stale data query.");
  const table = findTable(tables, query.tableId);
  const replay = aggregateAgentData(table, query);
  const selection = replay.rows.find(row => row.group.every((value, i) => group[i] === value));
  const result = selection?.values[metric];
  const measure = query.metrics.find(m => m.name === metric);
  if (result === undefined || !measure || replay.totalRows !== totalRows || replay.matchedRows !== matchedRows) throw new Error("Query no longer matches retained rows.");
  const rowIndexes: number[] = [];
  const excludedRows: Exclusion[] = [];
  table.rows.forEach((row, index) => {
    if (query.filters?.some(f => row[f.column] !== f.equals)) excludedRows.push({ index, reason: "filter" });
    else if (query.groupBy?.some((column, i) => row[column] !== group[i])) excludedRows.push({ index, reason: "category" });
    else rowIndexes.push(index);
  });
  if (selection?.rowCount !== rowIndexes.length) throw new Error("Wrong group size.");
  const fields = [measure.column, measure.denominatorColumn].filter(Boolean).join(", ") || "*";
  const calculation = [`${measure.operation}(${fields}) × ${measure.scale ?? 1}`,
    ...(query.filters ?? []).map(f => `${f.column} = ${f.equals}`), ...(query.groupBy ?? []).map((column, i) => `${column} = ${group[i]}`)].join(" · ");
  const criteria = [...(query.filters ?? []).map(f => ({ column: f.column, value: f.equals })),
    ...(query.groupBy ?? []).map((column, i) => ({ column, value: group[i]! }))];
  return { tableId: table.tableId, calculatedValue: result, rowIndexes, excludedRows, calculation, recipe: { metric: measure, criteria } };
}

function replayMapping(file: StoredDatasetFile, node: VdtNode, tables: DataTable[]): Replayed {
  const mapping = node.dataMapping!;
  const table = findTable(tables, mapping.tableId ?? "");
  const lineage = mapping.incomingKpi;
  if (lineage) {
    if (lineage.datasetId !== file.datasetId || lineage.contentHash !== file.metadata.contentHash ||
        lineage.tableId !== table.tableId || lineage.unit !== node.unit) throw new Error("The mapping has changed.");
    const { total, rowIndexes, excludedRows } = replayIncomingKpiRows(table, lineage);
    return { tableId: table.tableId, calculatedValue: total, rowIndexes, excludedRows, calculation: measureDescription(lineage), recipe: { incoming: lineage } };
  }
  // Legacy scalar mappings contain explicit operations. Never guess an older
  // incoming breakdown's unit, date or classifications from its display text.
  const op = mapping.aggregation;
  if (!op || op === "custom" || op === "ratio" || mapping.transform || mapping.filters?.length ||
      node.tags?.includes("incoming_kpi")) throw new Error("No replayable mapping.");
  const metric = { name: "measure", operation: op, ...(op === "count" && mapping.field === "*" ? {} : { column: mapping.field }) };
  const result = aggregateAgentData(table, { datasetId: file.datasetId, tableId: table.tableId, metrics: [metric] });
  const total = result.rows[0]?.values.measure;
  if (total === undefined) throw new Error("Missing source measure.");
  return { tableId: table.tableId, calculatedValue: total, rowIndexes: table.rows.map((_, i) => i),
    calculation: `${op}(${mapping.field})`, recipe: { metric } };
}

function difference(saved: number | null, calculated: number | null) {
  if (saved === null || calculated === null) return null;
  const diff = calculated - saved;
  return Math.abs(diff) < 1e-12 ? 0 : diff;
}

/** Workbook and file page use this exact same saved tree and immutable file.
 * Reapply direct measurements first, then the actual VDT formulas, never the
 * values of ancestors cached when the source was originally imported. */
export function buildFileProof(file: StoredDatasetFile, tables: DataTable[], project: VdtProject): FileProofKpi[] {
  assertFileIntegrity(file);
  const originals = calculateGraph(project).values;
  const sources = new Map(project.dataSources.map(s => [s.id, s.file]));
  const nodes = new Map(project.graph.nodes.map(n => [n.id, n]));
  // Older revisions may carry an original aggregate recipe after a nested
  // re-import. Every ancestor of that revised target must follow its current
  // formula. Keep the unaffected siblings' direct row evidence.
  const mappedTargets = new Set<string>();
  const references = new Map<string, string[]>();
  const consumers = new Map<string, string[]>();
  for (const node of nodes.values()) {
    if (node.tags?.includes("file_inactive") || node.status === "rejected") continue;
    const plan = node.dataMapping?.incomingKpi;
    if (plan) mappedTargets.add(plan.targetNodeId);
    if (!node.formula) continue;
    let refs: string[];
    try { refs = extractFormulaReferences(node.formula); } catch { continue; }
    references.set(node.id, refs);
    for (const ref of refs) {
      const ids = consumers.get(ref) ?? [];
      ids.push(node.id);
      consumers.set(ref, ids);
    }
  }
  const computed = new Set(mappedTargets);
  for (const id of computed) for (const parent of consumers.get(id) ?? []) computed.add(parent);
  const proofs = new Map<string, FileProofKpi>();
  const overrides: Record<string, number> = Object.create(null);
  // Do not retain up to 200 copies of each excluded row object on wide trees.
  const exclusions: Record<Exclusion["reason"], Exclusion[]> = { filter: [], period: [], category: [] };
  for (const node of nodes.values()) {
    if (node.tags?.includes("file_inactive")) {
      overrides[node.id] = 0;
      continue;
    }
    const mapping = node.dataMapping;
    const source = mapping && sources.get(mapping.sourceId);
    const agent = node.valueSource?.sourceTier === "uploaded_data" && node.valueSource.catalogRef?.startsWith(`${file.datasetId}:`);
    if (node.status === "rejected" || (node.formula && computed.has(node.id)) ||
        (!agent && source?.storageRef !== file.datasetId && mapping?.incomingKpi?.datasetId !== file.datasetId)) continue;
    const savedValue = originals[node.id] ?? null;
    const base = { nodeId: node.id, name: node.name, unit: node.unit ?? "", savedValue, kind: node.formula ? "subtotal" as const : "source" as const };
    try {
      if (!agent && (source?.contentHash !== file.metadata.contentHash || source.storageRef !== file.datasetId)) throw new Error("Wrong source version.");
      const replayed = agent ? replayAgent(file, node, tables) : replayMapping(file, node, tables);
      if (replayed.calculatedValue === null || !Number.isFinite(replayed.calculatedValue)) throw new Error("Invalid source value.");
      overrides[node.id] = replayed.calculatedValue;
      if (replayed.excludedRows) {
        replayed.excludedRows = replayed.excludedRows.map(row => exclusions[row.reason][row.index] ??= row);
      }
      proofs.set(node.id, { ...base, ...replayed, difference: difference(savedValue, replayed.calculatedValue) });
    } catch {
      proofs.set(node.id, { ...base, tableId: mapping?.tableId ?? "", rowIndexes: [], calculation: "", calculatedValue: null, difference: null,
        issue: "The saved mapping or file version could not be replayed. Review the original source and calculate a new preview." });
    }
  }
  if (!proofs.size) return [];
  const replay = calculateGraph(project, { overrides }).values;
  const visited = new Set<string>();
  function dependent(id: string): FileProofKpi | undefined {
    if (proofs.has(id)) return proofs.get(id);
    const node = nodes.get(id);
    const refs = references.get(id);
    if (!node?.formula || !refs || visited.has(id)) return;
    visited.add(id);
    const inputs = refs.map(dependent).filter((p): p is FileProofKpi => !!p);
    if (!inputs.length) return;
    const tableId = inputs.every(p => p.tableId === inputs[0]!.tableId) ? inputs[0]!.tableId : "";
    const rowIndexes = tableId ? [...new Set(inputs.flatMap(i => i.rowIndexes))].sort((a, b) => a - b) : [];
    const included = new Set(rowIndexes);
    const excludedRows = tableId ? inputs[0]!.excludedRows?.filter(item => !included.has(item.index)) : undefined;
    const savedValue = originals[id] ?? null;
    const calculatedValue = inputs.some(p => p.issue) ? null : replay[id] ?? null;
    const proof: FileProofKpi = {
      nodeId: id, name: node.name, unit: node.unit ?? "", calculation: node.formula,
      kind: mappedTargets.has(id) || node.tags?.includes("incoming_kpi_breakdown") ? "subtotal" : "dependent",
      tableId, rowIndexes, excludedRows, savedValue, calculatedValue, difference: difference(savedValue, calculatedValue),
      ...(calculatedValue === null ? { issue: "This formula is missing a verified input." } : {})
    };
    proofs.set(id, proof);
    return proof;
  }
  for (const id of nodes.keys()) dependent(id);
  return [...nodes.keys()].flatMap(id => proofs.get(id) ?? []);
}
