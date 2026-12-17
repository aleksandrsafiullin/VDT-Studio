import { z } from "zod";
import type { VdtProject } from "@vdt-studio/vdt-core";
import type { VdtAgentStartRequest } from "@vdt-studio/vdt-agent-runtime";
import type { IncomingKpiOptions } from "@vdt-studio/data-harness";

export function fileTargetOccupied(project: VdtProject, targetId: string) {
  const node = project.graph.nodes.find(item => item.id === targetId);
  return !!node && Boolean(node.formula?.trim() || node.dataMapping || Number.isFinite(node.baselineValue ?? node.value)
    || project.graph.edges.some(edge => edge.sourceNodeId === targetId));
}

/** The actor resolves an unpinned target in a populated tree. The host
 * supplies occupancy only when the request already identifies one KPI. */
export function fileTargetState(input: VdtAgentStartRequest["input"]) {
  if (!input.fileRequest) return;
  const { project, fileRequest: { targetNodeId } } = input;
  if (!project || !project.graph.nodes.length) return "empty";
  const id = targetNodeId ?? (project.graph.nodes.length === 1 ? project.rootNodeId : undefined);
  if (!id) return "resolve";
  return fileTargetOccupied(project, id) ? "occupied" : "empty";
}

// Input is a mapping, never an aggregate value, a path, a provider choice or an
// approval. The host owns file identity, validation and the arithmetic.
const column = z.string().min(1).max(500);
const label = z.string().trim().min(1).max(2000);
const node = z.string().min(1).max(160);
export const fileImportToolInput = z.object({
  nodeId: node.optional(),
  datasetId: node.optional(),
  tableId: node.optional(),
  categoryColumns: z.array(column).min(1).max(4).optional(),
  valueColumn: column.optional(),
  unit: z.enum(["seconds", "minutes", "hours", "days", "target"]).optional(),
  basis: z.enum(["period_total", "calendar_days", "operating_days", "entity_days"]).optional(),
  denominator: z.number().positive().optional(),
  dateColumn: column.optional(),
  period: z.object({ start: z.string().max(10), end: z.string().max(10) }).strict().optional(),
  eventIdColumn: column.optional(),
  rowFilter: z.object({ column, value: label }).strict().optional(),
  classification: z.object({ column, entries: z.array(z.object({ value: label, group: z.string().trim().min(1).max(200) }).strict()).max(200) }).strict().optional(),
  explanation: z.string().trim().min(1).max(1000).optional()
}).strict();

export type FileImportToolInput = z.infer<typeof fileImportToolInput>;

export const fileSuggestionSchema = z.object({
  mapping: fileImportToolInput.extend({ datasetId: node, nodeId: node }),
  contentHash: z.string().max(160),
  // Only the host issues a reference to a read-only comparison. No decision is stored here.
  existing: z.boolean(),
  comparison: z.object({ runId: node, reviewId: node, targetName: label }).strict().optional(),
  preview: z.object({
    revision: z.number().int().nonnegative(), digest: z.string().length(64), summary: z.string().max(4000)
  }).strict().optional()
}).strict();

export type FileSuggestion = z.infer<typeof fileSuggestionSchema>;

export function proposedMapping(mapping: FileImportToolInput): IncomingKpiOptions {
  const { valueColumn, unit, basis, denominator, tableId, categoryColumns, dateColumn, period, eventIdColumn, rowFilter, classification } = mapping;
  return {
    ...(tableId ? { tableId } : {}),
    ...(categoryColumns ? { categoryColumns } : {}),
    ...(valueColumn && unit ? { duration: { mode: "column", column: valueColumn, unit } } : {}),
    ...(basis ? { normalization: basis === "period_total" ? { mode: "period_total" } : { mode: "per_day", basis, denominator } } : {}),
    ...(dateColumn ? { dateColumn } : {}),
    ...(period ? { period } : {}),
    ...(eventIdColumn ? { eventIdColumn } : {}),
    ...(rowFilter ? { rowFilter } : {}),
    ...(classification ? { classification } : {}),
    confirmed: false
  };
}
