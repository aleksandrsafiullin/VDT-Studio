import { extractFormulaReferences, type VdtProject } from "@vdt-studio/vdt-core";

export interface SourceRef {
  datasetId: string;
  hash: string;
  name: string;
}

export interface FileTreeRef {
  vdtId: string;
  name: string;
  attached: boolean;
}

export interface SourceKpi {
  nodeId: string;
  name: string;
  unit: string;
  tableId: string;
  savedValue: number | null;
  calculatedValue: number | null;
  difference: number | null;
  calculation: string;
  issue?: string | undefined;
  kind: "source" | "subtotal" | "dependent";
  included: number;
  total: number;
  steps: string[];
}

export type FileRowScope = "all" | "included" | "excluded";
export interface SourceInspection {
  file: SourceRef & { uploadedAt: string; download: string };
  trees: FileTreeRef[];
  tree?: { vdtId: string; name: string; revisionId: string; revisionNo: number; createdAt: string } | undefined;
  kpis: SourceKpi[];
  tables: { tableId: string; name: string; rowCount: number }[];
  page: {
    nodeId?: string | undefined;
    tableId: string;
    columns: string[];
    scope: FileRowScope;
    offset: number;
    total: number;
    rows: { number: number; cells: string[]; status?: "included" | "category" | "period" | "filter" | undefined }[];
  };
}

export interface FileAction {
  at: string;
  actor: "Agent" | "Import" | "Review" | "User";
  decision?: { action: "replace" | "zero" | "fill"; revisionId: string; revisionNo: number };
  title: string;
  detail: string;
  steps: string[];
}

export interface FileHistory {
  actions: FileAction[];
  truncated: boolean;
}

export const SOURCE_PAGE_SIZE = 25;

export interface InspectQuery {
  projectId: string;
  hash: string;
  vdtId?: string | undefined;
  revisionId?: string | undefined;
  tableId?: string | undefined;
  nodeId?: string | undefined;
  scope?: FileRowScope | undefined;
  offset?: number | undefined;
}

export function sourceEndpoint(datasetId: string, path: "inspect" | "history" | "verification", query: InspectQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  return `/api/data/files/${encodeURIComponent(datasetId)}/${path}?${params}`;
}

/** Follow formula inputs too, so a user can trace the calculated parent or a
 * higher-level KPI. A URL or a path in a note is never a download location. */
export function fileSourcesForNode(project: VdtProject, nodeId: string): SourceRef[] {
  const sources = new Map(project.dataSources.map(source => [source.id, source.file]));
  const nodes = new Map(project.graph.nodes.map(node => [node.id, node]));
  const references = new Map<string, SourceRef>();
  function add(datasetId: unknown, hash: unknown, name: unknown) {
    if (typeof datasetId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(datasetId)
      || typeof hash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(hash)
      || typeof name !== "string" || !name) return;
    references.set(datasetId, { datasetId, hash, name });
  }
  const visited = new Set<string>();
  const pending = [nodeId];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    const node = nodes.get(id);
    if (!node) continue;
    const file = node.dataMapping && sources.get(node.dataMapping.sourceId);
    if (file && !node.tags?.includes("file_inactive")) add(file.storageRef, file.contentHash, file.fileName);
    const reference = node.valueSource;
    if (!node.tags?.includes("file_inactive") && reference?.sourceTier === "uploaded_data" && reference.note && reference.catalogRef) {
      try {
        const note = JSON.parse(reference.note) as { query?: { datasetId?: unknown }; contentHash?: unknown; fileName?: unknown };
        if (note?.query && note.query.datasetId === reference.catalogRef.split(":")[0]) {
          add(note.query.datasetId, note.contentHash, note.fileName);
        }
      } catch { /* Imported free text is not a replayable query. */ }
    }
    if (node.formula?.trim()) {
      try { pending.push(...extractFormulaReferences(node.formula)); }
      catch { /* The formula may still be under edit. */ }
    }
  }
  return [...references.values()];
}
