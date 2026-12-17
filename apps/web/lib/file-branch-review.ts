import type { DataDiscoveryRunSnapshot } from "@vdt-studio/data-harness";
import { kpiCanonicalJson, type VdtProject } from "@vdt-studio/vdt-core";
import type { WorkspaceDraftBase } from "./vdt-storage-client";

export type BranchDecision = "replace" | "zero" | "fill";
export interface BranchRow {
  id: string;
  path: string[];
  unit?: string | undefined;
  value?: number | undefined;
  formula?: string | undefined;
  leaf: boolean;
  inactive?: boolean | undefined;
}

export interface FileBranchReview {
  id: string;
  base: WorkspaceDraftBase;
  targetNodeId: string;
  targetName: string;
  targetUnit?: string | undefined;
  currentValue?: number | undefined;
  proposedValue: number;
  existing: BranchRow[];
  proposed: BranchRow[];
  consumers: string[];
  affectedOverrides: number;
  issues: string[];
}

export type BranchSnapshot = DataDiscoveryRunSnapshot & { fileBranch?: FileBranchReview | undefined };

export function isExistingFileBranch(project: VdtProject, id: string) {
  return Boolean(project.graph.nodes.find(node => node.id === id)?.formula?.trim()
    || project.graph.edges.some(edge => edge.sourceNodeId === id));
}

/** The decision concerns the entire calculation, including formula users outside the subtree.
 * A card move can still be preserved in the editor when it is the sole draft difference. */
export function branchBasis(project: VdtProject) {
  return kpiCanonicalJson({
    ...project, updatedAt: undefined, versions: project.versions.map(version => version.id),
    graph: { ...project.graph, nodes: project.graph.nodes.map(node => ({ ...node, position: undefined, updatedAt: undefined })) }
  });
}

export function compatibleFillTargets(review: FileBranchReview, row: BranchRow) {
  return review.existing.filter(item => item.leaf && !item.inactive && item.unit?.trim() === row.unit?.trim());
}

export function suggestedFillMatches(review: FileBranchReview): Record<string, string> {
  const result: Record<string, string> = {};
  const key = (row: BranchRow) => JSON.stringify(row.path.map(label => label.trim().toLowerCase()));
  const leaves = review.proposed.filter(row => row.leaf);
  for (const row of leaves) {
    const matches = compatibleFillTargets(review, row).filter(item => key(row) === key(item));
    if (matches.length === 1 && leaves.filter(item => key(row) === key(item)).length === 1) result[row.id] = matches[0]!.id;
  }
  return result;
}

/** A generic affirmative only answers the original yes/no replacement question.
 * After matching inputs or asking for clarification, require a named action. */
export function readBranchAnswer(text: string, prompt: "replace-question" | "explicit-choice" = "replace-question"): BranchDecision | "cancel" | undefined {
  const answer = text.toLowerCase().replace(/ё/g, "е").replace(/[.,!;:—–-]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (/^(?:отмена|отмени|не надо|ничего не меняй|оставь как есть|нет|cancel|no|stop|keep as is)$/u.test(answer)) return "cancel";
  if (/^(?:(?:да )?замени(?:ть)?(?: (?:старые|существующие|текущие|их))?(?: ветки)?(?: (?:по файлу|на новые))?|удали старые и добавь новые|(?:yes )?replace(?: existing| old branches)?)$/u.test(answer)) return "replace";
  if (prompt === "replace-question" && /^(?:да(?: правильно| верно| все правильно| давай)?|все верно|yes(?: correct| that's right)?)$/u.test(answer)) return "replace";
  if (/^(?:заполни(?: только)? существующие(?: значения| ветки| показатели)?(?: без перестройки)?|обнови только значения|fill(?: existing(?: values)?)?|update values only)$/u.test(answer)) return "fill";
  const keep = /^(?:нет )?(?:(?:старые|существующие|текущие)(?: ветки)? (?:оставь|сохрани)|(?:оставь|оставить|сохрани)(?: старые| существующие| текущие| их)?(?: ветки)?) (?:просто )?(?:(?:с )?(?:нулем|нулями|нулевыми значениями)|(?:и )?(?:поставь|установи)(?: их| им)? (?:в )?(?:ноль|нуль|0)|(?:и )?обнули(?: их)?)(?: (?:и )?добавь новые(?: из (?:моего )?файла)?)?(?: а потом если нужно мы их удалим)?$/u;
  if (keep.test(answer) || /^(?:обнули (?:старые|существующие)(?: ветки)?(?: и добавь новые)?|keep(?: (?:the )?(?:old|existing)(?: branches)?)? at zero(?: and add new ones)?|zero)$/u.test(answer)) return "zero";
  return undefined;
}
