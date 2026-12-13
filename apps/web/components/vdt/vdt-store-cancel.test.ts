import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { kpiCanonicalJson } from "@vdt-studio/vdt-core";
import { createIncomingGraphFixture } from "../../../../packages/vdt-core/src/suggestions/incoming-contract.fixtures";
import { AgentStartUnconfirmed, type VdtAgentRunSnapshot } from "@/lib/agent-client";
import { createStartTicket, expectedStartRunId, forgetStart, retainStart, type AgentStartTicket } from "@/lib/agent-start-ticket";
import { smartKpiBlockedReason } from "@/lib/smart-kpi-transaction";

const { cancel, getRun, subscribe, disconnect, getExecutionBindings, startRun, recoverStart } = vi.hoisted(() => ({
  cancel: vi.fn(), getRun: vi.fn(), subscribe: vi.fn(), disconnect: vi.fn(), getExecutionBindings: vi.fn(), startRun: vi.fn(), recoverStart: vi.fn()
}));
vi.mock("@/lib/agent-client", async original => ({
  ...await original<typeof import("@/lib/agent-client")>(),
  createAgentClient: () => ({ cancel, getRun, subscribe, getExecutionBindings, startRun, recoverStart })
}));
const originalFetch = globalThis.fetch;
const memory = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => memory.set(key, value),
  removeItem: (key: string) => memory.delete(key)
});
const { useVdtStudioStore: store } = await import("./vdt-store");
const { GenerateActivityPanel } = await import("./generate-activity-panel");
function expectElapsed(elapsed: string) {
  const activity = store.getState().generateActivity!;
  const html = renderToStaticMarkup(createElement(GenerateActivityPanel, { activity, onCancel: vi.fn() }));
  expect(html).toContain(`data-testid="generate-activity-elapsed">${elapsed}</span>`);
}
const timestamp = "2026-10-21T10:00:00.000Z";
function snapshot(status: "needs_user_input" | "cancelled"): VdtAgentRunSnapshot {
  return {
    runId: "paused_agent", status, phase: "asking_clarifying_questions",
    request: { mode: "deepen_node", input: { rootKpi: "Output" }, providerId: "mock", options: {} },
    project: createIncomingGraphFixture("measured"), selectedSkills: [], events: [], chatMessages: [],
    publicStatus: { phase: "waiting_user", message: "Waiting for your answer.", updatedAt: timestamp },
    visibleContext: { threadId: "paused_agent", visibleTitle: "Output", brief: { rootKpi: "Output" }, visibleMessages: [] },
    pendingQuestions: [{ id: "basis", question: "Which basis?", reason: "Required.", required: true }],
    executionSummary: {
      schemaVersion: 2, executionProfile: "model_agent", engineId: "in-product-model-agent", engineAdapterId: "http-structured-test-v1",
      backendId: "mock", modelId: "fixture", protocolVersion: "structured-turn-v1", cliVersion: null,
      toolIsolation: "permission_only", qualificationStatus: "unverified", capabilityEvidenceHash: null,
      capabilityProfileHash: `sha256:${"a".repeat(64)}`, toolCatalogHash: `sha256:${"b".repeat(64)}`,
      sessionStatus: "checkpointed", recoveryStatus: "ready", sessionEpoch: 1, externalSessionBound: false,
      lastCheckpointId: "fixture-checkpoint", pendingOperation: null, finishState: null, boundAt: timestamp, updatedAt: timestamp
    },
    createdAt: timestamp, updatedAt: timestamp
  };
}
beforeEach(() => {
  memory.clear(); cancel.mockReset().mockResolvedValue(undefined);
  getRun.mockReset().mockResolvedValue(snapshot("cancelled"));
  disconnect.mockReset(); subscribe.mockReset().mockReturnValue(disconnect);
  const project = createIncomingGraphFixture("measured");
  store.setState({ project, projectRevision: 1, selectedNodeId: "target", activeScenarioId: "",
    workspace: { activePanel: "vdt", activeProjectId: "owner", activeVdtId: undefined, projectSummaries: [], isLoading: false, isMutating: false },
    smartKpiOperation: undefined, smartKpiRebaseRequired: undefined, smartKpiFencedRunIds: [], smartKpiMutation: { status: "idle", canUndo: false },
    pendingIncomingKpiRestart: undefined, agentChatHistory: [], agentRun: undefined, generateActivity: undefined,
    activeAgentRunId: undefined, agentPendingQuestions: undefined, aiError: undefined, agentError: undefined, isGenerating: false
  });
  store.getState().applyAgentGraphPatch(snapshot("needs_user_input"));
  store.getState().connectAgentEvents("paused_agent");
});
afterEach(() => {
  vi.restoreAllMocks();
  store.getState().startNewAgentChat();
});

