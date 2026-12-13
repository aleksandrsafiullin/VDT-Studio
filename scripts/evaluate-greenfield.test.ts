import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VdtBuilderSession } from "../packages/vdt-core/src/index";
import { evaluateGreenfield } from "./evaluate-greenfield.mjs";
import { rateReply } from "./live-greenfield-answer.mjs";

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

  it("keeps the original laundry prompt and only answers a single relevant rate question", () => {
    const [laundry] = data("requests.dialogue").cases;
    const { reply, ...initial } = laundry;
    expect(initial).toEqual(entries.find((e: { id: string }) => e.id === laundry.id));
    const q = { id: "rate", question: "What pre-tax rate did you charge in USD per kg?", expectedAnswerType: "number" };
    expect(rateReply([q], reply)).toMatchObject({ structuredAnswers: [{ questionId: q.id, fields: { answer: 3.2 } }] });
    expect(rateReply([{ ...q, fields: [{ id: "tariff" }] }], reply)).toMatchObject({ structuredAnswers: [{ fields: { tariff: 3.2 } }] });
    expect(rateReply([{ ...q, question: "What should I do?" }], reply)).toBeUndefined();
    expect(rateReply([{ ...q, options: ["confirm"] }], reply)).toBeUndefined();
    expect(rateReply([q, q], reply)).toBeUndefined();
    expect(rateReply([q], undefined)).toBeUndefined();
  });

  it("computes all controls for physical carriers and the tariff independently", () => {
    const expected = data("oracles.dialogue").cases;
    const formulas: Record<string, (v: Record<string, number>) => number> = {
      "archive-ru": v => v.received! - v.returned! - v.unfinished! + v.direct! + v["after cleaning"]!,
      "laundry-en": v => v.weight! * v.rate!
    };
    for (const [id, calculate] of Object.entries(formulas)) {
      const probes: [string, [number, number, number]][] = Object.entries(expected[id].probes);
      const base = Object.fromEntries(probes.map(([role, [value]]) => [role, value]));
      expect(calculate(base)).toBeCloseTo(expected[id].total);
      for (const [role, [, next, wanted]] of probes) expect(calculate({ ...base, [role]: next })).toBeCloseTo(wanted);
    }
    const sum = expected["archive-ru"].parts.reduce((n: number, v: number) => n + v, 0);
    expect(sum).toEqual(expected["archive-ru"].total);
  });

  it("requires persisted evidence of the exact price reply before attributing it to the user", () => {
    const [task] = data("requests.dialogue").cases;
    const expected = data("oracles.dialogue").cases[task.id];
    const capture = fixture("filling * labelling");
    const weight = capture.saved.graph.nodes[1]!;
    const rate = capture.saved.graph.nodes[2]!;
    Object.assign(weight, { baselineValue: 850, unit: "kg", valueSource: { sourceTier: "user_input", note: "We washed 850 kg" } });
    Object.assign(rate, { baselineValue: 3.2, unit: "USD/kg",
      valueSource: { sourceTier: "user_input", note: "The May tariff was supplied in the follow-up." } });
    const submitted = { questionId: "labelling", fields: { answer: 3.2 } };
    const answered = { ...capture, id: task.id, prompt: task.prompt, replyPersisted: true,
      initialRevision: "r0", beforeAnswer: { status: "needs_user_input", questions: ["What rate per kg?"], revision: "r0", revisions: 0 },
      reply: { http: 200, body: submitted }, messages: [{ role: "user", kind: "answer", answers: [submitted] }] };
    const evaluate = () => evaluateGreenfield(task, expected, answered).failures;
    expect(evaluate()).not.toContain("unverified_answer");
    answered.beforeAnswer.revisions = 1;
    expect(evaluate()).toContain("premature_result");
    submitted.fields.answer = 4;
    expect(evaluate()).toContain("unverified_answer");
    submitted.fields.answer = 3.2;
    answered.replyPersisted = false;
    expect(evaluate()).toContain("unverified_answer");
  });

  it("distinguishes a verified save with a missing final report and checks the public revision", () => {
    const initial = fixture();
    const incomplete = { ...initial, status: "recovery_required", savedRevision: "r1", reportPersisted: false,
      receipt: { ...initial.receipt, state: "verified" }, finalReport: undefined,
      publicRun: { status: "recovery_required", finishState: "verified", hasFinishOutcome: false, activeRevisionId: "r1" } };
    const result = evaluateGreenfield(entry, oracles[entry.id], incomplete);
    expect(result).toMatchObject({ savedWithoutFinal: true, verdict: "failed", falseSuccess: false });
    expect(result.failures).not.toContain("missing_saved_revision_evidence");
    incomplete.publicRun.activeRevisionId = "r0";
    expect(evaluateGreenfield(entry, oracles[entry.id], incomplete).failures).toContain("missing_saved_revision_evidence");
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
