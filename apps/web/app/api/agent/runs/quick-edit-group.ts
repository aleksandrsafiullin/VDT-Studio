import type { VdtProject } from "@vdt-studio/vdt-core";
import { quickEditCandidate, quickEditNeedsCalculation } from "./quick-edit-candidate";
import { baselineEditQuote } from "./workspace-completion";

type QuotedEdit = NonNullable<ReturnType<typeof quickEditCandidate>> & { quote: string };

const heading = /^(in\s+(?:the\s+)?baseline\s+|в\s+базовом\s+плане\s+|в\s+базе\s+)?(change|set|update|измени|поменяй|установи)\s+/iu;
const calculation = /^(?:recalculate|пересчитай|report|show|give|назови|покажи|сообщи)(?:\s|$)/iu;

/** The shared verb and scope are used only for the single-edit eligibility
 * check. Evidence always comes from the user's unexpanded text. */
export function quickEditGroup(prompt: string, initial: VdtProject, current: VdtProject, activeScenarioId?: string):
  { edits: QuotedEdit[]; needsCalculation: boolean } | undefined {
  if (prompt.length > 400 || /[\p{C}\p{Zl}\p{Zp}]/u.test(prompt)) return;
  const text = prompt.trim().replace(/^(?:please|пожалуйста),?\s+/iu, "").replace(/[.!]$/u, "");
  // Split only at list boundaries, preserving both decimal marks and the
  // original spacing inside every quoted fragment.
  const [list, sentence, extra] = text.split(/[.!]\s+/u);
  if (!list || extra !== undefined) return;
  const clauses = list.split(/[,;]\s+(?:(?:and|и)\s+)?|\s+(?:and|и)\s+/iu);
  const action = sentence ?? (calculation.test(clauses.at(-1)!) ? clauses.pop() : undefined);
  if (action !== undefined && (!calculation.test(action) || /[,;.!]|\s(?:and|и)\s/iu.test(action))) return;
  if (clauses.length < 2 || clauses.length > 3) return;
  const first = clauses[0]!.match(heading);
  if (!first) return;
  const baseline = first[1] ?? "";
  let verb = first[2]!;
  const edits: QuotedEdit[] = [];
  let needsCalculation = false;
  for (const clause of clauses) {
    const command = clause.match(heading);
    if (command?.[1] && !baseline) return;
    const body = clause.slice(command?.[0].length ?? 0);
    if (!body || /^(?:only|только)\s/iu.test(body) || /[.!]$/u.test(body)) return;
    // A repeated verb can also be the beginning of an input's name (e.g.
    // "Set Point"). Avoid choosing between two valid interpretations.
    if (command && edits.length && quickEditCandidate(baseline + verb + " " + clause, initial, current, activeScenarioId)) return;
    if (command) verb = command[2]!;
    const suffix = action && edits.length === clauses.length - 1 ? ". " + action : "";
    const instruction = (command?.[1] ? "" : baseline) + (command ? clause : verb + " " + clause) + suffix;
    const edit = quickEditCandidate(instruction, initial, current, activeScenarioId);
    if (!edit || edits.some(previous => previous.nodeId === edit.nodeId || previous.requested === edit.requested)) return;
    // A full-prompt excerpt can run into the next label. Require a unique
    // quantity globally and take its exact, clause-local excerpt.
    const quote = baselineEditQuote(clause, edit.requested);
    if (!quote || !prompt.includes(quote) || prompt.indexOf(quote) !== prompt.lastIndexOf(quote)
      || !baselineEditQuote(prompt, edit.requested)) return;
    edits.push({ ...edit, quote });
    needsCalculation = quickEditNeedsCalculation(instruction);
    if (needsCalculation !== !!suffix) return;
  }
  return { edits, needsCalculation };
}
