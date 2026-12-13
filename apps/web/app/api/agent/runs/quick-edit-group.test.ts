import { productionVolumeProject, type VdtNode, type VdtProject } from "@vdt-studio/vdt-core";
import { describe, expect, it } from "vitest";
import { quickEditGroup } from "./quick-edit-group";

const project = () => structuredClone(productionVolumeProject);
const node = (tree: VdtProject, id: string) => tree.graph.nodes.find(entry => entry.id === id)!;
const pair = "Set Nominal Rate to 240 and Planned Downtime to 30";
const triple = "В базовом плане измени Nominal Rate с 220 на 240 тонн в час, Planned Downtime с 40 на 30 и Yield Factor с 0,96 на 0,98. Пересчитай.";
const rate = { nodeId: "nominal_rate", name: "Nominal Rate", unit: "tonnes/hour", current: 220, requested: 240 };
const downtime = { nodeId: "planned_downtime", name: "Planned Downtime", unit: "hours/month", current: 40, requested: 30 };

describe("grouped baseline edit eligibility", () => {
  it("keeps verbatim clause evidence separate from inherited instructions", () => {
    const tree = project();
    expect(quickEditGroup(pair, tree, tree, tree.scenarios[0]!.id)).toEqual({
      edits: [
        { ...rate, quote: "Set Nominal Rate to 240" },
        { ...downtime, quote: "Planned Downtime to 30" }
      ],
      needsCalculation: false
    });
    expect(quickEditGroup(triple, tree, tree)).toEqual({
      edits: [
        { ...rate, quote: "на 240 тонн в час" },
        { ...downtime, quote: "на 30" },
        { nodeId: "yield_factor", name: "Yield Factor", unit: "1", current: 0.96, requested: 0.98, quote: "на 0,98" }
      ],
      needsCalculation: true
    });
    expect(tree).toEqual(productionVolumeProject);
  });

  it.each([
    ["Установи Nominal Rate на 240 и поменяй Planned Downtime на 30", false],
    ["Пожалуйста, измени nominal_rate с 220 на 240, planned_downtime на 30 и пересчитай.", true],
    ["В базе установи Nominal Rate равным 240 и Planned Downtime равным 30. Назови новый месячный выпуск.", true],
    ["Change Nominal Rate from 220 to 240 and set Planned Downtime to 30. Recalculate.", true],
    ["Please, update nominal_rate to 240 t/h; set planned_downtime to 30 hours/month!", false],
    [pair + " and show the new Production Volume.", true],
    [pair + ", report the new monthly output.", true]
  ] as const)("checks each clause and preserves calculation intent in %s", (prompt, needsCalculation) => {
    const result = quickEditGroup(prompt, project(), project());
    expect(result).toMatchObject({ edits: [rate, downtime], needsCalculation });
    for (const edit of result!.edits) expect(prompt).toContain(edit.quote);
  });

  it("retains exact spacing, zero, decimals and the requested order", () => {
    const prompt = "Set Planned Downtime to 0, Yield Factor  to 0.95, and update Nominal Rate to 240.5.";
    const result = quickEditGroup(prompt, project(), project());
    expect(result?.edits.map(({ nodeId, requested, quote }) => [nodeId, requested, quote])).toEqual([
      ["planned_downtime", 0, "Set Planned Downtime to 0"],
      ["yield_factor", 0.95, "Yield Factor  to 0.95"],
      ["nominal_rate", 240.5, "update Nominal Rate to 240.5"]
    ]);
  });

  it("preserves original Cyrillic evidence even when a label needs Unicode normalization", () => {
    const tree = project();
    node(tree, "nominal_rate").name = "Скорость";
    node(tree, "planned_downtime").name = "Простой";
    const label = "Простой".normalize("NFD");
    const prompt = "Измени Скорость на 235,5 и " + label + " на 19,5, пересчитай.";
    expect(quickEditGroup(prompt, tree, tree)).toMatchObject({
      needsCalculation: true,
      edits: [
        { nodeId: "nominal_rate", requested: 235.5, quote: "Измени Скорость на 235,5" },
        { nodeId: "planned_downtime", requested: 19.5, quote: label + " на 19,5" }
      ]
    });
  });

  it("does not choose between a repeated command and a literal label starting with a verb", () => {
    const tree = project();
    node(tree, "planned_downtime").name = "Point";
    node(tree, "calendar_time").name = "Set Point";
    expect(quickEditGroup("Set Nominal Rate to 240 and Set Point to 30", tree, tree)).toBeUndefined();
  });

  it("rechecks all original targets at every phase, including after the last write", () => {
    const initial = project(), current = project();
    for (const [id, value, values] of [
      ["nominal_rate", 240, [240, 40, 0.96]],
      ["planned_downtime", 30, [240, 30, 0.96]],
      ["yield_factor", 0.98, [240, 30, 0.98]]
    ] as const) {
      node(current, id).baselineValue = value;
      const group = quickEditGroup(triple, initial, current);
      expect(group?.edits.map(edit => edit.current)).toEqual(values);
      expect(group?.needsCalculation).toBe(true);
    }
    node(current, "planned_downtime").baselineValue = 31;
    expect(quickEditGroup(triple, initial, current)).toBeUndefined();
  });

  it("disables the whole group on a changed, ambiguous or ineligible second input", () => {
    const changes: Partial<VdtNode>[] = [
      { baselineValue: 39 }, { unit: "minutes/month" }, { unit: "%" }, { id: "replaced" }, { name: "Other" },
      { valueSource: { editableInDialog: false } }, { dataMapping: { sourceId: "s", field: "f" } },
      { type: "calculated" }, { formula: "calendar_time / 10" }, { status: "rejected" }
    ];
    for (const change of changes) {
      const current = project();
      Object.assign(node(current, "planned_downtime"), change);
      expect(quickEditGroup(pair, project(), current), JSON.stringify(change)).toBeUndefined();
    }
    const duplicate = project();
    duplicate.graph.nodes.push({ ...node(duplicate, "planned_downtime"), id: "copy" });
    expect(quickEditGroup(pair, duplicate, project())).toBeUndefined();
    expect(quickEditGroup(pair, project(), duplicate)).toBeUndefined();
    expect(quickEditGroup(pair, project(), { ...project(), id: "other" })).toBeUndefined();
  });

  it("requires baseline scope for every conflicting comparison", () => {
    const tree = project(), main = tree.scenarios[0]!;
    const conflicting = "set Nominal Rate to 240 and Unplanned Downtime to 75";
    expect(quickEditGroup(conflicting, tree, tree, main.id)).toBeUndefined();
    expect(quickEditGroup("In the baseline " + conflicting, tree, tree, main.id)?.edits[1])
      .toMatchObject({ nodeId: "unplanned_downtime", current: 80, requested: 75, quote: "Unplanned Downtime to 75" });
    main.overrides.push({ nodeId: "planned_downtime", value: 35 });
    expect(quickEditGroup(pair, project(), tree, main.id)).toBeUndefined();
    main.isMain = false;
    expect(quickEditGroup(pair, tree, tree, main.id)).toBeUndefined();
    expect(quickEditGroup(triple, tree, tree, main.id)?.edits).toHaveLength(3);
  });

  it.each([
    "Set Nominal Rate to 240", pair + ", Yield Factor to 0.95 and Calendar Time to 700",
    "Nominal Rate to 240 and Planned Downtime to 30", "Set only Nominal Rate to 240 and Planned Downtime to 30",
    "Set Nominal Rate to 240 and nominal_rate to 235", "Set Nominal Rate to 240 and Nominal Rate to 240",
    "Set Nominal Rate to 240 and Planned Downtime to 240", "Set Nominal Rate from 220 to 240 and Planned Downtime to 220",
    "Set Nominal Rate from 219 to 240 and Planned Downtime to 30", "Set Nominal Rate to 240 and Planned Downtime to 40",
    "Set Nominal Rate to 240 and Downtime to 30", "Set Nominal Rate to 240 and Working time to 30",
    "Set Nominal Rate to 240 and Planned Downtime to 30 minutes/month", "Set Nominal Rate to 240 kg/h and Planned Downtime to 30",
    "Set Nominal Rate to 240 and Yield Factor to 98%", "Set Nominal Rate to 240 and Planned Downtime to 1,000",
    "Измени Nominal Rate на 240 и Planned Downtime на -5", "Установи Nominal Rate на 240, измени Planned Downtime в 2",
    "Установи Nominal Rate на 240 и Planned Downtime с 40 в 0", // «в 0» is too short to prove the value.
    "Set Nominal Rate to 240 and in the baseline set Planned Downtime to 30", pair + " in scenario A",
    "Set Nominal Rate to 240 or Planned Downtime to 30", "Don't " + pair, pair + "?", pair + " if approved",
    pair + " and create a version", pair + " and show scenarios", pair + ". Show the monthly cost.",
    pair + ". Recalculate and export.", pair + ". Recalculate. Then delete the root.", pair + " and save as Plan",
    "Set Nominal Rate to 240, recalculate and set Planned Downtime to 30", pair + " и пересчитай, если можно",
    pair + "\n", pair + "\u200b", pair + " ".repeat(401)
  ])("keeps the full dialogue for %s", prompt => {
    expect(quickEditGroup(prompt, project(), project())).toBeUndefined();
  });
});
