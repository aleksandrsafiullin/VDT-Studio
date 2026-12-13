import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { VdtChangeSet, VdtProject } from "@vdt-studio/vdt-core";

export type MutationPreviewDecision = "allow" | "review" | "deny";

export interface MutationPreviewChange {
  kind: "project" | "node" | "edge" | "scenario" | "version" | "dataSource";
  id: string;
  action: "add" | "update" | "remove";
  fields: string[];
}

export interface MutationPreviewRisk {
  existingFormula: boolean;
  existingStructure: boolean;
  destructive: boolean;
  bulk: boolean;
  requiresApproval: boolean;
}

export interface MutationPreviewCheck {
  phase: "proposal" | "apply";
  proposalId: string;
  baseRevision: number;
  baseProject: VdtProject;
  previewProject: VdtProject;
  changeSet: VdtChangeSet;
  selectedChangeIds: string[];
  changes: MutationPreviewChange[];
  risk: MutationPreviewRisk;
  semanticReviewRequired?: true;
  /** Local identity only. The host also binds the current instruction and execution identity. */
  previewHash: string;
}

function changedFields<T extends object>(before: T | undefined, after: T | undefined): string[] {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter(key => key !== "updatedAt" && key !== "createdAt"
    && !isDeepStrictEqual(before?.[key as keyof T], after?.[key as keyof T])).sort();
}

/** Compare the host's actual candidate, including implicit edges, cleared values
 * and workspace effects that are absent from a graph-only change summary. */
export function projectChanges(base: VdtProject, preview: VdtProject): MutationPreviewChange[] {
  const changes: MutationPreviewChange[] = [];
  function compare<T extends { id: string }>(kind: MutationPreviewChange["kind"], before: T[], after: T[]) {
    const from = new Map(before.map(entry => [entry.id, entry]));
    const to = new Map(after.map(entry => [entry.id, entry]));
    for (const id of new Set([...from.keys(), ...to.keys()])) {
      const fields = changedFields(from.get(id), to.get(id));
      if (fields.length) changes.push({ kind, id, fields, action: !from.has(id) ? "add" : !to.has(id) ? "remove" : "update" });
    }
  }
  const { graph, scenarios, versions, dataSources, ...metadata } = base;
  const { graph: nextGraph, scenarios: nextScenarios, versions: nextVersions, dataSources: nextSources, ...nextMetadata } = preview;
  const fields = changedFields(metadata, nextMetadata);
  if (fields.length) changes.push({ kind: "project", id: base.id, action: "update", fields });
  compare("node", graph.nodes, nextGraph.nodes);
  compare("edge", graph.edges, nextGraph.edges);
  compare("scenario", scenarios, nextScenarios);
  compare("version", versions, nextVersions);
  compare("dataSource", dataSources, nextSources);
  return changes;
}

/** A subset may omit effects, but cannot expose a different intermediate
 * value hidden by a later edit to the same field in the original preview. */
export function matchesPresentedChanges(selected: MutationPreviewCheck, presented: VdtProject): boolean {
  const omitted = projectChanges(selected.previewProject, presented);
  return !selected.changes.some(change => omitted.some(other =>
    other.kind === change.kind && other.id === change.id &&
    (change.action !== "update" || other.action !== "update" || change.fields.some(field => other.fields.includes(field)))));
}