it("freezes the clock at the server question even when a paused chat reloads much later", async () => {
  store.getState().applyAgentGraphPatch({
    ...snapshot("needs_user_input"), updatedAt: new Date(Date.parse(timestamp) + 3700).toISOString()
  });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(timestamp) + 180000);
  await store.persist.rehydrate();
  expectElapsed("0:03");
});

describe("Submitting an agent run", () => {
  const options = { executionBindingId: "synthetic_model_binding" };
  let issued: AgentStartTicket, issuedRunId: string;
  const accepted = () => ({ ok: true, runId: issuedRunId, snapshot: { ...snapshot("needs_user_input"), runId: issuedRunId } });
  beforeEach(async () => {
    store.getState().startNewAgentChat();
    issued = await createStartTicket("Synthetic fixture");
    issuedRunId = await expectedStartRunId(issued.id);
    getRun.mockImplementation(async runId => ({ ...snapshot("cancelled"), runId }));
    getExecutionBindings.mockReset().mockResolvedValue({ bindings: [] });
    startRun.mockReset().mockImplementation(async (_request, onDispatch) => {
      onDispatch(issued);
      return accepted();
    });
    subscribe.mockClear();
  });

  it.each([[3700, "0:03"], [6300, "0:06"]] as const)(
    "shows the original %i ms run completed inside POST on receipt, reload and reopen", async (duration, elapsed) => {
      const end = new Date(Date.parse(timestamp) + duration).toISOString();
      startRun.mockImplementationOnce(async (_request, onDispatch) => {
        onDispatch(issued);
        return { ...accepted(), snapshot: {
          ...accepted().snapshot, status: "succeeded", pendingQuestions: undefined, updatedAt: end,
          ...(duration === 3700 ? { completedAt: end } : {})
        } };
      });
      expect(await store.getState().startAgentRun("Edit the driver", options)).toBe(true);
      expect(store.getState().generateActivity).toMatchObject({ startedAt: timestamp, completedAt: end, status: "ready" });
      expectElapsed(elapsed);

      // Older panels saved the time the client received the completed run.
      const persisted = JSON.parse(memory.get("vdt-studio-state")!);
      const old = persisted.state.agentChatHistory.find((entry: { runId: string }) => entry.runId === issuedRunId);
      old.startedAt = old.activity.startedAt = persisted.state.generateActivity.startedAt = end;
      memory.set("vdt-studio-state", JSON.stringify(persisted));
      await store.persist.rehydrate();
      expect(store.getState().agentChatHistory.find(entry => entry.runId === issuedRunId)?.startedAt).toBe(timestamp);
      expectElapsed(elapsed);
      store.getState().startNewAgentChat();
      expect(store.getState().openAgentChat(issuedRunId)).toBe(true);
      expectElapsed(elapsed);
    }
  );

  it("aborts discovery immediately and ignores a late result even after a retry", async () => {
    let finish!: (value: { bindings: never[] }) => void;
    getExecutionBindings.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = store.getState().startAgentRun("First instruction", options);
    expect(store.getState().agentStartPending?.phase).toBe("preparing");
    expect(JSON.parse(memory.get("vdt-studio-state")!).state).not.toHaveProperty("agentStartPending");
    await expect(store.getState().startAgentRun("Duplicate", options)).resolves.toBe(false);
    expect(getExecutionBindings).toHaveBeenCalledOnce();
    store.getState().cancelGenerate();
    expect(getExecutionBindings.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(store.getState().isGenerating).toBe(false);
    expect(store.getState().agentStartPending).toBeUndefined();
    await expect(store.getState().startAgentRun("Retry", options)).resolves.toBe(true);
    finish({ bindings: [] });
    await expect(first).resolves.toBe(false);
    expect(startRun).toHaveBeenCalledOnce();
    expect(startRun.mock.calls[0]![0].input.prompt).toBe("Retry");
    expect(cancel).not.toHaveBeenCalled();
    expect(store.getState().activeAgentRunId).toBe(issuedRunId);
  });

  it("keeps a submitted start until the server returns its ID, then stops exactly that run once", async () => {
    let finish!: (value: { runId: string; snapshot: VdtAgentRunSnapshot }) => void;
    startRun.mockImplementationOnce((_request, onDispatch) => new Promise(resolve => {
      onDispatch(issued);
      finish = resolve;
    }));
    const before = store.getState().project;
    const pending = store.getState().startAgentRun("Add a driver", options);
    const startedAt = store.getState().agentStartPending?.startedAt;
    expect(startedAt).toBeTruthy();
    await vi.waitFor(() => expect(startRun).toHaveBeenCalledOnce());
    expect(store.getState().agentStartPending).toMatchObject({ phase: "starting", startedAt });
    store.getState().cancelGenerate();
    store.getState().cancelGenerate();
    expect(store.getState().agentStartPending).toMatchObject({ phase: "stopping", startedAt });
    await expect(store.getState().startAgentRun("Duplicate", options)).resolves.toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    finish(accepted());
    await expect(pending).resolves.toBe(false);
    expect(startRun).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledExactlyOnceWith(issuedRunId, { awaitTerminal: true });
    expect(subscribe).not.toHaveBeenCalled();
    expect(store.getState().agentStartPending).toBeUndefined();
    expect(store.getState().generateActivity?.status).toBe("cancelled");
    expect(store.getState().project).toBe(before);
    expect(store.getState().isGenerating).toBe(false);
  });

  it("never cancels a different run when the start receipt has mismatched IDs", async () => {
    startRun.mockImplementationOnce(async (_request, onDispatch) => {
      onDispatch(issued);
      store.getState().cancelGenerate();
      return { ...accepted(), snapshot: snapshot("needs_user_input") };
    });
    await expect(store.getState().startAgentRun("Add a driver", options)).resolves.toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect(store.getState().agentError).toContain("could not be confirmed");
    expect(store.getState().agentStartPending).toBeUndefined();
    expect(store.getState().isGenerating).toBe(false);
    recoverStart.mockReset().mockResolvedValueOnce(undefined);
    expect(await store.getState().checkPendingAgentStart()).toBe(true);
  });

  it("refuses a start response without a dispatch receipt", async () => {
    startRun.mockResolvedValueOnce(accepted());
    expect(await store.getState().startAgentRun("Add a driver", options)).toBe(false);
    expect(store.getState().agentRun).toBeUndefined();
    expect(subscribe).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it.each([false, true])("rejects a consistent response for the other window and keeps the original receipt (early Stop: %s)", async stop => {
    const runId = await expectedStartRunId(crypto.randomUUID());
    const other = { ok: true, runId, snapshot: { ...snapshot("needs_user_input"), runId } };
    startRun.mockImplementationOnce(async (_request, onDispatch) => {
      onDispatch(issued);
      if (stop) store.getState().cancelGenerate();
      return other;
    });
    expect(await store.getState().startAgentRun("Add a driver", options)).toBe(false);
    expect(subscribe).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(store.getState().agentRun).toBeUndefined();
    recoverStart.mockReset().mockResolvedValueOnce(other).mockResolvedValueOnce(undefined);
    expect(await store.getState().checkPendingAgentStart()).toBe(true);
    expect(recoverStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...issued, stop }));
    expect(store.getState().agentRun).toBeUndefined();
    expect(await store.getState().checkPendingAgentStart()).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
    expect(startRun).toHaveBeenCalledOnce();
  });

  it("does not transfer an unconfirmed Stop to another conversation in the same tree", async () => {
    const key = JSON.stringify({ workspaceId: "owner", vdtId: "tree" });
    const ticket = { id: crypto.randomUUID(), hash: "a".repeat(64), conversationId: "first", stop: true, createdAt: Date.now() };
    store.setState(state => ({ workspace: { ...state.workspace, activeVdtId: "tree" } }));
    retainStart(key, ticket);
    try {
      const other = snapshot("needs_user_input");
      other.runId = await expectedStartRunId(ticket.id);
      other.request = { ...other.request, conversationId: "second", workspace: { projectId: "owner", vdtId: "tree" } };
      recoverStart.mockReset().mockResolvedValueOnce({ ok: true, runId: other.runId, snapshot: other });
      expect(await store.getState().checkPendingAgentStart()).toBe(true);
      expect(store.getState().agentRun).toBeUndefined();
      expect(store.getState().agentStartPending).toBeUndefined();
      expect(store.getState().agentError).toContain("could not be confirmed");
      expect(cancel).not.toHaveBeenCalled();
      expect(startRun).not.toHaveBeenCalled();
    } finally { forgetStart(key, ticket); }
  });

  it("offers a history check after sixteen offline minutes without automatically resending on wake", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const ticket = { id: crypto.randomUUID(), hash: "a".repeat(64) };
    startRun.mockImplementationOnce(async (_request, onDispatch) => {
      onDispatch(ticket);
      throw new AgentStartUnconfirmed();
    });
    recoverStart.mockReset().mockRejectedValueOnce(new Error("Still offline"));
    expect(await store.getState().startAgentRun("Add a driver", options)).toBe(false);
    clock.mockReturnValue(Date.now() + 16 * 60_000);
    await store.getState().resumePersistedAgentRun();
    expect(store.getState().aiError).toContain("Review chat history");
    expect(await store.getState().checkPendingAgentStart()).toBe(false);
    await store.getState().resumePersistedAgentRun();
    expect(startRun).toHaveBeenCalledOnce();
    expect(recoverStart).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
  });

  it.each([true, false])("recovers a lost receipt across a second connectivity failure without another start (stop: %s)", async stop => {
    const ticket = issued;
    const tab = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      setItem: (key: string, value: string) => tab.set(key, value),
      getItem: (key: string) => tab.get(key) ?? null,
      removeItem: (key: string) => tab.delete(key)
    });
    startRun.mockImplementationOnce(async (_request, onDispatch) => {
      onDispatch(ticket);
      if (stop) store.getState().cancelGenerate();
      throw new AgentStartUnconfirmed();
    });
    recoverStart.mockReset().mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce(accepted());
    expect(await store.getState().startAgentRun("Private instruction", options)).toBe(false);
    expect(JSON.stringify([...tab.values()])).not.toContain("Private instruction");
    expect(tab.size).toBe(1);
    expect(await store.getState().startAgentRun("Private instruction", options)).toBe(false);
    expect(store.getState().isGenerating).toBe(false);
    await store.getState().resumePersistedAgentRun();
    expect(recoverStart).toHaveBeenLastCalledWith(expect.objectContaining({ ...ticket, stop }));
    expect(startRun).toHaveBeenCalledOnce();
    expect(tab.size).toBe(0);
    if (stop) {
      expect(cancel).toHaveBeenCalledExactlyOnceWith(issuedRunId, { awaitTerminal: true });
      expect(store.getState().generateActivity?.status).toBe("cancelled");
    } else {
      expect(cancel).not.toHaveBeenCalled();
      expect(store.getState().activeAgentRunId).toBe(issuedRunId);
    }
  });

  it("keeps an accepted run when live updates cannot attach, without posting twice", async () => {
    subscribe.mockImplementationOnce(() => { throw new Error("Events unavailable"); });
    await expect(store.getState().startAgentRun("Add a driver", options)).resolves.toBe(true);
    expect(startRun).toHaveBeenCalledOnce();
    expect(store.getState().activeAgentRunId).toBe(issuedRunId);
    expect(store.getState().agentError).toContain("Reopen this chat");
    expect(store.getState().agentStartPending).toBeUndefined();
  });
});

