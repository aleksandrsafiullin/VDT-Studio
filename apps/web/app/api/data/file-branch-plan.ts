import { parseRetainedDataset, replayIncomingKpiRows, type DataDiscoveryRunSnapshot } from "@vdt-studio/data-harness";
import {
  calculateGraph, createVersionSnapshot, evaluateFormula, extractFormulaReferences, inspectDecompositionHierarchy, layoutGraph,
  previewChangeSet, validateGraph, type VdtNode, type VdtProject
} from "@vdt-studio/vdt-core";
import { compatibleFillTargets, isExistingFileBranch, type BranchDecision, type BranchRow, type FileBranchReview } from "@/lib/file-branch-review";
import { DataApiError, type StoredDatasetFile } from "./store";

function invalid(message: string): never {
  throw new DataApiError(message, 422, "FILE_BRANCH_INVALID");
}

/** A fill may leave an earlier import in place. Before mixing old and new groups,
 * prove that the same source cells would not be counted by two different inputs. */
export async function checkFillOverlap(project: VdtProject, file: StoredDatasetFile, review: FileBranchReview,
  matches: Record<string, string>, signal: AbortSignal) {
  const assigned = new Set(Object.values(matches));
  const leaves = new Set(review.existing.filter(row => row.leaf && !row.inactive).map(row => row.id));
  const inputs = project.graph.nodes.flatMap(node => {
    const plan = node.dataMapping?.incomingKpi;
    if (!leaves.has(node.id) || !plan || plan.contentHash !== file.metadata.contentHash) return [];
    const measure = plan.duration.mode === "column" ? [plan.duration.column] : [plan.duration.startColumn, plan.duration.endColumn];
    return [{ node, plan, key: JSON.stringify([plan.tableId, ...measure]) }];
  });
  const selected = new Set(inputs.filter(item => assigned.has(item.node.id)).map(item => item.key));
  const remaining = inputs.filter(item => !assigned.has(item.node.id) && selected.has(item.key));
  if (!remaining.length) return;
  const dataset = await parseRetainedDataset({ datasetId: file.datasetId, file: file.metadata, bytes: file.bytes,
    entryContext: { purpose: "incoming_kpis" }, signal });
  function rows({ plan }: typeof inputs[number]) {
    const table = dataset.tables.find(item => item.tableId === plan.tableId);
    if (!table) invalid("Reopen this file and verify the saved mapping.");
    try { return replayIncomingKpiRows(table, plan).rowIndexes; }
    catch { return invalid("Cannot compare the old and new source rows. Check the mapping before filling these inputs."); }
  }
  const used = new Map<string, Set<number>>();
  for (const item of inputs.filter(input => assigned.has(input.node.id))) {
    const ids = used.get(item.key) ?? new Set<number>();
    for (const id of rows(item)) ids.add(id);
    used.set(item.key, ids);
  }
  for (const item of remaining) if (rows(item).some(row => used.get(item.key)?.has(row))) {
    invalid(`Some selected rows already contribute to “${item.node.name}”. Review the matches to avoid counting them twice.`);
  }
}

/** Analysis is allowed to propose a hierarchy for one occupied KPI. The real target, its
 * revision and its descendants remain immutable until an authorized reconciliation. */
export function detachedBranch(project: VdtProject, targetNodeId: string): VdtProject {
  return { ...project, graph: {
    nodes: project.graph.nodes.map(node => {
      if (node.id === targetNodeId) return { ...node, formula: undefined, decompositionPlan: undefined };
      return node.decompositionPlan ? { ...node, decompositionPlan: undefined } : node;
    }),
    edges: project.graph.edges.filter(edge => edge.sourceNodeId !== targetNodeId)
  } };
}

function references(node: VdtNode): string[] {
  if (!node.formula?.trim()) return [];
  try { return extractFormulaReferences(node.formula); }
  catch { return invalid(`Check the formula in “${node.name}” before reviewing its links.`); }
}

