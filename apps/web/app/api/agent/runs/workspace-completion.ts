import { getActiveScenarioOverrides, parseValidationUnit, type VdtProject } from "@vdt-studio/vdt-core";
import { collectLiteralUserQuantities } from "@vdt-studio/vdt-agent-runtime";

export function baselineEditQuote(text: string, requested: number) {
  const quotes = collectLiteralUserQuantities([text]).quantities.filter(q => q.value === requested);
  return quotes.length === 1 ? quotes[0]?.quote : undefined;
}

type RequestedScenario = { kind: "scenario"; name: string; value?: number; nodeId?: string; unit?: string };
type RequestedInput = { kind: "baseline"; nodeId: string; value: number };
type Effect = RequestedScenario | RequestedInput | { kind: "version"; name: string };

const normalize = (text: string) => text.trim().normalize("NFC").toLowerCase();
const unquote = (text: string) => text.replace(/^["“«'](.+)["”»']$/u, "$1");
const number = (text: string) => Number(text.replace(",", "."));

// Compare only the same scale. Conversions and relative changes remain in
// the full dialogue. Keep percentage and fraction distinct.
function unitKey(unit: string) {
  const aliases = new Map([
    ["ч", "h"], ["час", "h"], ["часа", "h"], ["часов", "h"],
    ["т", "t"], ["тонна", "t"], ["тонны", "t"], ["тонн", "t"],
    ["кг", "kg"], ["мин", "min"], ["сек", "s"]
  ]);
  const expression = normalize(unit).replace(/\s+(?:per|в)\s+/gu, "/")
    .split("/").map(part => aliases.get(part.trim()) ?? part.trim()).join("/");
  const parsed = parseValidationUnit(expression, true, { requireKnownFiniteBasis: true });
  return parsed && Object.keys(parsed).length ? JSON.stringify(parsed) : undefined;
}

export function sameScale(suffix: string, unit: string | undefined) {
  if (!suffix.trim()) return true;
  if (!unit || /%|percent|процент/iu.test(suffix)) return false;
  const expected = unitKey(unit);
  return !!expected && unitKey(suffix) === expected;
}

export function uniqueInput(project: VdtProject, label: string) {
  const key = normalize(unquote(label.trim()));
  const matches = project.graph.nodes.filter(node => normalize(node.name) === key || normalize(node.id) === key);
  const node = matches.length === 1 ? matches[0] : undefined;
  return node?.type === "input" && !node.formula ? node : undefined;
}

/** This only checks explicit deliverables. It never creates a tool call, grants
 * permission, translates a unit, or infers a metric from an industry term. */
export function requestedWorkspaceEffects(prompt: string, initial: VdtProject): Effect[] {
  const effects: Effect[] = [];
  const text = prompt.trim().normalize("NFC");
  if (text.length > 8192 || text.includes("?")
    || /\d[.,]\d{3}(?!\d)|\d[.,]?\s+\d/u.test(text)
    || /\b(?:unless|if|instead|hypothetically|don't|do not|never)\b|(?:^|\s)(?:если|вместо|гипотетически|не|передумал|передумала)(?=\s|[.,!]|$)/iu.test(text)) return effects;
  const parts = text.split(/(?:[;!\n]|\.(?=\s|$)|,(?=\s)|\s+(?:and|и)\s+(?=(?:then\s+|затем\s+)?(?:create|save|создай|сохрани)\s))/iu);
  for (const part of parts) {
    const clause = part.trim().replace(/^(?:(?:please|then|затем|пожалуйста|далее|and|и)\s+){1,3}/iu, "");
    const edit = clause.match(/^(?:(?:in (?:the )?baseline|в базовом плане|в базе)\s+)?(?:change|update|измени|поменяй)\s+(?:(?:only|только)\s+)?(.{1,160}?)\s+(?:from|с)\s+(-?\d+(?:[.,]\d+)?)\s+(?:to|на)\s+(-?\d+(?:[.,]\d+)?)(?=\s|$|%)/iu);
    if (edit && !/(?:scenario|сценари|instead|вместо|без сохранения|do not save)/iu.test(text)) {
      const node = uniqueInput(initial, edit[1]!);
      const value = number(edit[3]!);
      const suffix = clause.slice(edit[0].length).trim();
      if (node && (node.baselineValue ?? node.value) === number(edit[2]!) && Number.isFinite(value)
        && sameScale(suffix, node.unit)) {
        effects.push({ kind: "baseline", nodeId: node.id, value });
      }
      continue;
    }
    const save = clause.match(/^(?:create|save|создай|сохрани)\s+(?:(?:a|the|new|новый|новую)\s+){0,2}(scenario|version|сценарий|версию)\s+(?:(?:called|named|под названием)\s+)?(.+)$/iu);
    if (!save) continue;
    const target = save[2]!.match(/^(?:["“«']([^"“”«»']{1,160})["”»']|([\p{L}\p{N}][\p{L}\p{N}_-]{0,159}))(?=$|\s+(?:with|using|с|со|and|и)\s+)(.*)$/iu);
    if (!target) continue;
    const name = (target[1] ?? target[2])!.trim();
    if (!name || (target[2] && /^(?:for|as|from|with|using|of|для|из|как|с|со)$/iu.test(name))) continue;
    if (/^(?:version|версию)$/iu.test(save[1]!)) {
      effects.push({ kind: "version", name });
      continue;
    }
    const effect: RequestedScenario = { kind: "scenario", name };
    // A single absolute override, optionally accompanied by an exact input
    // label. Relative changes and compound quantities need model clarification.
    const override = target[3]?.match(/^\s+(?:with|using|с|со)\s+([^\d+-]*?)(-?\d+(?:[.,]\d+)?)(?:\s+([^\d%+-]+))?$/iu);
    if (override && !/(?:increase|decrease|higher|lower|more|less|сниж|увелич|меньше|больше|(?<!\p{L})рост)/iu.test(override[0])) {
      const [unit = "", label] = (override[3] ?? "").split(/\s+of\s+/iu);
      const metric = uniqueInput(initial, label ?? override[1]!.replace(/\s*(?:=| at| of)\s*$/iu, ""));
      const value = number(override[2]!);
      if (Number.isFinite(value) && (metric ? sameScale(unit, metric.unit) : !unit || unitKey(unit))) {
        if (metric) effect.nodeId = metric.id;
        if (unit) effect.unit = unit;
        effect.value = value;
      }
    }
    effects.push(effect);
  }
  return effects;
}

function present(project: VdtProject, effect: RequestedScenario | RequestedInput) {
  if (effect.kind === "baseline") {
    const node = project.graph.nodes.find(node => node.id === effect.nodeId);
    return node?.type === "input" && !node.formula && (node.baselineValue ?? node.value) === effect.value;
  }
  const matches = project.scenarios.filter(scenario => normalize(scenario.name) === normalize(effect.name));
  if (matches.length !== 1) return false;
  if (effect.value === undefined) return true;
  const active = getActiveScenarioOverrides(project, matches[0]!);
  // With an unresolved label no individual override can be picked out of a
  // set just because its number happens to match.
  const candidates = effect.nodeId ? active.filter(entry => entry.nodeId === effect.nodeId) : active;
  const only = candidates.length === 1 ? candidates[0] : undefined;
  const node = only && project.graph.nodes.find(node => node.id === only.nodeId);
  return only?.value === effect.value && node?.type === "input" && !node.formula
    && sameScale(effect.unit ?? "", node.unit);
}

export function workspaceCompletionBlocker(prompt: string, initial: VdtProject, current: VdtProject,
  subsequent?: { answers: Record<string, unknown>; manualChanges: readonly unknown[] }) {
  // The opening wording cannot overrule a later clarification or manual correction.
  if (subsequent && (Object.keys(subsequent.answers).length || subsequent.manualChanges.length)) return;
  const required: Array<RequestedScenario | RequestedInput> = [];
  const missing: Effect[] = [];
  for (const effect of requestedWorkspaceEffects(prompt, initial)) {
    if (effect.kind === "version") {
      const saved = current.versions.some(version => normalize(version.name) === normalize(effect.name)
        && !initial.versions.some(original => original.id === version.id)
        && required.every(prior => present(version.projectSnapshot, prior)));
      if (!saved) missing.push(effect);
    } else {
      required.push(effect);
      if (!present(current, effect)) missing.push(effect);
    }
  }
  if (!missing.length) return;
  return {
    accepted: false as const,
    code: "WORKSPACE_EFFECTS_MISSING",
    payload: {
      message: "The current workspace does not satisfy the explicit request. Inspect the missing items. Complete only outstanding edits, then save any requested version including them. Ask if the scope is unclear.",
      missing: missing.slice(0, 12), missingCount: missing.length
    }
  };
}

/** Only a literal single-input change on the existing baseline qualifies.
 * A second instruction, a conditional, a different starting value or a
 * conflicting manual change leaves the full workspace dialogue available. */
export function focusedBaselineEdit(prompt: string, initial: VdtProject | undefined, current: VdtProject) {
  if (!initial || prompt.length > 400
    || !/^(?:please\s+)?(?:in (?:the )?baseline|в базовом плане|в базе)\s+(?:change|update|измени|поменяй)\s+(?:only|только)\s+/iu.test(prompt.trim())
    || /[?;:\n]|\b(?:if|unless|without|except|instead|compare|explain|version|export|excel|undo|or|not)\b|(?:^|\s)(?:если|пока|кроме|без|не|или|сравни|объясни|верси\p{L}*|экспорт\p{L}*|отмени)(?=\s|[.,!]|$)/iu.test(prompt)
    || prompt.match(/-?\d+(?:[.,]\d+)?/gu)?.length !== 2) return;
  const [effect, other] = requestedWorkspaceEffects(prompt, initial);
  if (other || effect?.kind !== "baseline") return;
  // An unrecognised follow-up can require additional tools even without a
  // second quantity. Only keep the small schema for save/recalculate/report.
  const [, ...followUps] = prompt.trim().split(/(?:[!.](?=\s|$)|,(?=\s))/u);
  for (const action of followUps.flatMap(part => part.trim().split(/\s+(?:and|и)\s+/iu))) {
    if (!action || /^(?:save(?: (?:the )?changes?)?|recalculate|сохрани(?: изменени[ея])?|пересчитай)$/iu.test(action)) continue;
    if (!/^(?:report|show|give|назови|покажи|сообщи)(?: [\p{L}_-]+){1,6}$/iu.test(action)) return;
  }
  const prior = initial.graph.nodes.find(node => node.id === effect.nodeId);
  const node = current.graph.nodes.find(node => node.id === effect.nodeId);
  if (!prior || !node || node.type !== "input" || node.goalSeek || node.formula?.trim()
    || node.name !== prior.name || node.unit !== prior.unit || (prior.baselineValue ?? prior.value) === effect.value) return;
  const value = node.baselineValue ?? node.value;
  if (value !== effect.value && value !== (prior.baselineValue ?? prior.value)) return;
  const quote = baselineEditQuote(prompt, effect.value);
  if (!quote) return;
  return { nodeId: node.id, name: node.name, unit: node.unit, current: value, requested: effect.value, quote };
}
