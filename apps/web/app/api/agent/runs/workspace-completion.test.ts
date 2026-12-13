import { readFileSync } from "node:fs";
import { importProjectJson, type VdtProject } from "@vdt-studio/vdt-core";
import { describe, expect, it } from "vitest";
import { focusedBaselineEdit, requestedWorkspaceEffects, workspaceCompletionBlocker } from "./workspace-completion";

const project = () => importProjectJson(readFileSync("eval/agent-autonomy/assets/workspace-legacy-manual.v1.json", "utf8"));
function addVersion(model: VdtProject, name: string) {
  model.versions.push({ id: "v1", name, createdAt: model.updatedAt, projectSnapshot: structuredClone(model) });
}

describe("workspace effects verified independently of model readiness", () => {
  it("requires the actual baseline edit even if an unrelated snapshot advertises that value", () => {
    const initial = project(), current = project();
    const request = "В базовом плане измени только Productivity с 2 на 2,7 т/ч. Сохрани изменение.";
    addVersion(current, "Productivity 2.7");
    expect(workspaceCompletionBlocker(request, initial, current)?.payload.missing)
      .toEqual([{ kind: "baseline", nodeId: "rate", value: 2.7 }]);
    const input = current.graph.nodes.find(node => node.id === "rate")!;
    input.value = input.baselineValue = 2.7;
    expect(workspaceCompletionBlocker(request, initial, current)).toBeUndefined();
  });

  it("checks the right input, a zero override and a version containing that scenario", () => {
    const initial = project(), current = project();
    const request = 'Create a scenario called “No stops” with Downtime at 0 and save a version named "Final plan".';
    addVersion(current, "Final plan");
    const change = { nodeId: "rate", value: 0 };
    current.scenarios.push({ ...current.scenarios[0]!, id: "no_stops", name: "No stops", isMain: false, overrides: [change] });
    expect(workspaceCompletionBlocker(request, initial, current)?.payload.missingCount).toBe(2);
    change.nodeId = "downtime";
    expect(workspaceCompletionBlocker(request, initial, current)?.payload.missing).toEqual([{ kind: "version", name: "Final plan" }]);
    current.versions = [];
    addVersion(current, "Final plan");
    expect(workspaceCompletionBlocker(request, initial, current)).toBeUndefined();
    expect(workspaceCompletionBlocker(request, current, current)?.payload.missingCount).toBe(1);
  });

  it.each(["What if I save a version called Test?", "Do not save a scenario named Test.",
    "Не создавай сценарий Stress.", "Сравни сценарий One с Two.", "Restore the version called Start of shift.",
    "Explain how to create a scenario called Demo.", "Change unknown from 3 to 4.", "Change Productivity from 99 to 4."])(
    "does not infer a missing action from %s", prompt => {
      expect(requestedWorkspaceEffects(prompt, project())).toEqual([]);
    });

  it("preserves an absolute override with an inflected label and rejects a different value", () => {
    const initial = project(), current = project();
    current.scenarios.push({ ...current.scenarios[0]!, id: "test", name: "Опыт", isMain: false,
      overrides: [{ nodeId: "downtime", value: 120 }] });
    expect(workspaceCompletionBlocker("Создай сценарий Опыт с простоем 90 ч.", initial, current)?.payload.missing)
      .toEqual([{ kind: "scenario", name: "Опыт", value: 90, unit: "ч" }]);
  });

  it("focuses only an explicit, unambiguous baseline change, and releases on conflicting changes", () => {
    const initial = project(), current = project();
    const prompt = "In the baseline change only Productivity from 2 to 3. Recalculate.";
    expect(focusedBaselineEdit(prompt, initial, current)).toMatchObject({ nodeId: "rate", current: 2, requested: 3, quote: expect.stringContaining("3") });
    expect(focusedBaselineEdit(prompt + " Save a version.", initial, current)).toBeUndefined();
    expect(focusedBaselineEdit(prompt + " Only if approved.", initial, current)).toBeUndefined();
    expect(focusedBaselineEdit(prompt + " Change Downtime from 100 to 60.", initial, current)).toBeUndefined();
    const rate = current.graph.nodes.find(node => node.id === "rate")!;
    rate.value = rate.baselineValue = 4;
    expect(focusedBaselineEdit(prompt, initial, current)).toBeUndefined();
  });

  it("cannot mistake a conversion, relative percent, or unknown scale for the stored number", () => {
    const original = project();
    const edit = "In the baseline change only Productivity from 2 to 3000 ";
    for (const unit of ["kg/h", "%", "widgets", "tonnes/day"]) {
      expect(focusedBaselineEdit(edit + unit, original, original)).toBeUndefined();
      expect(requestedWorkspaceEffects(edit + unit, original)).toEqual([]);
    }
    for (const unit of ["t/h", "т/ч", "тонн в час", "tonnes/hour"]) {
      expect(focusedBaselineEdit(edit + unit, original, original)).toMatchObject({ nodeId: "rate", requested: 3000 });
    }
  });

  it("keeps additional actions and ambiguous number separators out of the single-edit schema", () => {
    const original = project();
    const prompt = "В базовом плане измени только Productivity с 2 на 3 т/ч.";
    expect(focusedBaselineEdit(prompt + " Сохрани изменение и назови новый результат.", original, original)).toBeDefined();
    for (const extra of [" Удали ветку.", " Сохрани изменение и переименуй корень.", " Rename the root."]) {
      expect(focusedBaselineEdit(prompt + extra, original, original)).toBeUndefined();
    }
    for (const value of ["3,000", "3.000", "3, 5", "3 000"]) {
      expect(requestedWorkspaceEffects("In the baseline change only Productivity from 2 to " + value, original)).toEqual([]);
    }
  });

  it("never treats a disabled scenario override or an unrelated numeric match as proof", () => {
    const initial = project(), current = project();
    current.scenarios.push({ ...current.scenarios[0]!, id: "test", name: "A", isMain: false,
      overrides: [{ nodeId: "downtime", value: 0 }, { nodeId: "scheduled", value: 90 }] });
    expect(workspaceCompletionBlocker("Create scenario A with Downtime at 0.", initial, current)).toBeUndefined();
    expect(workspaceCompletionBlocker("Создай сценарий A с простоем 90 ч.", initial, current)).toBeDefined();
    current.graph.nodes.find(node => node.id === "downtime")!.fixedInScenario = true;
    expect(workspaceCompletionBlocker("Create scenario A with Downtime at 0.", initial, current)).toBeDefined();
  });

  it("does not insist on an earlier number after a later user correction", () => {
    const prompt = "Change Productivity from 2 to 3.";
    const initial = project(), current = project();
    const rate = current.graph.nodes.find(node => node.id === "rate")!;
    rate.value = rate.baselineValue = 4;
    expect(workspaceCompletionBlocker(prompt, initial, current)).toBeDefined();
    expect(workspaceCompletionBlocker(prompt, initial, current, { answers: { amount: 4 }, manualChanges: [] })).toBeUndefined();
    expect(workspaceCompletionBlocker(prompt, initial, current, { answers: {}, manualChanges: [{ value: 4 }] })).toBeUndefined();
  });

  it("does not guess a duplicate input by name", () => {
    const initial = project();
    initial.graph.nodes.push({ ...initial.graph.nodes.find(node => node.id === "rate")!, id: "other" });
    expect(requestedWorkspaceEffects("Change Productivity from 2 to 3.", initial)).toEqual([]);
  });
});
