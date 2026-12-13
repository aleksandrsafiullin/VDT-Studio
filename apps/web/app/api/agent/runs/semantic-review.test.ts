import { describe, expect, it, vi } from "vitest";
import { AgentRunStore, type MutationPreviewCheck } from "@vdt-studio/vdt-agent-runtime";
import { productionVolumeProject } from "@vdt-studio/vdt-core";
import { matchesLiteralPreview, reviewIdentity, reviewPacket, SemanticReviewer } from "./semantic-review";

const pass = { verdict: "pass", issue: "" };
const revise = { verdict: "revise", issue: "Remove the extra formula change." };
const check = (call: ConstructorParameters<typeof SemanticReviewer>[0], timeoutMs?: number) =>
  new SemanticReviewer(call, vi.fn(), timeoutMs);
const signal = new AbortController().signal;

describe("read-only semantic review", () => {
  it("shows the reviewer a shared input and its primary parent when another formula user is edited", () => {
    const before = structuredClone(productionVolumeProject);
    const root = before.graph.nodes.find(n => n.id === before.rootNodeId)!;
    root.decompositionPlan = { version: 1, goal: "Output", nodes: [
      { nodeId: "nominal_rate", parentNodeId: "average_productivity", kind: "input", sharedWith: ["effective_working_time"] }
    ] };
    const state = new AgentRunStore().createRun({ mode: "continue_project", providerId: "mock",
      input: { prompt: "Check how the shared input is used.", project: before } });
    const project = structuredClone(before);
    project.graph.nodes.find(n => n.id === "effective_working_time")!.description = "Updated definition";
    const { after } = JSON.parse(reviewPacket(state, project));
    expect(after.nodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "nominal_rate", input: 220 }),
      expect.objectContaining({ id: "average_productivity" }),
      expect.objectContaining({ id: "production_volume", plan: { goal: "Output", nodes: [
        ["nominal_rate", "average_productivity", "input", ["effective_working_time"]]
      ] } })
    ]));
    expect(after.nodes).not.toContainEqual(expect.objectContaining({ id: "yield_factor" }));
  });

  it("deduplicates pending and completed verdicts and permits only the reviewed draft", async () => {
    const call = vi.fn(async () => pass);
    const reviewer = check(call);
    const first = reviewer.review("first", "{}", signal);
    expect(reviewer.review("first", "{}", signal)).toBe(first);
    expect(reviewer.allows("first")).toBe(false);
    expect(await first).toEqual(pass);
    expect(await reviewer.review("first", "{}", signal)).toEqual(pass);
    expect(call).toHaveBeenCalledTimes(1);
    expect(reviewer.allows("first")).toBe(true);
    expect(reviewer.allows("second")).toBe(false);
  });

  it("allows one correction, enforces a total call limit, and rejects oversized context before sending", async () => {
    const call = vi.fn(async () => revise);
    const reviewer = check(call);
    expect((await reviewer.review("big", "я".repeat(25_000), signal)).verdict).toBe("limit");
    for (const id of ["a", "b"]) expect(await reviewer.review(id, "{}", signal)).toEqual(revise);
    expect((await reviewer.review("c", "{}", signal)).verdict).toBe("limit");
    for (let i = 0; i < 6; i++) await reviewer.review(String(i), "{}", signal, String(i));
    expect((await reviewer.review("d", "{}", signal, "new")).verdict).toBe("limit");
    expect(call).toHaveBeenCalledTimes(8);
  });

  it.each([{ response: {} }, { response: { ...pass, tool: "vdt.update_node" } },
    { response: { ...pass, issue: "but wrong KPI" } }, { response: { ...revise, issue: "" } }])(
    "rejects invalid or inconsistent verdicts without exposing the raw reply", async ({ response }) => {
      const reviewer = check(async () => response);
      const result = await reviewer.review("k", "{}", signal);
      expect(result.verdict).toBe("unavailable");
      expect(reviewer.allows("k")).toBe(false);
    });

  it("stops waiting for an unresponsive provider and rejects a late pass", async () => {
    let finish!: (out: unknown) => void;
    const reviewer = check(() => new Promise(resolve => { finish = resolve; }), 15);
    const running = reviewer.review("k", "{}", signal);
    expect((await running).verdict).toBe("unavailable");
    finish(pass);
    expect(reviewer.allows("k")).toBe(false);
    const controller = new AbortController();
    const cancelled = reviewer.review("k2", "{}", controller.signal);
    controller.abort();
    expect((await cancelled).verdict).toBe("cancelled");
    expect(reviewer.allows("k2")).toBe(false);
  });

  it("binds the verdict to corrections, scenario, target and project while omitting unrelated data", () => {
    const store = new AgentRunStore();
    const before = structuredClone(productionVolumeProject);
    const other = before.graph.nodes.find(n => n.id === "calendar_time")!;
    other.aiRationale = "executor-private-explanation";
    const run = store.createRun({
      mode: "continue_project", providerId: "mock",
      input: { prompt: "Change the rate", project: before }
    });
    store.appendChatMessage(run.runId, { role: "assistant", kind: "instruction", text: "executor-only" });
    const state = store.appendChatMessage(run.runId, { role: "user", kind: "instruction", text: "Only the baseline." });
    const project = structuredClone(before);
    const rate = project.graph.nodes.find(n => n.id === "nominal_rate")!;
    rate.baselineValue = 240;
    rate.value = 240;
    const payload = reviewPacket(state, project);
    expect(payload).not.toContain("executor-");
    expect(payload).toContain("Only the baseline.");
    expect(payload).not.toContain("projectSnapshot");
    expect(JSON.parse(payload)).toMatchObject({ before: { result: 126720 }, after: { result: 138240 } });
    const hash = reviewIdentity(state, "candidate");
    expect(reviewIdentity(state, "other")).not.toBe(hash);
    expect(reviewIdentity({ ...state, answers: { selected: "second" } }, "candidate")).not.toBe(hash);
    state.request.input.activeScenarioId = "better";
    expect(reviewIdentity(state, "candidate")).not.toBe(hash);
    const scope = { text: "Set Nominal Rate to 240", name: rate.name, current: 220, requested: 240,
      nodeId: rate.id, instructionId: "one", revision: 1 };
    const preview = { baseProject: before, previewProject: project, changes: [
      { kind: "node", id: rate.id, fields: ["value", "baselineValue"], action: "update" }
    ] } as MutationPreviewCheck;
    expect(matchesLiteralPreview(scope, preview)).toBe(true);
    preview.changes[0]!.fields.push("formula");
    expect(matchesLiteralPreview(scope, preview)).toBe(false);
  });
});
