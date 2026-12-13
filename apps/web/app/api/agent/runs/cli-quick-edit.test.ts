import { describe, expect, it, vi } from "vitest";
import {
  parseCheckpointTurn, VDT_CHECKPOINT_TURN_PROTOCOL_VERSION, type CheckpointActionCall, type CheckpointTurn
} from "@vdt-studio/model-bridge/node";
import { loadDefaultSkillLibrary, skillCard, UNIVERSAL_SKILL_ID } from "@vdt-studio/vdt-agent";
import {
  AgentRunStore, createDefaultToolRegistry, registerInputEditsTool, type VdtAgentStartRequest, type VdtGatewayToolResult
} from "@vdt-studio/vdt-agent-runtime";
import { productionVolumeProject, VdtBuilderSession } from "@vdt-studio/vdt-core";
import { createCliQuickEdit } from "./cli-quick-edit";
import { registerOutcomeAdmission } from "./outcome-admission";
import { resolveInputEdits } from "./quick-edit-scope";

const name = "vdt.propose_input_values";
const protocolVersion = VDT_CHECKPOINT_TURN_PROTOCOL_VERSION;
const prompt = "В базовом плане измени Nominal Rate с 220 на 240 тонн в час. Назови новый месячный выпуск.";
const pair = "Set Nominal Rate to 240 and Planned Downtime to 30";
const note = "Проверю изменение и пересчитаю выпуск.";
const decision = { "report:nominal_rate": 240 };
const tools = createDefaultToolRegistry();
registerOutcomeAdmission(tools);
registerInputEditsTool(tools);

function proposal(args: object = decision, assistantMessage: string | null = note, count = 1) {
  const calls = Array.from({ length: count }, (_, i) => ({ toolName: name, externalCallId: "virtual-" + i, args }));
  return parseCheckpointTurn(JSON.stringify({ protocolVersion, assistantMessage, action: { type: "action_batch", batch: { calls } } }),
    { protocolVersion, allowedToolNames: [name], errorPrefix: "TEST" });
}

function call(turn: CheckpointTurn | undefined): CheckpointActionCall {
  expect(turn?.protocolVersion).toBe(protocolVersion);
  if (turn?.action.type !== "action_batch") throw new Error("Expected a projected batch");
  expect(turn.action.batch.calls).toHaveLength(1);
  return turn.action.batch.calls[0]!;
}

function fixture(text = prompt, outcome?: VdtAgentStartRequest["outcome"]) {
  const builder = new VdtBuilderSession({ project: productionVolumeProject });
  const store = new AgentRunStore();
  const { runId } = store.createRun({
    providerId: "external_cli_agent", mode: "continue_project", options: { autoApplyPatches: true },
    ...(outcome ? { outcome } : { outcomeSelection: "automatic" }),
    workspace: { projectId: "project", vdtId: "owned", expectedRevision: {
      expectedActiveRevisionId: "r1", expectedCommitGeneration: 1, expectedGenerationVersion: 1,
      expectedRuntimeGeneration: "v2", expectedActiveContentIdentity: null
    } },
    input: { project: builder.getProject(), prompt: text }
  });
  store.updateRun(runId, { builder, status: "running" });
  store.appendChatMessage(runId, { role: "user", kind: "instruction", text });
  const read = () => store.getState(runId);
  const infer = vi.fn<(prompt: string, proposalName: string) => Promise<CheckpointTurn>>().mockResolvedValue(proposal());
  async function execute({ toolName, args, externalCallId }: CheckpointActionCall): Promise<VdtGatewayToolResult> {
    const payload = await tools.run(toolName, args, {
      runId, store, builder, getRun: () => store.getSnapshot(runId),
      updateRun: patch => { store.updateRun(runId, patch); }, emit: event => { store.appendEvent(runId, event); },
      signal: read().abortController.signal, resolveInputEdits: () => resolveInputEdits(read()),
      invocation: { operationId: externalCallId, reservedAt: read().createdAt }
    });
    expect(payload.ok, JSON.stringify(payload.error)).toBe(true);
    return { externalCallId, toolName, status: "succeeded", resultCode: "OK", resultHash: "sha256:" + "a".repeat(64), payload };
  }
  return { read, builder, infer, execute };
}

