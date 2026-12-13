import {
  AgentRunStateSupervisorPersistence,
  AgentSupervisorPersistenceError,
  InMemoryAgentSupervisorPersistence,
  type AgentSessionBinding
} from "@vdt-studio/vdt-agent-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentExecutionBindingRegistry, agentRuntime } from "./runtime";
import * as runtimeModule from "./runtime";
import {
  PublicSupervisorRunError,
  cancelStructuredModelAgentRun,
  compactSupervisorAwareSnapshot,
  currentModelAgentToolCatalogHash,
  deriveModelAgentSessionBindingId,
  handleStructuredModelAgentMessage,
  resetActiveSupervisorRunsForTests
} from "./supervisor-runtime";

const HASH = `sha256:${"a".repeat(64)}`;

describe("public structured Model Agent recovery boundary", () => {
  beforeEach(() => {
    vi.stubEnv("VDT_APP_MODE", "development_web");
    resetActiveSupervisorRunsForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetActiveSupervisorRunsForTests();
  });

  it("fails closed after controller loss without creating a provider/session or advancing the durable epoch", async () => {
    const executionBindingId = `recovery_boundary_${Date.now()}`;
    const state = agentRuntime.store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      workspace: { projectId: `recovery_project_${Date.now()}` },
      executionBindingId,
      providerId: "model_agent"
    });
    const boundAt = "2026-08-26T10:00:00.000Z";
    const binding: AgentSessionBinding = {
      schemaVersion: 2,
      bindingId: deriveModelAgentSessionBindingId(executionBindingId, state.runId),
      runId: state.runId,
      projectId: state.request.workspace!.projectId,
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "http-structured-turn-test-v1",
      backendId: "openai_compatible",
      modelId: "server-owned-model",
      protocolVersion: "structured-turn-v1",
      cliVersion: null,
      toolIsolation: "permission_only",
      qualificationStatus: "unverified",
      capabilityEvidenceHash: null,
      settingsHash: HASH,
      capabilityProfileHash: HASH,
      toolCatalogHash: currentModelAgentToolCatalogHash(),
      externalSessionId: null,
      sessionEpoch: 1,
      boundAt
    };
    const persistence = new AgentRunStateSupervisorPersistence(agentRuntime.store);
    await persistence.createBinding(binding);
    await persistence.saveCheckpoint({
      schemaVersion: 2,
      checkpointId: "checkpoint-waiting-user",
      bindingId: binding.bindingId,
      runId: state.runId,
      sessionEpoch: 1,
      externalSessionId: null,
      lastConfirmedInput: { cursor: "turn-1-input", contentHash: HASH },
      lastConfirmedOutput: { cursor: "provider-cursor-1", contentHash: HASH },
      activeExchange: null,
      activeToolCall: null,
      finishReceipt: null,
      createdAt: "2026-08-26T10:00:01.000Z"
    });
    agentRuntime.store.updateRun(state.runId, {
      status: "needs_user_input",
      phase: "asking_clarifying_questions",
      pendingQuestions: [{
        id: "period",
        question: "Which period?",
        reason: "A time basis is required.",
        required: true,
        expectedAnswerType: "text"
      }]
    });

    const bindingResolve = vi.spyOn(agentExecutionBindingRegistry, "resolve");
    const before = structuredClone(agentRuntime.store.getState(state.runId).supervisorPersistenceV2);
    const snapshot = await compactSupervisorAwareSnapshot(agentRuntime.store.getSnapshot(state.runId));

    expect(snapshot.status).toBe("recovery_required");
    expect(snapshot.pendingQuestions).toBeUndefined();
    expect(snapshot.publicStatus?.message).toContain("no longer controls");
    const reason = "The model returned duplicate alternatives.";
    const stopped = await compactSupervisorAwareSnapshot({
      ...agentRuntime.store.getSnapshot(state.runId),
      status: "recovery_required",
      retryableError: { code: "RECOVERY_REQUIRED", message: reason, createdAt: boundAt, retryCount: 0 }
    });
    expect(stopped.publicStatus).toMatchObject({ phase: "retryable_error", message: reason });
    expect(stopped.pendingQuestions).toBeUndefined();
    expect(snapshot.executionSummary).toMatchObject({
      sessionStatus: "recovery_required",
      recoveryStatus: "recovery_required",
      sessionEpoch: 1
    });
    await expect(handleStructuredModelAgentMessage(state.runId, {
      type: "user_answer",
      answers: { period: "year" }
    })).rejects.toEqual(expect.objectContaining<Partial<PublicSupervisorRunError>>({
      code: "MODEL_AGENT_RECOVERY_REQUIRED",
      status: 409
    }));
    await expect(cancelStructuredModelAgentRun(state.runId)).rejects.toEqual(
      expect.objectContaining<Partial<PublicSupervisorRunError>>({
        code: "MODEL_AGENT_RECOVERY_REQUIRED",
        status: 409
      })
    );

    expect(bindingResolve).not.toHaveBeenCalled();
    expect(agentRuntime.store.getState(state.runId).supervisorPersistenceV2).toEqual(before);
    expect(agentRuntime.store.getState(state.runId).supervisorPersistenceV2?.binding.sessionEpoch).toBe(1);
    expect(agentRuntime.store.getState(state.runId).supervisorPersistenceV2?.checkpoint?.sessionEpoch).toBe(1);
  });

  it("returns 409 and does not write cancelled when cancel cannot arm", async () => {
    const executionBindingId = `final_commit_cancel_${Date.now()}`;
    const state = agentRuntime.store.createRun({
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      workspace: { projectId: `final_commit_project_${Date.now()}` },
      executionBindingId,
      providerId: "model_agent"
    });
    const activeRuns = (globalThis as typeof globalThis & {
      __vdtActiveSupervisorRuns?: Map<string, {
        supervisor: { cancel: () => Promise<{ armed: boolean }>; status: string; close: () => Promise<void>; wait: () => Promise<void> };
        persistence: { close?: () => Promise<void> };
        subscribers: Set<unknown>;
        questionSetId: string | null;
      }>;
    }).__vdtActiveSupervisorRuns;
    expect(activeRuns).toBeDefined();
    activeRuns!.set(state.runId, {
      supervisor: {
        cancel: async () => ({ armed: false }),
        status: "finishing",
        close: async () => undefined,
        wait: async () => undefined
      },
      persistence: {},
      subscribers: new Set(),
      questionSetId: null
    });

    await expect(cancelStructuredModelAgentRun(state.runId)).rejects.toEqual(
      expect.objectContaining<Partial<PublicSupervisorRunError>>({
        code: "MODEL_AGENT_FINAL_COMMITTED",
        status: 409
      })
    );
    expect(agentRuntime.store.getState(state.runId).status).not.toBe("cancelled");
    activeRuns!.delete(state.runId);
  });

  it.each(["MODEL_AGENT_OWNER_ALIVE", "MODEL_AGENT_OWNER_UNVERIFIED", "MODEL_AGENT_RECOVERY_AMBIGUOUS", "MODEL_AGENT_FINAL_COMMITTED"])("preserves actionable %s errors for ordinary cancellation and terminal handoff", async code => {
    const state = agentRuntime.store.createRun({ mode: "generate_vdt", input: { rootKpi: "Revenue" }, providerId: "model_agent" });
    const persistence = Object.assign(new InMemoryAgentSupervisorPersistence(), {
      cancelOrphanedRun: async () => { throw new AgentSupervisorPersistenceError(code, "Actionable recovery guidance."); }
    });
    vi.spyOn(runtimeModule, "createAgentSupervisorPersistence").mockReturnValue(persistence);
    await expect(cancelStructuredModelAgentRun(state.runId, false)).rejects.toMatchObject({ code, message: "Actionable recovery guidance." });
    await expect(cancelStructuredModelAgentRun(state.runId, true)).rejects.toMatchObject({ code, status: 409, message: "Actionable recovery guidance." });
    expect(agentRuntime.store.getState(state.runId).status).not.toBe("cancelled");
  });
});
