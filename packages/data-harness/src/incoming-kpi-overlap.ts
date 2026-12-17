import { parseFormula, type FormulaExpression, type VdtIncomingKpiLineage, type VdtProject } from "@vdt-studio/vdt-core";
import type { DataTable } from "./index";

type Group = { parent?: string; terms: Set<string> };
type Scope = Pick<VdtIncomingKpiLineage, "targetNodeId" | "duration" | "contentHash">;

// A sum is one partition. A ratio, product, difference or min/max separates
// partitions, even when it contains its own nested sums on either side.
function additiveGroups(id: string, formula: string): Group[] {
  const root: Group = { parent: id, terms: new Set() };
  const groups = [root];
  function visit(expression: FormulaExpression, group?: Group) {
    if (expression.type === "reference") group?.terms.add(expression.name);
    if (expression.type === "unary") visit(expression.expression);
    if (expression.type === "call") for (const arg of expression.args) visit(arg);
    if (expression.type === "binary") {
      if (expression.operator === "+") {
        if (!group) {
          group = { terms: new Set() };
          groups.push(group);
        }
        visit(expression.left, group);
        visit(expression.right, group);
      } else {
        visit(expression.left);
        visit(expression.right);
      }
    }
  }
  visit(parseFormula(formula), root);
  return groups;
}

function sameMeasure(a: Scope["duration"], b: Scope["duration"]) {
  if (a.mode === "column") return b.mode === "column" && a.column === b.column;
  return b.mode === "timestamps" && a.startColumn === b.startColumn && a.endColumn === b.endColumn;
}

/** Compare the reviewed full-table indices to active inputs in the same sum.
 * Walk up only from the target, then down sibling terms. Walking up from a
 * shared sibling would combine unrelated metrics. No comparison crosses VDTs. */
export function incomingKpiOverlap(
  project: VdtProject, table: DataTable, scope: Scope, selected: readonly number[],
  replay: (table: DataTable, lineage: VdtIncomingKpiLineage) => { rowIndexes: number[] }
): string | undefined {
  const active = project.graph.nodes.filter(node => node.status !== "rejected" && !node.tags?.includes("file_inactive"));
  const inputs = new Map(active.flatMap(node => {
    const plan = node.dataMapping?.incomingKpi;
    return !node.formula?.trim() && plan?.contentHash === scope.contentHash && plan.tableId === table.tableId
      ? [[node.id, { name: node.name, plan }] as const] : [];
  }));
  inputs.delete(scope.targetNodeId);
  if (!inputs.size) return;

  const parents = new Map<string, Group[]>();
  const children = new Map<string, Set<string>>();
  for (const node of active) {
    if (!node.formula?.trim()) continue;
    let groups: Group[];
    try { groups = additiveGroups(node.id, node.formula); }
    catch { continue; } // Invalid formulas are reported by graph validation.
    for (const group of groups) {
      if (group.parent) children.set(group.parent, group.terms);
      for (const term of group.terms) {
        const list = parents.get(term) ?? [];
        list.push(group);
        parents.set(term, list);
      }
    }
  }
  const path = new Set([scope.targetNodeId]);
  const siblings = new Set<string>();
  for (const id of path) {
    for (const group of parents.get(id) ?? []) {
      if (group.parent) path.add(group.parent);
      for (const term of group.terms) if (term !== id) siblings.add(term);
    }
  }
  const rows = new Set(selected);
  for (const id of siblings) {
    if (path.has(id)) continue;
    for (const child of children.get(id) ?? []) siblings.add(child);
    const input = inputs.get(id);
    if (!input) continue;
    try {
      if (!sameMeasure(scope.duration, input.plan.duration)) continue;
      const overlap = replay(table, input.plan).rowIndexes.filter(index => rows.has(index));
      if (overlap.length) {
        const example = overlap.slice(0, 3).map(index => table.sourceRows?.[index] ?? index + 2);
        return `Source rows ${example.join(", ")}${overlap.length > example.length ? "…" : ""} already contribute to “${input.name}” in this sum. Filter by category or period to avoid counting them twice.`;
      }
    } catch {
      return `Cannot verify the rows contributing to “${input.name}”. Review that source mapping before changing this sum.`;
    }
  }
}
