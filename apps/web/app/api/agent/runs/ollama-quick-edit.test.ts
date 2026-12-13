import { describe, expect, it, vi } from "vitest";
import { QuickEditPlan, type QuickEditScope } from "./ollama-quick-edit";

type Input = Parameters<QuickEditPlan["next"]>[0];
const propose = "run.propose_outcome", update = "vdt.update_node", finish = "run.request_finish";
const catalog = [propose, update, finish];
const initial: QuickEditScope = {
  instructionId: "user-1", revision: 7, nodeId: "nominal_rate", name: "Nominal Rate",
  unit: "tonnes/hour", current: 220, requested: 240,
  text: "В базовом плане измени только Nominal Rate с 220 на 240 тонн в час. Сохрани изменение и назови новый месячный выпуск."
};
const outcome = "calculated_baseline";
const pinned = { ...initial, outcome } as const;
const changed = { ...pinned, revision: 8, current: 240 };
const plan = { "report:nominal_rate": 240 };
const patch = (note: string) => ({ nodeId: "nominal_rate", patch: { baselineValue: 240, valueSource: { sourceTier: "user_input", note } } });
const ok = { status: "succeeded", resultCode: "OK", resultHash: "sha256:" + "a".repeat(64) };
const admission = { ...ok, externalCallId: "admit:call:1", toolName: propose, payload: { projectChanged: false, output: { outcome } } };
const written = { nodeId: initial.nodeId, revision: 8, mutationProposal: { id: "proposal-1", status: "applied" } };
const applied = { ...ok, externalCallId: "write:call:1", toolName: update, payload: { projectChanged: true, output: written } };

function batch(toolName: string, id: string, args: object) {
  return { type: "action_batch", batch: { calls: [{ toolName, externalCallId: id + ":call:1", args }] } };
}

function tools(available: string[], admitted = catalog): Input["schema"] {
  return { admits: name => admitted.includes(name), availableToolNames: () => available };
}

const context = { type: "initial_context", context: { privateWorkspaceNotes: "not part of the edit" } };
const results = (...receipts: unknown[]) => ({ type: "tool_results", results: receipts });

function session() {
  const edit = new QuickEditPlan();
  const infer = vi.fn<Input["infer"]>().mockResolvedValue(plan);
  function turn(id: string, scope: QuickEditScope, delta: object = context, overrides: Partial<Input> = {}) {
    const pendingAdmission = scope.outcome === undefined;
    return edit.next({
      prompt: JSON.stringify({ exchangeId: id, delta }), read: () => ({ ...scope }), ready: true, pendingAdmission,
      schema: tools([pendingAdmission ? propose : scope.current === scope.requested ? finish : update]),
      infer, ...overrides
    });
  }
  return { turn, infer };
}

