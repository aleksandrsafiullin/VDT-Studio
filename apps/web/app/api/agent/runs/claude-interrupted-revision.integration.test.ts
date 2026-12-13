import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCheckpointProcessRunner, VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "@vdt-studio/model-bridge/node";
import { calculateGraph, VdtBuilderSession } from "@vdt-studio/vdt-core";
import { openVdtDatabase } from "@vdt-studio/storage";
import { expect, it, vi } from "vitest";
import { createAgentClient } from "@/lib/agent-client";
import { agentRevisionResult, checkAgentSave } from "@/components/vdt/agent-activity-result";
import { createStorageWriteActor } from "../../vdt/storage-write-adapter";

vi.mock("@vdt-studio/model-bridge/node", async importOriginal => ({
  ...await importOriginal<typeof import("@vdt-studio/model-bridge/node")>(),
  detectSubscriptionCli: async (id: string) => id === "claude"
    ? { id, installed: true, executable: "/fixture/claude", version: "2.1.323", alias: id, backendId: "claude_subscription" }
    : { id, installed: false, executable: null, version: null }
}));
vi.mock("@vdt-studio/model-bridge", async importOriginal => ({
  ...await importOriginal<typeof import("@vdt-studio/model-bridge")>(),
  getSubscriptionCliAdapter: () => ({ probeAuth: async () => ({ status: "ready" }), listModels: async () => [] })
}));