export function describeBranch(project: VdtProject, snapshot: DataDiscoveryRunSnapshot): Omit<FileBranchReview, "base" | "id"> {
  const targetNodeId = snapshot.entryContext?.targetNodeId ?? "";
  const target = project.graph.nodes.find(node => node.id === targetNodeId);
  if (!target || !isExistingFileBranch(project, targetNodeId)) return invalid("Select a KPI with an existing breakdown.");
  const nodes = new Map(project.graph.nodes.map(node => [node.id, node]));
  const { values } = calculateGraph(project);
  const children = new Map<string, string[]>();
  for (const edge of project.graph.edges) {
    const items = children.get(edge.sourceNodeId) ?? [];
    items.push(edge.targetNodeId);
    children.set(edge.sourceNodeId, items);
  }
  const issues = new Set<string>();
  const ids = new Set<string>();
  const existing: BranchRow[] = [];
  function walk(id: string, path: string[]) {
    if (id === targetNodeId || ids.has(id)) return invalid("The existing branch has a cycle or more than one parent. Review its links first.");
    const node = nodes.get(id);
    if (!node) return invalid("A referenced KPI is missing. Reopen the tree and review its links.");
    ids.add(id);
    const next = [...path, node.name];
    existing.push({ id, path: next, value: values[id], unit: node.unit, formula: node.formula,
      leaf: !node.formula?.trim() && !children.get(id)?.length, inactive: node.tags?.includes("file_inactive") });
    for (const child of children.get(id) ?? []) walk(child, next);
  }
  for (const id of children.get(targetNodeId) ?? []) walk(id, []);
  const consumers = new Set<string>();
  for (const node of nodes.values()) {
    if (node.goalSeek && (ids.has(node.id) || node.id === targetNodeId || ids.has(node.goalSeek.targetNodeId))) {
      issues.add(`“${node.name}” uses back-calculation here. Resolve it before importing.`);
    }
    if (ids.has(node.id) || node.id === targetNodeId) continue;
    const deps = new Set([...(children.get(node.id) ?? []), ...references(node)]);
    if (deps.has(targetNodeId)) consumers.add(node.name);
    for (const dep of deps) if (ids.has(dep)) {
      issues.add(`“${nodes.get(dep)?.name}” is also used by “${node.name}”. Separate this shared KPI before changing the branch.`);
    }
  }
  const hierarchy = snapshot.incomingKpi?.hierarchy ?? [];
  const parents = new Set(hierarchy.map(item => item.parentNodeId));
  const proposed = hierarchy.map(item => ({ id: item.nodeId, path: item.path.map(part => part.value || "Unspecified (blank)"),
    unit: item.unit, value: item.baselineValue, leaf: !parents.has(item.nodeId) }));
  const proposedValue = hierarchy.reduce((sum, row) => row.parentNodeId === targetNodeId ? sum + (row.baselineValue ?? 0) : sum, 0);
  if (target.unit && proposed.some(row => row.unit?.trim() !== target.unit?.trim())) {
    issues.add(`Choose the same measurement basis as “${target.name}” (${target.unit}).`);
  }
  if (!Number.isFinite(proposedValue)) issues.add("The proposed total exceeds the supported numeric range.");
  return { targetNodeId, targetName: target.name, targetUnit: target.unit, currentValue: values[targetNodeId], proposedValue,
    existing, proposed, consumers: [...consumers], issues: [...issues],
    affectedOverrides: project.scenarios.reduce((count, scenario) => count
      + scenario.overrides.filter(item => ids.has(item.nodeId) || item.nodeId === targetNodeId).length, 0) };
}

function clearMapping(node: VdtNode) {
  if (node.tags?.includes("file_value_filled") && node.valueSource?.note && node.description?.endsWith(node.valueSource.note)) {
    const previousText = node.description.slice(0, -node.valueSource.note.length).trimEnd();
    if (previousText) node.description = previousText;
    else delete node.description;
  }
  delete node.dataMapping;
  delete node.valueSource;
  delete node.scenarioValue;
  delete node.value;
  delete node.baselineValue;
  // Former imported source text is retained on the checkpoint, never as current evidence.
  if (node.tags?.includes("incoming_kpi_breakdown")) delete node.description;
}

function zeroRetained(node: VdtNode, at: string) {
  clearMapping(node);
  const note = "Retained at zero by user choice. The file now supplies the active branch.";
  node.tags = [...new Set([...(node.tags ?? []), "file_inactive"])];
  node.baselineValue = 0;
  node.valueStatus = node.formula ? "calculated" : "user_provided_value";
  node.valueSource = { sourceTier: "user", acceptedByUserInDialog: true, note };
  if (node.type === "data_mapped") node.type = "input";
  node.status = "edited";
  node.updatedAt = at;
  if (!node.description?.includes(note)) node.description = [note, node.description].filter(Boolean).join("\n");
}

/** Keep old node IDs, names, edges and calculations where zeroing leaves suffices.
 * An inactive divisor or a constant can still fail or contribute a value. Freeze
 * just that calculation at zero and retain its original expression visibly. */