describe("CLI baseline input proposals", () => {
  it("retains the model's opening, then requests one write and verification only after matching receipts", async () => {
    const { read, builder, infer, execute } = fixture();
    const plan = createCliQuickEdit(read)!;
    const opening = await plan.open(infer);
    expect(opening?.assistantMessage?.text).toBe(note);
    const admission = call(opening);
    expect(admission).toMatchObject({ toolName: "run.propose_outcome", args: {
      outcome: "calculated_baseline", evidenceQuote: prompt, confirmSkillMethod: false, artifact: null
    } });
    expect(tools.has(name)).toBe(false);
    const [raw, offered] = infer.mock.calls[0]!;
    expect(offered).toBe(name);
    const { request, ...brief } = JSON.parse(raw);
    expect(request).toBe(prompt);
    expect(brief).toMatchObject({
      protocolVersion, assistantMessage: expect.stringContaining("user's language"),
      input: { nodeId: "nominal_rate", name: "Nominal Rate", unit: "tonnes/hour", current: 220 },
      action: { type: "action_batch", batch: { calls: [{ toolName: name }] } },
      argsSchema: { anyOf: [{ properties: { "report:nominal_rate": { type: "number" } } }, { required: ["defer"] }] }
    });
    expect(brief.instruction).toContain("argsJson");
    expect(JSON.stringify(brief)).not.toMatch(/240|planned_downtime|vdt\.update_node|toolCatalog|workspace|evidenceQuote/u);
    expect(Buffer.byteLength(raw)).toBeLessThan(2_000);
    const write = await plan.next([await execute(admission)]);
    expect(write?.assistantMessage).toBeNull();
    const update = call(write);
    expect(update).toMatchObject({ toolName: "vdt.update_node", args: { nodeId: "nominal_rate", patch: {
      baselineValue: 240, valueSource: { sourceTier: "user_input", note: "на 240 тонн в час" }
    } } });
    expect(builder.getRevision()).toBe(0);
    const applied = await execute(update);
    const verify = call(await plan.next([applied]));
    expect(verify).toMatchObject({ toolName: "run.request_finish", args: {} });
    expect(new Set([admission.externalCallId, update.externalCallId, verify.externalCallId, "virtual-0"]).size).toBe(4);
    expect(await plan.next([applied])).toBeUndefined();
    expect(builder.getRevision()).toBe(1);
    expect(infer).toHaveBeenCalledOnce();
  });

  it("uses one grouped write for a pinned edit and preserves each input's evidence", async () => {
    const { read, builder, infer, execute } = fixture(pair, "structural_model");
    infer.mockResolvedValueOnce(proposal({ set: [240, 30] }, "I’ll update the two baseline inputs."));
    const plan = createCliQuickEdit(read)!;
    const write = call(await plan.open(infer));
    expect(write).toMatchObject({ toolName: "vdt.update_input_values_batch", args: { values: [
      { nodeId: "nominal_rate", value: 240, note: "Set Nominal Rate to 240", provenance: "user_provided_value" },
      { nodeId: "planned_downtime", value: 30, note: "Planned Downtime to 30", provenance: "user_provided_value" }
    ] } });
    expect(JSON.parse(infer.mock.calls[0]![0])).toMatchObject({
      request: pair, fixedOutcome: "structural_model",
      inputs: [{ nodeId: "nominal_rate", current: 220 }, { nodeId: "planned_downtime", current: 40 }]
    });
    expect(builder.getRevision()).toBe(0);
    const receipt = await execute(write);
    expect(call(await plan.next([{ ...receipt, status: "replayed" }])).toolName).toBe("run.request_finish");
    expect(builder.getRevision()).toBe(1);
    expect(infer).toHaveBeenCalledOnce();
  });

  it("does not replace missing, conflicting, reordered or deferred model proposals", async () => {
    for (const reply of [
      proposal({ defer: 0 }), proposal({ set: [240, 30] }), proposal({ report: [30, 240] }),
      proposal({ report: [240, 30], defer: 0 }), proposal({ report: [240, 30] }, null),
      proposal({ report: [240, 30] }, note, 2), proposal({ report: [240, 30] }, "a".repeat(513))
    ]) {
      const { read, infer, builder } = fixture(pair + ". Recalculate.");
      const plan = createCliQuickEdit(read)!;
      infer.mockResolvedValueOnce(reply);
      expect(await plan.open(infer)).toBeUndefined();
      expect(await plan.open(infer)).toBeUndefined();
      expect(infer).toHaveBeenCalledOnce();
      expect(builder.getRevision()).toBe(0);
    }
  });

  it("abandons a mismatched admission even if the correct receipt arrives later", async () => {
    const { read, infer, builder, execute } = fixture();
    const plan = createCliQuickEdit(read)!;
    const admitted = await execute(call(await plan.open(infer)));
    expect(await plan.next([{ ...admitted, externalCallId: "wrong" }])).toBeUndefined();
    expect(await plan.next([admitted])).toBeUndefined();
    expect(builder.getRevision()).toBe(0);
  });

  it("does not project a real tool proposed instead of the private decision or a premature final", async () => {
    for (const action of [
      { type: "action_batch", batch: { calls: [{ externalCallId: "direct", toolName: "vdt.update_node", args: decision }] } },
      { type: "final", messageId: "m", text: "Done.", finishReceiptId: "none" }
    ]) {
      const { read, infer } = fixture();
      const assistantMessage = action.type === "final" ? null : note;
      infer.mockResolvedValueOnce(parseCheckpointTurn(JSON.stringify({ protocolVersion, assistantMessage, action }),
        { protocolVersion, allowedToolNames: ["vdt.update_node"], errorPrefix: "TEST" }));
      expect(await createCliQuickEdit(read)!.open(infer)).toBeUndefined();
    }
  });

  it("propagates cancellation during inference and never makes a second model attempt", async () => {
    const { read, infer } = fixture();
    const plan = createCliQuickEdit(read)!;
    infer.mockImplementationOnce(async () => {
      read().abortController.abort();
      return proposal();
    });
    await expect(plan.open(infer)).rejects.toMatchObject({ name: "AbortError" });
    expect(await plan.open(infer)).toBeUndefined();
    expect(infer).toHaveBeenCalledOnce();
  });

  it("does not ask for an edit when the calculated baseline is unavailable", async () => {
    const { read, infer, builder } = fixture();
    builder.updateNode({ nodeId: "production_volume", patch: { formula: "missing_driver * 2" } });
    expect(await createCliQuickEdit(read)!.open(infer)).toBeUndefined();
    expect(infer).not.toHaveBeenCalled();
  });

  it("rereads approval policy after inference and requires a matching live revision before finish", async () => {
    const { read, infer } = fixture();
    const plan = createCliQuickEdit(read)!;
    infer.mockImplementationOnce(async () => {
      read().request.options!.askBeforeFirstPatch = true;
      return proposal();
    });
    expect(await plan.open(infer)).toBeUndefined();
    const fixed = fixture(prompt, "calculated_baseline");
    const pinned = createCliQuickEdit(fixed.read)!;
    const receipt = await fixed.execute(call(await pinned.open(fixed.infer)));
    fixed.builder.updateNode({ nodeId: "planned_downtime", patch: { baselineValue: 55 } });
    expect(await pinned.next([receipt])).toBeUndefined();
  });

  it("leaves ambiguous targets, attached sources, pending guidance, research and approvals to the full conversation", () => {
    expect(createCliQuickEdit(fixture("Increase Nominal Rate by 20").read)).toBeUndefined();
    expect(createCliQuickEdit(fixture(prompt, "answer").read)).toBeUndefined();
    for (const change of [
      (r: VdtAgentStartRequest) => { r.options!.autoApplyPatches = false; },
      (r: VdtAgentStartRequest) => { r.options!.researchMode = "on"; },
      (r: VdtAgentStartRequest) => { r.input.project!.dataSources.push({ id: "file", type: "file", name: "Data" }); },
      (r: VdtAgentStartRequest) => { r.input.businessContext = "Check the other inputs first."; },
      (r: VdtAgentStartRequest) => { r.skillResolution = { selectionRevision: 1 }; },
      (r: VdtAgentStartRequest) => { r.input.personalisation = { userInstructions: "Ask before editing." }; }
    ]) {
      const { read } = fixture();
      change(read().request);
      expect(createCliQuickEdit(read)).toBeUndefined();
    }
  });

  it("can omit a default automatic skill only while its bytes are unchanged", async () => {
    const { read, infer } = fixture();
    const skill = (await loadDefaultSkillLibrary()).byId.get(UNIVERSAL_SKILL_ID)!;
    const pin = { ...skillCard(skill), path: skill.path, raw: skill.raw, source: "auto", reason: "automatic" } as const;
    read().request.input.skillSelection = { ...pin, source: "user" };
    expect(createCliQuickEdit(read)).toBeUndefined();
    read().request.input.skillSelection = { ...pin, raw: pin.raw + "\nextra guidance" };
    expect(await createCliQuickEdit(read)!.open(infer)).toBeUndefined();
    expect(infer).not.toHaveBeenCalled();
    read().request.input.skillSelection = pin;
    expect(call(await createCliQuickEdit(read)!.open(infer)).toolName).toBe("run.propose_outcome");
  });
});