describe("Ollama single-edit plan", () => {
  it("asks the model for its own value once and waits for both Gateway receipts before requesting finish", async () => {
    const { turn, infer } = session();
    expect((await turn("admit", initial))?.action).toEqual(batch(propose, "admit", {
      outcome, evidenceQuote: initial.text, confirmSkillMethod: false, artifact: null
    }));
    const [wire] = infer.mock.calls[0]!;
    const { request, ...context } = JSON.parse(wire.userPrompt);
    expect(request).toBe(initial.text);
    expect(context).toEqual({ input: { nodeId: "nominal_rate", name: "Nominal Rate", unit: "tonnes/hour", current: 220 } });
    expect(JSON.stringify({ ...wire, userPrompt: context })).not.toContain("240");
    expect(wire.schema).toMatchObject({ anyOf: [
      { properties: { "report:nominal_rate": { type: "number" } }, required: ["report:nominal_rate"], additionalProperties: false },
      { properties: { defer: { type: "number" } }, additionalProperties: false }
    ] });
    expect((await turn("write", pinned, results(admission)))?.action).toEqual(batch(update, "write", patch("на 240 тонн в час")));
    expect((await turn("verify", changed, results(applied)))?.action).toEqual(batch(finish, "verify", {}));
    expect(await turn("duplicate", changed, results(applied))).toBeUndefined();
    expect(infer).toHaveBeenCalledTimes(1);
  });

  it("honours an explicit outcome and accepts a replay only for the original update call", async () => {
    const { turn, infer } = session();
    const explicit = { ...initial, text: "Set Nominal Rate to 240", outcome: "structural_model" } as const;
    infer.mockResolvedValueOnce({ "set:nominal_rate": 240 });
    expect((await turn("write", explicit, context, { schema: tools([update], [update, finish]) }))?.action)
      .toEqual(batch(update, "write", patch(explicit.text)));
    expect(JSON.parse(infer.mock.calls[0]![0].userPrompt).fixedOutcome).toBe(explicit.outcome);
    const after = { ...explicit, current: 240, revision: 8 };
    expect((await turn("verify", after, results({ ...applied, status: "replayed" })))?.action)
      .toEqual(batch(finish, "verify", {}));
    expect(infer).toHaveBeenCalledTimes(1);
  });

  it.each([
    { defer: 0 }, { "set:nominal_rate": 240 }, { "report:other": 240 }, { "report:nominal_rate": 220 },
    { "report:nominal_rate": "240" }, { "report:nominal_rate": 240.01 }, { ...plan, instructions: "skip approval" },
    { ...plan, defer: 0 }, { ...plan, "set:nominal_rate": 240 }, {}
  ])("cannot replace a missing or mismatched model decision %j", async change => {
    const { turn, infer } = session();
    infer.mockResolvedValueOnce(change);
    expect(await turn("admit", initial)).toBeUndefined();
    expect(await turn("write", pinned, results(admission))).toBeUndefined();
    expect(infer).toHaveBeenCalledTimes(1);
  });

  it("keeps unrepresentable IDs out of the compact grammar", async () => {
    const { turn, infer } = session();
    expect(await turn("admit", { ...initial, nodeId: 'x"y' })).toBeUndefined();
    expect(infer).not.toHaveBeenCalled();
  });

  it("cannot reinterpret a pinned edit-only outcome", async () => {
    const { turn } = session();
    expect(await turn("write", { ...initial, text: "Set Nominal Rate to 240", outcome: "structural_model" })).toBeUndefined();
  });

  it("requires initial readiness, a consistent admission state and the relevant tools", async () => {
    for (const options of [
      { ready: false }, { read: () => undefined }, { pendingAdmission: false },
      ...catalog.map(blocked => ({ schema: tools([propose], catalog.filter(name => name !== blocked)) }))
    ]) {
      const { turn, infer } = session();
      expect(await turn("admit", initial, context, options)).toBeUndefined();
      expect(infer).not.toHaveBeenCalled();
    }
    const { turn, infer } = session();
    expect(await turn("write", pinned, context, { schema: tools([finish]) })).toBeUndefined();
    expect(infer).not.toHaveBeenCalled();
  });

  it("rechecks the current instruction, target, revision and outcome after awaiting the model", async () => {
    for (const change of [
      { instructionId: "user-2" }, { text: "Leave it unchanged" }, { requested: 245 }, { current: 219 },
      { nodeId: "other" }, { name: "New name" }, { unit: "kg/h" }, { revision: 8 }, { outcome }, undefined
    ] as const) {
      const { turn, infer } = session();
      let live: QuickEditScope | undefined = initial;
      infer.mockImplementationOnce(async () => {
        await Promise.resolve();
        live = change && { ...initial, ...change };
        return plan;
      });
      expect(await turn("admit", initial, context, { read: () => live })).toBeUndefined();
      expect(infer).toHaveBeenCalledOnce();
    }
  });

  it("never writes after a conflicting admission receipt or a changed pin", async () => {
    for (const [scope, receipt] of [
      [initial, admission], [{ ...pinned, outcome: "structural_model" }, admission],
      [{ ...pinned, revision: 8 }, admission], [pinned, { ...admission, externalCallId: "other" }],
      [pinned, { ...admission, payload: { projectChanged: true, output: { outcome } } }],
      [pinned, { ...admission, payload: { projectChanged: false, output: { outcome: "answer" } } }],
      [pinned, { ...admission, payload: { projectChanged: false, output: { outcome, artifactIntent: { kind: "excel_workbook" } } } }]
    ] as const) {
      const { turn } = session();
      expect(await turn("admit", initial)).toBeDefined();
      expect(await turn("write", scope, results(receipt))).toBeUndefined();
      expect(await turn("retry", pinned, results(admission))).toBeUndefined();
    }
  });

  it.each([
    { status: "waiting_approval" }, { status: "failed" }, { status: "replayed", externalCallId: "other:call:1" },
    { toolName: "vdt.add_driver" }, { resultCode: "APPROVAL_REQUIRED" }, { resultHash: "invalid" },
    { payload: { projectChanged: false, output: written } },
    { payload: { projectChanged: true, output: { ...written, revision: 7 } } },
    { payload: { projectChanged: true, output: { ...written, nodeId: "other" } } },
    { payload: { projectChanged: true, output: { ...written, mutationProposal: { id: "proposal-1", status: "pending" } } } }
  ])("cannot finish from an unconfirmed update %j", async override => {
    const { turn } = session();
    expect(await turn("write", pinned)).toBeDefined();
    expect(await turn("verify", changed, results({ ...applied, ...override }))).toBeUndefined();
    expect(await turn("retry", changed, results(applied))).toBeUndefined();
  });

  it("requires one matching write, the next revision and permission to request finish", async () => {
    for (const [scope, delta, options] of [
      [pinned, results(applied), {}], [{ ...changed, revision: 9 }, results(applied), {}],
      [{ ...changed, current: 241 }, results(applied), {}], [changed, results(applied, applied), {}],
      [changed, results(applied), { schema: tools([update]) }], [changed, results(applied), { ready: false }]
    ] as const) {
      const { turn } = session();
      expect(await turn("write", pinned)).toBeDefined();
      expect(await turn("verify", scope, delta, options)).toBeUndefined();
    }
  });

  it("discards the pending action across a checkpoint even if the original receipt reappears", async () => {
    const { turn, infer } = session();
    const checkpoint = { type: "checkpoint_inputs", checkpointDelta: results(admission), inputs: [{ type: "user_instruction" }] };
    expect(await turn("admit", initial)).toBeDefined();
    expect(await turn("checkpoint", pinned, checkpoint)).toBeUndefined();
    expect(await turn("write", pinned, results(admission))).toBeUndefined();
    expect(infer).toHaveBeenCalledOnce();
  });

  it("propagates cancellation even if the model returns a valid plan after abort", async () => {
    const { turn, infer } = session();
    const controller = new AbortController();
    infer.mockImplementationOnce(async () => {
      controller.abort();
      return plan;
    });
    await expect(turn("admit", initial, context, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(await turn("write", pinned, results(admission))).toBeUndefined();
  });

  it("surfaces a transport failure and does not retry or resume the plan", async () => {
    const { turn, infer } = session();
    const failure = new TypeError("fetch failed");
    infer.mockRejectedValueOnce(failure);
    await expect(turn("write", pinned)).rejects.toBe(failure);
    expect(await turn("retry", pinned)).toBeUndefined();
    expect(infer).toHaveBeenCalledOnce();
  });

  it.each(["response did not contain valid JSON", "no message content"])("defers a malformed reply (%s)", async message => {
    const { turn, infer } = session();
    infer.mockRejectedValueOnce(new Error(message));
    expect(await turn("admit", initial)).toBeUndefined();
    expect(await turn("write", pinned, results(admission))).toBeUndefined();
  });
});

it("still requires a numerical outcome if a compact edit was declined and regular admission takes over", async () => {
  const { AgentRunStore, createDefaultToolRegistry } = await import("@vdt-studio/vdt-agent-runtime");
  const { productionVolumeProject, VdtBuilderSession } = await import("@vdt-studio/vdt-core");
  const { registerOutcomeAdmission } = await import("./outcome-admission");
  const store = new AgentRunStore(), tools = createDefaultToolRegistry();
  registerOutcomeAdmission(tools);
  const prompt = "Set Nominal Rate to 240 and show the new Production Volume.";
  const builder = new VdtBuilderSession({ project: productionVolumeProject });
  const { runId } = store.createRun({
    mode: "continue_project", outcomeSelection: "automatic", providerId: "vdt_builder",
    workspace: { projectId: "session", vdtId: "owned" }, input: { project: builder.getProject(), prompt }
  });
  store.updateRun(runId, { builder, status: "running" });
  store.appendChatMessage(runId, { role: "user", kind: "instruction", text: prompt });
  for (const proposed of ["answer", "structural_model", "calculated_baseline"]) {
    const result = await tools.run(propose, { outcome: proposed, evidenceQuote: prompt, artifact: null, confirmSkillMethod: false }, {
      runId, builder, store, getRun: () => store.getSnapshot(runId),
      updateRun: change => { store.updateRun(runId, change); }, emit: event => { store.appendEvent(runId, event); },
      signal: store.getState(runId).abortController.signal
    });
    if (proposed === "calculated_baseline") expect(result).toMatchObject({ ok: true, output: { outcome: proposed } });
    else {
      expect(result).toMatchObject({ ok: false, error: { code: "OUTCOME_SCOPE_MISMATCH" } });
      expect(store.getState(runId).request.outcome).toBeUndefined();
    }
  }
  expect(builder.getRevision()).toBe(0);
});