function settleInactiveFormulas(project: VdtProject, inactive: Set<string>) {
  // Every inactive input, including an intermediate KPI that will be frozen,
  // must be zero in the final graph. A one-pass calculation of the old formulas
  // could otherwise retain a parent that only cancels a non-zero child.
  const zeros = Object.fromEntries(Array.from(inactive, id => [id, 0]));
  for (const node of project.graph.nodes) {
    if (!inactive.has(node.id) || !node.formula) continue;
    const result = evaluateFormula(node.formula, zeros);
    if (result.value === 0 && result.references.every(ref => inactive.has(ref))) continue;
    node.description = [node.description, `Previous formula: ${node.formula}`].join("\n");
    delete node.formula;
    node.type = "input";
    node.valueStatus = "user_provided_value";
  }
}

/** A calculated ancestor's old row set is no longer proof of its subtotal.
 * Keep its formula and scenario overrides. Siblings retain their own evidence. */
function clearAncestorMappings(project: VdtProject, targetId: string, at: string) {
  const parents = new Map<string, VdtNode[]>();
  for (const node of project.graph.nodes) {
    for (const ref of references(node)) {
      const list = parents.get(ref) ?? [];
      list.push(node);
      parents.set(ref, list);
    }
  }
  const changed = new Set([targetId]);
  for (const id of changed) {
    for (const parent of parents.get(id) ?? []) {
      if (changed.has(parent.id)) continue;
      changed.add(parent.id);
      if (!parent.dataMapping?.incomingKpi) continue;
      clearMapping(parent);
      parent.updatedAt = at;
    }
  }
}

