import { productionVolumeProject, type VdtNode, type VdtProject } from "@vdt-studio/vdt-core";
import { describe, expect, it } from "vitest";
import { quickEditCandidate, quickEditNeedsCalculation } from "./quick-edit-candidate";

const project = () => structuredClone(productionVolumeProject);
const rate = (tree: VdtProject) => tree.graph.nodes.find(node => node.id === "nominal_rate")!;
const short = "Set Nominal Rate to 240";
const full = "В базовом плане измени только Nominal Rate с 220 на 240 тонн в час. Сохрани изменение и назови новый месячный выпуск.";
const expected = { nodeId: "nominal_rate", name: "Nominal Rate", unit: "tonnes/hour", current: 220, requested: 240 };

describe("quick edit eligibility", () => {
  it.each([
    short, "Поменяй Nominal Rate на 240", "Установи Nominal Rate на 240.", "Измени только nominal_rate с 220 на 240 т/ч",
    "Пожалуйста, в базе установи Nominal Rate равным 240. Сохрани изменение.",
    "Change nominal rate from 220 to 240", "Please set Nominal Rate to 240 tonnes per hour.",
    "In the baseline update only Nominal Rate from 220 to 240 t/h. Save the change."
  ])("identifies a single literal edit without requesting a report in %s", prompt => {
    const initial = project();
    expect(quickEditCandidate(prompt, initial, initial)).toEqual(expected);
    expect(quickEditNeedsCalculation(prompt)).toBe(false);
    expect(initial).toEqual(productionVolumeProject);
  });

  it.each([
    full, "Поменяй Nominal Rate на 240 и пересчитай.", "В базе измени только Nominal Rate с 220 на 240. Покажи новый результат.",
    short + " and show the new Production Volume.", short + ". Recalculate.",
    "In the baseline change only Nominal Rate from 220 to 240. Save and report the new monthly output."
  ])("keeps the requested verified calculation in %s", prompt => {
    expect(quickEditCandidate(prompt, project(), project())).toEqual(expected);
    expect(quickEditNeedsCalculation(prompt)).toBe(true);
  });

  it("accepts ordinary decimals, signed absolutes, zero, a value-only legacy input and an absent unit", () => {
    const initial = project();
    Object.assign(rate(initial), { baselineValue: undefined, value: 0.125, unit: undefined, name: "Показатель" });
    for (const [prompt, requested] of [
      ["Поменяй Показатель с 0,125 на 2,75", 2.75], ["Set Показатель to 0.0625", 0.0625],
      ["Change Показатель from 0.125 to 0", 0], ["Set Показатель to -2.5", -2.5],
      ["Установи Показатель в -2,5", -2.5], ["Измени Показатель с 0,125 на -1", -1]
    ] as const) {
      expect(quickEditCandidate(prompt, initial, initial))
        .toEqual({ nodeId: expected.nodeId, name: "Показатель", current: 0.125, requested });
    }
  });

  it("continues only while the same input has the original or explicitly requested value", () => {
    const initial = project(), current = project();
    for (const prompt of [short, full]) {
      rate(current).baselineValue = 240;
      expect(quickEditCandidate(prompt, initial, current)).toEqual({ ...expected, current: 240 });
      rate(current).baselineValue = 239;
      expect(quickEditCandidate(prompt, initial, current)).toBeUndefined();
    }
    expect(quickEditCandidate(short, initial, { ...initial, id: "another" })).toBeUndefined();
    expect(quickEditCandidate(short, initial, { ...initial, rootNodeId: "another" })).toBeUndefined();
  });

  it("requires a unique name or identifier in both snapshots", () => {
    for (const duplicate of [{ id: "other", name: "NOMINAL RATE" }, { id: "nominal_rate", name: "Other" },
      { id: "Nominal Rate", name: "Other", type: "calculated" as const }]) {
      const changed = project();
      changed.graph.nodes.push({ ...rate(changed), ...duplicate });
      expect(quickEditCandidate(short, project(), changed)).toBeUndefined();
      expect(quickEditCandidate(short, changed, project())).toBeUndefined();
    }
  });

  it("leaves unknown, non-editable, calculated, mapped and percentage inputs in the full dialogue", () => {
    const changes: Partial<VdtNode>[] = [
      { valueStatus: "unknown" }, { baselineValue: undefined }, { baselineValue: NaN }, { baselineValue: Infinity },
      { type: "calculated" }, { type: "assumption" }, { formula: "2 * 110" }, { valueStatus: "calculated" },
      { goalSeek: { targetNodeId: "production_volume", targetValue: 220 } }, { dataMapping: { sourceId: "s", field: "f" } },
      { status: "rejected" }, { valueSource: { editableInDialog: false } }, { unit: "%" }, { unit: "percent" }
    ];
    for (const change of changes) {
      const tree = project();
      Object.assign(rate(tree), change);
      expect(quickEditCandidate(short, tree, tree)).toBeUndefined();
      expect(quickEditCandidate(short, project(), tree)).toBeUndefined();
    }
  });

  it("does not silently retarget an edit after a unit, id or name change", () => {
    for (const change of [{ id: "other" }, { unit: "kg/h" }, { name: "nominal rate" }]) {
      const current = project();
      Object.assign(rate(current), change);
      expect(quickEditCandidate(short, project(), current)).toBeUndefined();
    }
  });

  it("does not substitute another measure or period for the requested output", () => {
    const tree = project(), root = tree.graph.nodes.find(n => n.id === tree.rootNodeId)!;
    root.unit = "tonnes/year";
    expect(quickEditCandidate(full, tree, tree)).toBeUndefined();
    root.name = "Monthly Output";
    expect(quickEditCandidate(short + " and show monthly output", tree, tree)).toBeUndefined();
    root.name = "Monthly Cost";
    root.unit = "USD/month";
    expect(quickEditCandidate(full, tree, tree)).toBeUndefined();
    expect(quickEditCandidate(short + " and show monthly output", tree, tree)).toBeUndefined();
    expect(quickEditCandidate(short + " and show monthly result", tree, tree)).toBeDefined();
    expect(quickEditCandidate(short + " and show Monthly Cost", tree, tree)).toBeDefined();
  });

  it("keeps an unrelated main comparison but avoids implicit edits in another scenario", () => {
    const tree = project();
    const main = tree.scenarios[0]!;
    expect(quickEditCandidate(short, tree, tree, main.id)).toEqual(expected);
    expect(quickEditCandidate(short, tree, tree, "missing")).toBeUndefined();
    main.isMain = false;
    expect(quickEditCandidate(short, tree, tree, main.id)).toBeUndefined();
    expect(quickEditCandidate(full, tree, tree, main.id)).toEqual(expected);
    main.id = "baseline";
    main.isMain = true;
    main.overrides.push({ nodeId: "nominal_rate", value: 215 });
    expect(quickEditCandidate(short, tree, tree, "baseline")).toBeUndefined();
  });

  it("requires explicit baseline scope when the target has a scenario override", () => {
    const tree = project();
    tree.scenarios[0]!.overrides.push({ nodeId: "nominal_rate", value: 215 });
    expect(quickEditCandidate(short, tree, tree)).toBeUndefined();
    expect(quickEditCandidate(short, project(), tree)).toBeUndefined();
    expect(quickEditCandidate(full, tree, tree)).toEqual(expected);
  });

  it.each([
    "Set Rate to 240", "Set Nominal Rate to 220", "Change Nominal Rate from 219 to 240",
    "Не меняй Nominal Rate на 240", "Измени Nominal Rate на 240, если можно", "Поменяй Nominal Rate на 240 в сценарии План",
    "Set Nominal Rate to 240?", "Set Nominal Rate to 240 if approved", "Do not set Nominal Rate to 240",
    "Change Nominal Rate by 240", "Увеличь Nominal Rate на 20", "Поменяй Nominal Rate на 20 процентов",
    "Измени Nominal Rate в 2", "Поменяй Nominal Rate на -20",
    "Set Nominal Rate to 240 and Planned Downtime to 80", short + ". Save a version.", short + " and show scenarios",
    short + ". Recalculate and export.", full + " Создай сценарий.", full + " Передумал, оставь 220.",
    "Set “Nominal Rate” to 240", '"Set Nominal Rate to 240"', "Поменяй «Nominal Rate» на 240",
    short + "\nDelete the root", short + "\u200b", short + " ".repeat(401)
  ])("does not narrow an ambiguous or compound request %s", prompt => {
    expect(quickEditCandidate(prompt, project(), project())).toBeUndefined();
  });

  it.each([
    "3,000", "3.000", "3 000", "3, 5", "3\u00a0000", "3'000", "3,000.75", "3.000,75", "240%", "240 %",
    "+20", "240 more", "2.4e2", "0x10", "NaN", "Infinity", "9007199254740993", "240.0000000000000001",
    "240 kg/h", "240 t/min", "240 widgets", "240 t/h*2", "240 kg/hour in t/h"
  ])("does not guess a number or convert a unit in %s", value => {
    expect(quickEditCandidate("Set Nominal Rate to " + value, project(), project())).toBeUndefined();
  });
});