it("preserves a verified edit when Claude adds an invalid final field, without rerunning the command", async () => {
  const root = mkdtempSync(join(tmpdir(), "vdt-claude-final-"));
  const dataDir = join(root, "storage");
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "true");
  vi.stubEnv("VDT_CLI_WARM_ENABLED", "false");
  vi.stubEnv("VDT_CLI_QUICK_EDITS", "false");
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  vi.stubEnv("TMPDIR", root);
  const db = openVdtDatabase(process.cwd(), { dataDir });
  const projectId = "service_desk", vdtId = "handling_time", conversationId = "support_chat";
  const prompt = "Use 600 minutes across our 100 tickets. Recalculate average handling time.";
  const calls = [
    { toolName: "vdt.update_node", args: { nodeId: "minutes", patch: { baselineValue: 600,
      valueSource: { sourceTier: "user_input", note: "600 minutes" } } } },
    { toolName: "run.request_finish", args: {} }
  ];
  const finalAttempts: string[] = [];
  let segments = 0;
  const processRun = vi.spyOn(NodeCheckpointProcessRunner.prototype, "run").mockImplementation(async input => {
    const tool = calls[segments++];
    const receipt = input.stdin.match(/finish-receipt-[a-f0-9]{32}/u)?.[0];
    if (!tool) finalAttempts.push(receipt ?? "");
    const action = tool ? { type: "action_batch", batch: { calls: [{
      externalCallId: "support-tool-" + segments, toolName: tool.toolName, args: tool.args
    }] } } : { type: "final", messageId: "final", text: "Untrusted final response", finishReceiptId: receipt,
      unexpectedField: "invalid" };
    const structured_output = {
      protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
      assistantMessage: segments === 1 ? { messageId: "intro", text: "I will update the time and check the average." } : null, action
    };
    return { exitCode: 0, signal: null, stderr: "", stdout: [
      { type: "system", subtype: "init", cwd: input.cwd, session_id: "support-session" },
      { type: "result", subtype: "success", is_error: false, session_id: "support-session", structured_output }
    ].map(line => JSON.stringify(line)).join("\n") + "\n" };
  });
  let activeRun: string | undefined;
  try {
    const [runs, snapshots, supervisor, runtime] = await Promise.all([
      import("./route"), import("./[runId]/route"), import("./supervisor-runtime"), import("./runtime")
    ]);
    const builder = new VdtBuilderSession();
    const rootKpi = "Average handling time";
    builder.createDraft({ projectTitle: "Support", rootKpi, unit: "minutes/ticket", timePeriod: "month" });
    const parentNodeId = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId, nodeId: "minutes", type: "input", name: "Service time", unit: "minutes", baselineValue: 500 });
    builder.addDriver({ parentNodeId, nodeId: "tickets", type: "input", name: "Cases", unit: "tickets", baselineValue: 100 });
    builder.setFormula({ nodeId: parentNodeId, formula: "minutes / tickets" });
    db.createProject({ id: projectId, name: "Support" });
    const storage = db.getProjectRuntimeState(projectId)!;
    db.createVdtWithInitialSnapshot({
      actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
        expectedRuntimeGeneration: storage.runtimeGeneration, expectedGenerationVersion: storage.generationVersion,
        idempotencyKey: "start-support",
        vdt: { requestedVdtId: vdtId, name: "Support", rootKpi, unit: "minutes/ticket", timePeriod: "month", status: "draft", metadata: null },
        revisionIntent: { source: "user", summary: "Original baseline", validation: null, calculation: null }
      },
      project: JSON.parse(JSON.stringify(builder.getProject()))
    });
    db.createConversation({ id: conversationId, projectId, vdtId });
    const head = db.getVdtRevisionHead(vdtId)!;
    const original = db.readVdtRevision(db.getVdtRevision(head.activeRevisionId!)!);
    const start = await runs.POST(new Request("http://localhost/api/agent/runs", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        mode: "continue_project", executionBindingId: "claude_session_canary", conversationId,
        outcome: "calculated_baseline", input: { prompt, project: original },
        expectedExecution: { mode: "cli_subscription", profileVersion: 1, providerId: "claude_subscription", modelId: "auto", modelRevision: null },
        workspace: { projectId, vdtId, expectedRevision: {
          expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
          expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: storage.runtimeGeneration,
          expectedGenerationVersion: storage.generationVersion
        } }, options: { autoApplyPatches: true, researchMode: "off" }
      })
    }));
    const body = await start.json();
    expect(start.status, JSON.stringify(body.error)).toBe(200);
    const runId = body.runId as string;
    activeRun = runId;
    await vi.waitFor(() => expect(supervisor.isStructuredModelAgentRunActive(runId)).toBe(false), { timeout: 20_000 });
    const get = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.method ?? "GET").toBe("GET");
      expect(String(url)).toBe("/api/agent/runs/" + runId);
      return snapshots.GET(new Request(new URL(String(url), "http://localhost")), { params: Promise.resolve({ runId }) });
    });
    const client = createAgentClient(get);
    const snapshot = await client.getRun(runId);
    expect(finalAttempts, JSON.stringify(snapshot.events.slice(-3))).toEqual([expect.stringContaining("finish-receipt-")]);
    expect(snapshot).toMatchObject({ runId, status: "recovery_required",
      executionSummary: { finishState: "verified" }, request: { conversationId, workspace: { projectId, vdtId } } });
    expect(snapshot.finishOutcome).toBeUndefined();
    expect(snapshot.finalReport).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("Untrusted final response");
    const latest = db.getVdtRevisionHead(vdtId)!;
    expect(snapshot.workspaceRevision?.head).toEqual(latest);
    expect(calculateGraph(db.readVdtRevision(db.getVdtRevision(latest.activeRevisionId!)!)).rootValue).toBe(6);
    expect(snapshot.events.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("unexpectedField") });
    // The local subscriber missed the commit; a fresh read is sufficient.
    const lost = { ...snapshot, workspaceRevision: undefined };
    expect(agentRevisionResult(lost)?.kind).toBe("unconfirmed");
    const checked = await checkAgentSave(lost, get);
    expect(checked?.workspaceRevision?.head).toEqual(latest);
    expect(agentRevisionResult(checked!)).toMatchObject({
      kind: "saved", missingComment: true, effect: { name: rootKpi, detail: "6 minutes/ticket (+1)" }
    });
    expect(get).toHaveBeenCalledTimes(2);
    const raw = runtime.agentRuntime.store.getSnapshot(runId);
    const reread = await supervisor.compactSupervisorAwareSnapshot(raw, db);
    expect(reread.workspaceRevision?.head).toEqual(latest);
    // The immutable receipt cannot authenticate a mismatched graph.
    expect((await supervisor.compactSupervisorAwareSnapshot({ ...raw, project: original }, db)).workspaceRevision).toBeUndefined();
    // A different session epoch or a change of ownership mid-read is a
    // reason to withhold the acknowledgement, never to claim the new owner.
    const epoch = snapshot.executionSummary!.sessionEpoch;
    const fence = vi.spyOn(db, "getAgentRunSupervisorFence");
    try {
      fence.mockReturnValueOnce({ sessionEpoch: epoch + 1, ownerToken: "other", orphanTerminated: false });
      expect((await supervisor.compactSupervisorAwareSnapshot(raw, db)).workspaceRevision).toBeUndefined();
      fence.mockReturnValueOnce({ sessionEpoch: epoch, ownerToken: "first", orphanTerminated: false })
        .mockReturnValueOnce({ sessionEpoch: epoch, ownerToken: "second", orphanTerminated: false });
      expect((await supervisor.compactSupervisorAwareSnapshot(raw, db)).workspaceRevision).toBeUndefined();
    } finally { fence.mockRestore(); }
    const authority = runtime.agentRuntime.store.getState(runId).supervisorPersistenceV2;
    expect(authority?.finishReceipt).toMatchObject({ state: "verified", rootValue: 6, runId });
    const stored = db.getAgentRun(runId)!;
    db.updateAgentRun(runId, { publicSnapshot: { ...stored.publicSnapshot, workspaceRevision: undefined } });
    const unknown = await checkAgentSave(lost, get);
    expect(unknown?.workspaceRevision).toBeUndefined();
    expect(agentRevisionResult(unknown!)?.kind).toBe("unconfirmed");
    expect(db.listVdtRevisions(vdtId)).toMatchObject([{ id: head.activeRevisionId },
      { id: latest.activeRevisionId, source: "agent", parentRevisionId: head.activeRevisionId }]);
    db.updateAgentRun(runId, { publicSnapshot: stored.publicSnapshot });
    const manual = db.readVdtRevision(db.getVdtRevision(latest.activeRevisionId!)!);
    manual.graph.nodes.find(node => node.id === "tickets")!.name = "Closed tickets";
    const newer = db.commitVdtRevision({
      actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
      projectId, vdtId, project: manual,
      command: {
        schemaVersion: "revision_commit.v2", expectedActiveRevisionId: latest.activeRevisionId,
        expectedActiveContentIdentity: latest.activeContentIdentity, expectedCommitGeneration: latest.commitGeneration,
        expectedRuntimeGeneration: storage.runtimeGeneration, expectedGenerationVersion: storage.generationVersion,
        idempotencyKey: "manual-change", intent: { source: "user", summary: "New label", validation: null, calculation: null }
      }
    });
    expect((await checkAgentSave(lost, get))?.workspaceRevision).toBeUndefined();
    expect(db.getVdtRevisionHead(vdtId)).toEqual(newer.head);
    expect(db.listVdtRevisions(vdtId)).toHaveLength(3);
    expect(db.readVdtRevision(newer.revision)).toEqual(manual);
    expect(segments).toBe(3);
  } finally {
    if (activeRun) {
      const supervisor = await import("./supervisor-runtime");
      if (supervisor.isStructuredModelAgentRunActive(activeRun)) await supervisor.cancelStructuredModelAgentRun(activeRun, true);
    }
    db.close();
    processRun.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
