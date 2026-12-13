import { readNodeBaselineValue, type VdtProject } from "@vdt-studio/vdt-core";
import { sameScale, uniqueInput } from "./workspace-completion";

type QuickEditCandidate = { nodeId: string; name: string; unit?: string; current: number; requested: number };

function absoluteNumber(token: string) {
  // A single group of three may be a thousands separator. Fractions like
  // 0.125 are unambiguous. Never silently round the requested value.
  if (!/^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/u.test(token) || /^-?[1-9]\d{0,2}[.,]\d{3}$/u.test(token)) return;
  const decimal = token.replace(",", ".");
  const places = decimal.split(".")[1]?.length ?? 0;
  const value = Number(decimal);
  if (places <= 15 && Math.abs(value) <= Number.MAX_SAFE_INTEGER && value.toFixed(places) === decimal) return value;
}

function parseInstruction(prompt: string) {
  if (prompt.length > 400 || /[\p{C}\p{Zl}\p{Zp}]/u.test(prompt)) return;
  const text = prompt.trim().normalize("NFC").replace(/\s+/gu, " ")
    .replace(/^(?:please|пожалуйста),? /iu, "").replace(/[.!]$/u, "");
  const [edit, ...actions] = text.split(/(?:[!.,] | (?:and|и) )/iu);
  if (!edit) return;
  const match = edit.match(/^(in (?:the )?baseline )?(change|update|set) (?:only )?(.{1,160}?)(?: from (\S+))? (to) (\S+)(?: (.+))?$/iu)
    ?? edit.match(/^(в базовом плане |в базе )?(измени|поменяй|установи) (?:только )?(.{1,160}?)(?: с (\S+))? (на|в|равным) (\S+)(?: (.+))?$/iu);
  if (!match) return;
  const [, baseline, verb, label, from, relation, to, unit = ""] = match;
  if (!label || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_ -]*$/u.test(label)
    || (unit && !/^\p{L}+(?:(?: ?\/ ?| per | в )\p{L}+)?$/iu.test(unit))) return;
  const requested = absoluteNumber(to!);
  const previous = from === undefined ? undefined : absoluteNumber(from);
  if (requested === undefined || (from !== undefined && previous === undefined)) return;
  // "Измени на -5" may mean subtract five. An explicit starting value or
  // an assignment verb is required for negative Russian targets.
  if (/^(?:измени|поменяй)$/iu.test(verb!) && (relation?.toLowerCase() !== "на" || (requested < 0 && previous === undefined))) return;

  let calculate = false;
  let report: string | undefined;
  for (const action of actions) {
    if (/^(?:save(?: (?:the )?changes?)?|сохрани(?: изменени[ея])?)$/iu.test(action)) continue;
    if (/^(?:recalculate|пересчитай)$/iu.test(action)) {
      calculate = true;
      continue;
    }
    const output = action.match(/^(?:report|show|give|назови|покажи|сообщи) (?:the )?(?:new |новый |новую |новое )?([\p{L}_-]+(?: [\p{L}_-]+){0,5})$/iu);
    if (!output || report) return;
    report = output[1];
  }
  return { baseline, label, previous, requested, unit, report, needsCalculation: calculate || !!report };
}

export function quickEditNeedsCalculation(prompt: string): boolean {
  return parseInstruction(prompt)?.needsCalculation ?? false;
}

function reportMatchesRoot(project: VdtProject, report: string): boolean {
  const root = project.graph.nodes.find(entry => entry.id === project.rootNodeId);
  if (!root) return false;
  const name = root.name.normalize("NFC").toLowerCase();
  const monthly = /^(?:monthly |месячный )/u.test(report);
  if (monthly && !/(?:\/| per | в )\s*(?:months?|месяц|мес\.?)$/iu.test(root.unit?.trim() ?? "")) return false;
  if (report === name || report === root.id.toLowerCase()) return true;
  const metric = report.replace(/^(?:monthly |месячный )/u, "");
  if (/^(?:result|total|root kpi|результат|итог|корневой показатель)$/u.test(metric)) return true;
  // A request for output is not a generic request for any root value.
  return /^(?:output|выпуск)$/u.test(metric)
    && /^(?:monthly |месячный )?(?:production volume|output|production output|выпуск|объ[её]м производства)$/u.test(name);
}

function target(project: VdtProject, edit: NonNullable<ReturnType<typeof parseInstruction>>) {
  const node = uniqueInput(project, edit.label);
  if (!node || node.goalSeek || node.dataMapping || node.valueSource?.editableInDialog === false
    || node.valueStatus === "calculated" || node.valueStatus === "partially_calculable"
    || node.status === "rejected" || node.id === project.rootNodeId || uniqueInput(project, node.id) !== node
    || /%|percent|процент/iu.test(node.unit ?? "") || !sameScale(edit.unit, node.unit)) return;
  // Without an explicit baseline, a scenario override could be the intended target.
  if (!edit.baseline && (node.scenarioValue !== undefined
    || project.scenarios.some(scenario => scenario.overrides.some(entry => entry.nodeId === node.id)))) return;
  if (edit.report && !reportMatchesRoot(project, edit.report.toLowerCase())) return;
  const value = readNodeBaselineValue(node);
  if (value !== undefined && Number.isFinite(value)) return { node, value };
}

/** Eligibility only. The model must independently choose the operation,
 * input and value. A stale or ambiguous candidate stays in the full dialogue. */
export function quickEditCandidate(prompt: string, initial: VdtProject, current: VdtProject, activeScenarioId?: string): QuickEditCandidate | undefined {
  if (initial.id !== current.id || initial.rootNodeId !== current.rootNodeId) return;
  const edit = parseInstruction(prompt);
  if (!edit) return;
  // The editor selects the main comparison on open, even on the baseline
  // canvas. target() already excludes overrides for implicit baseline edits.
  // A different selected scenario requires an explicit baseline instruction.
  if (activeScenarioId && !edit.baseline) {
    for (const snapshot of [initial, current]) {
      const scenario = snapshot.scenarios.find(entry => entry.id === activeScenarioId);
      if (scenario ? !scenario.isMain : activeScenarioId !== "baseline") return;
    }
  }
  const before = target(initial, edit);
  if (!before || before.value === edit.requested || (edit.previous !== undefined && before.value !== edit.previous)) return;
  const now = target(current, edit);
  if (!now || now.node.id !== before.node.id || now.node.name !== before.node.name || now.node.unit !== before.node.unit
    || (now.value !== before.value && now.value !== edit.requested)) return;
  const { id: nodeId, name, unit } = now.node;
  return { nodeId, name, ...(unit === undefined ? {} : { unit }), current: now.value, requested: edit.requested };
}