function previewRisk(
  opening: VdtProject | undefined,
  preview: VdtProject,
  base: VdtProject,
  changeSet: VdtChangeSet,
  changes: MutationPreviewChange[],
  priorKpiIds: readonly string[]
) {
  // The opening tree remains fixed during a multi-step build. A blank workspace
  // root and the nodes introduced by this run are draft construction.
  const original = new Map(opening?.graph.nodes.map(node => [node.id, node]));
  const root = opening && original.get(opening.rootNodeId);
  const populated = original.size > 1 || !!root?.formula?.trim() || !!root?.decompositionPlan
    || !!root?.dataMapping || !!root?.goalSeek || Number.isFinite(root?.baselineValue ?? root?.value);
  const edges = new Set(opening?.graph.edges.map(edge => edge.id));
  const nextEdges = new Map(preview.graph.edges.map(edge => [edge.id, edge]));
  const impacted = new Set(priorKpiIds);
  let existingFormula = false;
  let existingStructure = false;
  const command = changeSet.workspaceChange?.command.kind;
  let destructive = command === "restore" || command === "delete";

  for (const { kind, id, fields, action } of changes) {
    if (kind === "node") {
      const node = original.get(id);
      if (!node) continue;
      impacted.add(id);
      if (action === "remove") destructive = true;
      if (fields.includes("formula") && node.formula?.trim()) existingFormula = true;
      if (fields.includes("formula") && Number.isFinite(node.baselineValue ?? node.value)) existingStructure = true;
      if (populated && fields.some(key => ["type", "decompositionPlan", "goalSeek", "dataMapping", "fixedInScenario"].includes(key)
        || (key === "unit" && node.unit?.trim()))) existingStructure = true;
    } else if (kind === "edge" && populated) {
      const edge = nextEdges.get(id);
      if (edges.has(id) || (edge && (original.has(edge.sourceNodeId) || original.has(edge.targetNodeId)))) {
        existingStructure = true;
      }
    } else if (kind === "dataSource" && populated) {
      existingStructure = true;
    } else if (kind === "scenario" && fields.includes("overrides")) {
      const before = new Map(base.scenarios.find(item => item.id === id)?.overrides.map(item => [item.nodeId, item]));
      const after = new Map(preview.scenarios.find(item => item.id === id)?.overrides.map(item => [item.nodeId, item]));
      for (const nodeId of new Set([...before.keys(), ...after.keys()])) {
        if (original.has(nodeId) && !isDeepStrictEqual(before.get(nodeId), after.get(nodeId))) impacted.add(nodeId);
      }
    }
    if (action === "remove" && (kind === "version" || kind === "scenario" || kind === "dataSource")) destructive = true;
  }
  // Count the same original KPI only once. Splitting a wide edit into
  // multiple tool calls must not reset the compact group's three-input limit.
  const bulk = impacted.size > 3;
  const risk = { existingFormula, existingStructure, destructive, bulk,
    requiresApproval: existingFormula || existingStructure || destructive || bulk };
  return { risk, unconfirmedKpiIds: bulk ? [] : [...impacted] };
}

export function inspectMutationPreview(
  input: Omit<MutationPreviewCheck, "changes" | "risk" | "previewHash">,
  opening: VdtProject | undefined,
  priorKpiIds: readonly string[]
): MutationPreviewCheck & { unconfirmedKpiIds: string[] } {
  const { baseProject, previewProject, changeSet, baseRevision, selectedChangeIds, proposalId } = input;
  const changes = projectChanges(baseProject, previewProject);
  const assessed = previewRisk(opening, previewProject, baseProject, changeSet, changes, priorKpiIds);
  // The preview and application independently stamp new nodes. Retain exact
  // business values and the full base, including its timestamps, in the seal.
  let fingerprint: string | undefined;
  return {
    ...input, changes, ...assessed,
    // A simple edit needs no review identity. Avoid serializing large saved
    // version snapshots on the normal path when no caller consumes the hash.
    get previewHash() {
      if (fingerprint) return fingerprint;
      const graph = previewProject.graph;
      const nodes = graph.nodes.map(({ createdAt, updatedAt, ...node }) => node);
      const hash = createHash("sha256").update(JSON.stringify({
        proposalId, baseRevision, baseProject, changeSet, priorKpiIds, selectedChangeIds: [...selectedChangeIds].sort(),
        candidate: { ...previewProject, updatedAt: undefined, graph: { ...graph, nodes } }
      })).digest("hex");
      fingerprint = "sha256:" + hash;
      return fingerprint;
    }
  };
}
