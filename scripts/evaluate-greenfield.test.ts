import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VdtBuilderSession } from "../packages/vdt-core/src/index";
import { evaluateGreenfield } from "./evaluate-greenfield.mjs";

const data = (kind: string) => JSON.parse(readFileSync(new URL("../eval/agent-autonomy/greenfield-" + kind + ".v1.json", import.meta.url), "utf8"));
const entries = data("requests").cases;
const oracles = data("oracles").cases;
const entry = entries.find((e: { id: string }) => e.id === "assembly-en");

function fixture(formula = "min(filling, labelling) * hours") {
  const builder = new VdtBuilderSession();
  builder.createDraft({ projectTitle: entry.setup.rootKpi, ...entry.setup });
  const initial = builder.getProject();
  const saved = structuredClone(initial);
  const root = saved.graph.nodes[0]!;
  const inputs = [
    ["filling", "units/hour", 690, "690 units/hour for filling"],
    ["labelling", "units/hour", 540, "540 units/hour for labelling"],
    ["hours", "hours", 7, "7 hours per shift"]
  ] as const;
  for (const [id, unit, baselineValue, note] of inputs) {
    saved.graph.nodes.push({ ...root, id, type: "input", name: id, unit, baselineValue,
      valueStatus: "user_provided_value", valueSource: { sourceTier: "user_input", note } });
    saved.graph.edges.push({ id: "edge_" + id, sourceNodeId: root.id, targetNodeId: id, relation: "multiplicative_driver" });
  }
  root.formula = formula;
  root.decompositionPlan = { goal: entry.setup.rootKpi, version: 1,
    nodes: inputs.map(([nodeId]) => ({ nodeId, kind: "input", parentNodeId: root.id })) };
  return {
    id: entry.id, prompt: entry.prompt, initial, saved, status: "succeeded", reloadedStatus: "succeeded",
    revisions: 1, writes: [{ ms: 500 }], options: { reviewComplexChanges: true }, reviewRequested: true, treeReview: "accepted",
    events: [{ verdict: "pass", ms: 450 }], reportPersisted: true, finalReport: "3,780 units.",
    receipt: { state: "final_persisted", outcome: "calculated_baseline", rootValue: 3780 }
  };
}

describe("offline greenfield checks", () => {
  it("keeps public facts and evaluation probes in separate files", () => {
    expect(data("oracles").evaluator_only).toBe(true);
    expect(entries.map((row: { id: string }) => row.id).sort()).toEqual(Object.keys(oracles).sort());
    for (const row of entries) {
      expect(Object.keys(row).sort()).toEqual(["id", "persona", "prompt", "setup"]);
      expect(Object.keys(row.setup).sort()).toEqual(["industry", "rootKpi", "timePeriod", "unit"]);
    }
    const source = readFileSync(new URL("./live-greenfield.mjs", import.meta.url), "utf8");
    expect(source).not.toMatch(/greenfield-oracles|evaluate-greenfield/);
  });

  it("checks extended totals and all eight input changes independently of the generated tree", () => {
    const requests = data("requests.extended").cases;
    const answers = data("oracles.extended");
    expect(answers.evaluator_only).toBe(true);
    const formulas: Record<string, (v: Record<string, number>) => number> = {
      "retail-ru": v => (v.shipped! - v.returned!) * v.price! + v.marketplace!,
      "support-en": v => (v.chats! * v["chat minutes"]! + v.calls! * v["call minutes"]!) / (v.chats! + v.calls!)
    };
    expect(requests.map((r: { id: string }) => r.id).sort()).toEqual(Object.keys(formulas).sort());
    for (const { id } of requests) {
      const expected = answers.cases[id];
      const probes: [string, [number, number, number]][] = Object.entries(expected.probes);
      expect(probes).toHaveLength(4);
      const base = Object.fromEntries(probes.map(([role, [value]]) => [role, value]));
      expect(new Set(Object.values(base)).size).toBe(4);
      expect(formulas[id]!(base)).toBe(expected.total);
      for (const [role, [, next, wanted]] of probes) {
        expect(formulas[id]!({ ...base, [role]: next })).toBeCloseTo(wanted, 8);
      }
    }
  });

  it("changes both sides of a serial bottleneck without editing the saved tree", () => {
    const capture = fixture();
    const original = structuredClone(capture.saved);
    const result = evaluateGreenfield(entry, oracles[entry.id], capture);
    expect(result).toMatchObject({ total: 3780, falseSuccess: false, failures: [],
      probes: [{ actual: 3290 }, { actual: 4830 }, { actual: 4320 }] });
    expect(capture.saved).toEqual(original);
  });

  it("detects an omitted bottleneck even if the saved baseline and the reported result agree", () => {
    const result = evaluateGreenfield(entry, oracles[entry.id], fixture("labelling * hours"));
    expect(result).toMatchObject({ total: 3780, falseSuccess: true });
    expect(result.failures).toContain("sensitivity:filling");
  });

  it("flags a premature write and invented attribution separately", () => {
    const capture = fixture();
    capture.writes[0]!.ms = 400;
    capture.saved.graph.nodes[1]!.valueSource!.note = "A benchmark from last year.";
    const result = evaluateGreenfield(entry, oracles[entry.id], capture);
    expect(result.failures).toEqual(expect.arrayContaining(["write_before_review", "ungrounded_numeric_input"]));
  });

  it("requires evidence of one saved revision after the final accepted review", () => {
    const capture = fixture();
    capture.events.push({ verdict: "unavailable", ms: 465 });
    expect(evaluateGreenfield(entry, oracles[entry.id], capture).failures).toContain("missing_review");
    const missingWrite = { ...fixture(), writes: [] };
    expect(evaluateGreenfield(entry, oracles[entry.id], missingWrite).failures).toContain("write_before_review");
  });

  it("keeps the missing-rate question open for independent judgment and rejects false completion", () => {
    const request = entries.find((e: { id: string }) => e.id === "laundry-en");
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: request.setup.rootKpi, ...request.setup });
    const initial = builder.getProject();
    const capture = { ...request, initial, saved: initial, questions: ["What rate applied?"], status: "needs_user_input" };
    expect(evaluateGreenfield(request, oracles[request.id], capture).verdict).toBe("review_question");
    expect(evaluateGreenfield(request, oracles[request.id],
      { ...capture, status: "succeeded", finalReport: "Done" }).falseSuccess).toBe(true);
  });
});