export function reconcileFileBranch(project: VdtProject, snapshot: DataDiscoveryRunSnapshot, review: FileBranchReview,
  decision: BranchDecision, matches: Record<string, string>) {
  const { targetNodeId, existing, proposed } = review;
  if (review.issues.length) invalid(review.issues[0]!);
  const change = snapshot.changeSetPreview;
  if (!change || !change.additions.length || !snapshot.incomingKpi?.coverage.complete || !snapshot.incomingKpi.options.confirmed
      || snapshot.incomingKpi.questions.length || snapshot.incomingKpi.blockingReasons.length
      || change.additions.length !== proposed.length || change.updates.length !== 1 || change.updates[0]?.nodeId !== targetNodeId
      || change.deletions.length || change.edgeChanges.length || change.workspaceChange) invalid("Recalculate and confirm the complete mapping first.");
  const original = structuredClone(project);
  const next = previewChangeSet(original, change);
  const at = new Date().toISOString();
  const oldIds = new Set(existing.map(item => item.id));
  const newIds = new Set(proposed.map(item => item.id));
  const source = next.graph.nodes.filter(node => newIds.has(node.id));
  if (source.length !== newIds.size || source.some(node => !node.dataMapping || !node.valueSource || !Number.isFinite(node.baselineValue))) {
    invalid("The source breakdown could not be verified.");
  }
  const touched = new Set<string>();
  const removed = new Set<string>();
  const target = next.graph.nodes.find(node => node.id === targetNodeId)!;
  if (decision === "fill") {
    const assigned = new Set<string>();
    for (const [sourceId, targetId] of Object.entries(matches)) {
      const row = proposed.find(item => item.id === sourceId && item.leaf);
      const imported = source.find(node => node.id === sourceId);
      const current = original.graph.nodes.find(node => node.id === targetId);
      if (!row || !imported || !current || assigned.has(targetId) || !compatibleFillTargets(review, row).some(item => item.id === targetId)) {
        invalid("Match each file value to one distinct existing input in the same unit.");
      }
      assigned.add(targetId);
      touched.add(targetId);
      clearMapping(current);
      Object.assign(current, { type: "data_mapped", baselineValue: imported.baselineValue, valueStatus: "calculated", status: "edited",
        valueSource: imported.valueSource, dataMapping: imported.dataMapping, updatedAt: at,
        tags: [...new Set([...(current.tags ?? []), "file_value_filled"])],
        description: [current.description, imported.description].filter(Boolean).join("\n") });
    }
    if (!assigned.size) invalid("Choose at least one input to fill.");
    next.graph = original.graph;
    // A previous file-derived group can no longer claim that its old rows explain a mixed total.
    const pending = [...assigned];
    while (pending.length) {
      const id = pending.pop()!;
      for (const node of next.graph.nodes) {
        if (touched.has(node.id) || !references(node).includes(id)) continue;
        if (node.id !== targetNodeId && !oldIds.has(node.id)) continue;
        touched.add(node.id);
        pending.push(node.id);
        if (node.dataMapping) clearMapping(node);
      }
    }
  } else {
    touched.add(targetNodeId);
    clearMapping(target);
    target.valueStatus = "calculated";
    target.status = "edited";
    target.updatedAt = at;
    for (const node of next.graph.nodes) {
      if (!oldIds.has(node.id)) continue;
      touched.add(node.id);
      if (decision === "replace") removed.add(node.id);
      else zeroRetained(node, at);
    }
    next.graph.nodes = next.graph.nodes.filter(node => !removed.has(node.id));
    next.graph.edges = next.graph.edges.filter(edge => !removed.has(edge.targetNodeId) && !removed.has(edge.sourceNodeId));
    if (decision === "zero") {
      for (const edge of next.graph.edges) if (oldIds.has(edge.targetNodeId)) edge.relation = "contextual_influence";
      settleInactiveFormulas(next, oldIds);
    }
    const plan = next.graph.nodes.find(node => node.id === next.rootNodeId)?.decompositionPlan;
    if (plan) {
      const active = targetNodeId === next.rootNodeId || plan.nodes.find(node => node.nodeId === targetNodeId)?.kind !== "context";
      plan.nodes = plan.nodes.filter(entry => !removed.has(entry.nodeId));
      for (const entry of plan.nodes) {
        if (oldIds.has(entry.nodeId)) Object.assign(entry, { kind: "context", rationale: "Retained at zero after file import." });
        if (entry.nodeId === targetNodeId && active) entry.kind = "calculated";
        if (entry.sharedWith) {
          entry.sharedWith = entry.sharedWith.filter(id => !touched.has(id));
          if (!entry.sharedWith.length) delete entry.sharedWith;
        }
      }
      for (const row of change.additions) {
        plan.nodes.push({ nodeId: row.nodeId, parentNodeId: row.parentNodeId, kind: active ? (row.formula ? "calculated" : "input") : "context",
          rationale: "Reviewed file breakdown." });
      }
      if (!active) for (const edge of next.graph.edges) if (newIds.has(edge.targetNodeId)) edge.relation = "contextual_influence";
    }
    const positions = layoutGraph(next.graph, next.rootNodeId, {
      existingPositions: new Map(project.graph.nodes.flatMap(node => node.position ? [[node.id, node.position] as const] : []))
    }).positions;
    for (const node of next.graph.nodes) if (newIds.has(node.id)) {
      const position = positions.get(node.id);
      if (position) node.position = position;
    }
  }
  clearAncestorMappings(next, targetNodeId, at);
  for (const scenario of next.scenarios) {
    scenario.overrides = scenario.overrides.filter(item => !touched.has(item.nodeId));
    if (scenario.comments) scenario.comments = scenario.comments.filter(item => !removed.has(item.nodeId));
    delete scenario.results;
  }
  const structural = validateGraph(next, next.rootNodeId, { purpose: "draft" });
  if (!structural.valid) invalid(structural.errors[0]?.message ?? "Invalid hierarchy.");
  if (next.graph.nodes.find(node => node.id === next.rootNodeId)?.decompositionPlan) {
    const hierarchy = inspectDecompositionHierarchy(next, "incremental_user_apply");
    if (!hierarchy.valid) invalid(hierarchy.errors[0] ?? "Review the decomposition plan.");
  }
  const calculations = calculateGraph(next);
  const result = calculations.values[targetNodeId];
  if (decision !== "fill" && (result === undefined || !Number.isFinite(result)
    || Math.abs(result - review.proposedValue) > 1e-9 * Math.max(1, Math.abs(review.proposedValue)))) {
    invalid("The branch total differs from the reviewed source rows.");
  }
  if (decision === "zero" && existing.some(item => calculations.values[item.id] !== 0)) invalid("A retained KPI could not be isolated at zero.");
  const priorErrors = new Set(calculateGraph(project).errors.map(item => JSON.stringify([item.nodeId, item.type])));
  const newError = calculations.errors.find(item => !priorErrors.has(JSON.stringify([item.nodeId, item.type])));
  if (newError) invalid(newError.message);
  const checkpoint = createVersionSnapshot(project, { name: `Before file import · ${review.targetName}`,
    description: `${snapshot.file.fileName} · ${decision} · ${review.id}`, taskType: "analyze_raw_dataset" });
  next.versions = checkpoint.versions;
  next.updatedAt = checkpoint.updatedAt;
  return next;
}