describe("ordinary Cancel and Smart availability", () => {
  it("still sends Stop on browser quota failure, retaining the in-memory receipt until terminal confirmation", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new DOMException("Full", "QuotaExceededError"); });
    getRun.mockRejectedValueOnce(new Error("Lost terminal snapshot."));
    store.getState().cancelGenerate();
    await vi.waitFor(() => expect(store.getState().agentError).toContain("Retry Stop before reloading"));
    expect(cancel).toHaveBeenCalledExactlyOnceWith("paused_agent", { awaitTerminal: true });
    expect(store.getState().pendingIncomingKpiRestart?.terminalCleanupConfirmed).toBe(true);
    expect(smartKpiBlockedReason(store.getState())).toMatch(/cleanup|active agent/);
    expect(store.getState().generateActivity?.canCancel).toBe(true);
    await store.getState().cancelAgentRun();
    expect(cancel).toHaveBeenCalledOnce();
    expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
    expect(store.getState().generateActivity?.status).toBe("cancelled");
    expect(store.getState().smartKpiFencedRunIds).toContain("paused_agent");
  });

  it("strips legacy copy progress from hydrated active activity and reselected history", async () => {
    const key = "vdt-studio-state";
    const persisted = JSON.parse(memory.get(key)!);
    const activity = { ...persisted.state.generateActivity, savedCopyOutcome: "Creating saved copy…" };
    persisted.state.generateActivity = activity;
    persisted.state.agentChatHistory = [{ ...persisted.state.agentChatHistory[0], activity }];
    memory.set(key, JSON.stringify(persisted));
    await store.persist.rehydrate();
    expect(store.getState().generateActivity?.savedCopyOutcome).toBeUndefined();
    expect(store.getState().openAgentChat("paused_agent")).toBe(true);
    expect(store.getState().generateActivity?.savedCopyOutcome).toBeUndefined();
    store.setState({ generateActivity: { ...activity, savedCopyOutcome: "The copy failed." } });
    await store.persist.rehydrate();
    expect(store.getState().generateActivity?.savedCopyOutcome).toBe("The copy failed.");
  });

  it("keeps compatibility-agent Cancel usable without requiring a Supervisor cleanup receipt", async () => {
    const run = store.getState().agentRun!;
    store.setState({ agentRun: { ...run, executionSummary: { ...run.executionSummary!, engineAdapterId: "http-compatibility-v1" } } });
    await store.getState().cancelAgentRun();
    expect(cancel).toHaveBeenCalledWith("paused_agent", undefined);
    expect(store.getState().generateActivity?.status).toBe("cancelled");
    expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
  });

  it("allows retry after a server failure, confirms cleanup, preserves graph edits and unblocks Smart", async () => {
    cancel.mockRejectedValueOnce(new Error("Agent cancellation failed. Retry Cancel."));
    store.getState().cancelGenerate();
    await vi.waitFor(() => expect(store.getState().agentError).toContain("Retry Cancel"));
    expect(store.getState().generateActivity).toMatchObject({ status: "needs_user_input", cancelRequested: false, canCancel: true });
    expect(disconnect).not.toHaveBeenCalled();
    expect(smartKpiBlockedReason(store.getState())).toMatch(/cleanup|active agent/);
    expect(store.getState().pendingIncomingKpiRestart).toMatchObject({ runId: "paused_agent" });

    store.getState().updateNodeBaselineValue("target", 99);
    const before = kpiCanonicalJson(store.getState().project), revision = store.getState().projectRevision;
    await store.getState().cancelAgentRun();
    expect(cancel).toHaveBeenLastCalledWith("paused_agent", { awaitTerminal: true });
    expect(store.getState().generateActivity).toMatchObject({ status: "cancelled", cancelRequested: false, canCancel: false });
    expect(store.getState().agentPendingQuestions).toBeUndefined();
    expect(store.getState().isGenerating).toBe(false);
    expect(store.getState().activeAgentRunId).toBeUndefined();
    expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
    expect(store.getState().smartKpiFencedRunIds).toContain("paused_agent");
    expect(store.getState().aiError).toBeUndefined();
    expect(smartKpiBlockedReason(store.getState())).toBeUndefined();
    expect(kpiCanonicalJson(store.getState().project)).toBe(before);
    expect(store.getState().projectRevision).toBe(revision);
    store.getState().applyAgentGraphPatch(snapshot("needs_user_input"));
    expect(smartKpiBlockedReason(store.getState())).toBeUndefined();
  });

  it("replays a confirmed interrupted stop after the terminal read fails and the browser reloads", async () => {
    const paused = snapshot("needs_user_input");
    const interrupted = {
      ...paused, status: "recovery_required" as const, pendingQuestions: undefined,
      executionSummary: { ...paused.executionSummary!, sessionStatus: "recovery_required" as const, recoveryStatus: "recovery_required" as const }
    };
    store.getState().applyAgentGraphPatch(interrupted);
    expect(store.getState().generateActivity).toMatchObject({ status: "recovery_required", canCancel: true });
    expect(store.getState().agentPendingQuestions).toBeUndefined();
    getRun.mockRejectedValueOnce(new Error("Network disconnected after the stop committed."));
    await store.getState().cancelAgentRun();
    expect(store.getState().pendingIncomingKpiRestart).toMatchObject({ terminalCleanupConfirmed: true });
    await store.persist.rehydrate();
    expect(smartKpiBlockedReason(store.getState())).toMatch(/cleanup/);
    await store.getState().cancelAgentRun();
    expect(cancel).toHaveBeenCalledOnce();
    expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
    expect(smartKpiBlockedReason(store.getState())).toBeUndefined();
  });

  it.each(["clean", "dirty", "late edit", "scope changed"] as const)("keeps the original scoped when opening a saved copy from a %s draft", async variant => {
    const interrupted = { ...snapshot("needs_user_input"), status: "recovery_required" as const };
    store.getState().applyAgentGraphPatch(interrupted);
    const source = store.getState();
    const owner = { id: "owner", name: "Owner" };
    const vdt = { id: "copy", projectId: "owner", name: "Saved copy" };
    const head = { schemaVersion: "vdt_revision_head.v2" as const, vdtId: "copy", projectId: "owner", activeRevisionId: "copy_revision",
      activeContentIdentity: null, pendingRevisionId: null, commitGeneration: 1 };
    const runtimeState = { schemaVersion: "project_runtime_state.v1", projectId: "owner", runtimeGeneration: "v1", generationVersion: 1,
      migrationState: "not_started", writeState: "enabled", updatedAt: timestamp };
    store.setState({
      workspace: { ...source.workspace, activeVdtId: "original",
        draftRevisionBase: { projectId: "owner", vdtId: "original", expectedHead: { schemaVersion: "vdt_revision_cas.v1",
          activeRevisionId: "original_revision", activeContentIdentity: null, commitGeneration: 1 },
          expectedRuntime: { schemaVersion: "project_runtime_cas.v1", runtimeGeneration: "v1", generationVersion: 1 } }
      },
      pendingIncomingKpiRestart: { runId: interrupted.runId, workspaceId: "owner", vdtId: "original" }
    });
    if (variant === "dirty") store.getState().updateNodeBaselineValue("target", 99);
    const mockFetch = vi.fn()
      .mockImplementationOnce(async () => {
        if (variant === "late edit") store.getState().updateNodeBaselineValue("target", 99);
        if (variant === "scope changed") {
          expect(store.getState().openAgentChat(interrupted.runId)).toBe(true);
          expect(store.getState().generateActivity?.savedCopyOutcome).toBe("Creating saved copy…");
          await store.getState().continueFromSavedCopy();
          expect(mockFetch).toHaveBeenCalledTimes(1);
          store.setState(current => ({ workspace: { ...current.workspace, activeVdtId: "elsewhere" } }));
        }
        return Response.json({ ok: true, vdtId: "copy" });
      })
      .mockResolvedValueOnce(Response.json({ ok: true, schemaVersion: "vdt_load_response.v1", vdt, head, runtimeState,
        summary: { project: owner, vdts: [{ vdt, head }], runtimeState }, revisions: [], activeProject: source.project }));
    vi.stubGlobal("fetch", mockFetch);
    try {
      await store.getState().continueFromSavedCopy();
      if (variant === "scope changed") {
        expect(store.getState().workspace.activeVdtId).toBe("elsewhere");
        expect(store.getState().generateActivity?.savedCopyOutcome).toBeUndefined();
        expect(store.getState().pendingIncomingKpiRestart?.runId).toBe(interrupted.runId);
        expect(mockFetch).toHaveBeenCalledTimes(1);
        return;
      }
      if (variant !== "clean") {
        expect(store.getState().workspace.activeVdtId).toBe("original");
        expect(kpiCanonicalJson(store.getState().project)).not.toBe(kpiCanonicalJson(source.project));
        expect(store.getState().pendingIncomingKpiRestart?.runId).toBe(interrupted.runId);
        expect(mockFetch.mock.calls.every(([url, init]) => String(url).includes("saved-copy") || !init?.method)).toBe(true);
        return;
      }
      expect(store.getState().workspace.activeVdtId).toBe("copy");
      expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
      expect(store.getState().savedCopyStopMarkers?.original?.runId).toBe(interrupted.runId);
      await store.persist.rehydrate();
      store.getState().applyAgentGraphPatch(interrupted);
      expect(store.getState().agentRun).toBeUndefined();
      expect(store.getState().savedCopyStopMarkers?.original?.runId).toBe(interrupted.runId);
      expect(smartKpiBlockedReason(store.getState())).toBeUndefined();
      expect(mockFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.stubGlobal("fetch", originalFetch);
      store.setState({ savedCopyStopMarkers: undefined });
    }
  });

  it("keeps cancelled SSE and reload from bypassing unconfirmed cleanup, while restoring Cancel for retry", async () => {
    let reject!: (error: Error) => void;
    cancel.mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
    store.getState().cancelGenerate();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    store.getState().applyAgentGraphPatch(snapshot("cancelled"));
    expect(store.getState().generateActivity?.status).toBe("needs_user_input");
    await store.persist.rehydrate();
    expect(store.getState().generateActivity).toMatchObject({ cancelRequested: false, canCancel: true });
    expect(smartKpiBlockedReason(store.getState())).toMatch(/cleanup/);
    reject(new Error("Cleanup not confirmed."));
    await vi.waitFor(() => expect(store.getState().agentError).toBe("Cleanup not confirmed."));
  });

  it.each(["success", "failure"])("ignores a late cancellation %s after changing the active VDT and run", async outcome => {
    let resolve!: () => void, reject!: (error: Error) => void;
    cancel.mockImplementationOnce(() => new Promise<void>((done, fail) => { resolve = done; reject = fail; }));
    const pending = store.getState().cancelAgentRun();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    store.setState({ workspace: { ...store.getState().workspace, activeProjectId: "other_owner" },
      activeAgentRunId: "other_run", agentRun: { ...snapshot("needs_user_input"), runId: "other_run" },
      aiError: "other view", agentError: "other view", agentConnectionStatus: "connected" });
    if (outcome === "success") resolve(); else reject(new Error("Old run failure."));
    await pending;
    expect(getRun).not.toHaveBeenCalled();
    expect(disconnect).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ activeAgentRunId: "other_run", aiError: "other view", agentError: "other view", agentConnectionStatus: "connected" });
  });
});
