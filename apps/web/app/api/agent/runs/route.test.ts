import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalRuntimeContext, AGENT_DECISION_TIMEOUT_FLOOR_MS } from "@vdt-studio/local-runner/server-runtime";
import type { AgentCapabilityProfile } from "@vdt-studio/vdt-agent-runtime";
import { VdtBuilderSession } from "@vdt-studio/vdt-core";
import { VdtStorageError } from "@vdt-studio/storage";
import { loadDefaultSkillLibrary, retrieveSkills } from "@vdt-studio/vdt-agent";
import { openVdtStorageDatabase } from "../../vdt/storage-database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getExecutionBindings, POST as startRun } from "./route";
import { GET as getRun } from "./[runId]/route";
import { GET as getEvents } from "./[runId]/events/route";
import { POST as postMessage } from "./[runId]/messages/route";
import { POST as cancelRun } from "./[runId]/cancel/route";
import { agentExecutionBindingRegistry, agentRuntime } from "./runtime";
import { AgentExecutionBindingRegistry, DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID } from "./execution-bindings";
import { openAiSessionBindings } from "./byok-bindings";
import { createLocalModelAgentBinding } from "./local-model-bindings";
import {
  buildModelProviderTurnPayload,
  currentModelAgentToolCatalogHash,
  deriveModelAgentSessionBindingId,
  isStructuredModelAgentRunActive,
  resetActiveSupervisorRunsForTests
} from "./supervisor-runtime";

const fakeCodex = fileURLToPath(new URL("../../../../../../packages/local-runner/src/server/fixtures/fake-codex.cjs", import.meta.url));
const runtimeGlobal = globalThis as typeof globalThis & {
  __vdtAgentRuntime?: unknown;
  __vdtStudioDevelopmentRuntime?: ReturnType<typeof createLocalRuntimeContext>;
  __vdtAgentExecutionBindingRegistry?: unknown;
  __vdtExternalAgentEngines?: unknown;
  __vdtCursorSessionBindingProbe?: unknown;
  __vdtCliSessionRegistrationOutcomes?: unknown;
};

function jsonRequest(url: string, body: unknown, init?: RequestInit) {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...init
  });
}

function openAiStructuredResponse(output: unknown): Response {
  return new Response(JSON.stringify({
    choices: [{ message: { content: JSON.stringify(output) } }]
  }), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function skillResolutionResponse(init: RequestInit | undefined, skillId?: string, reason = "The skill covers the requested process."): Response | undefined {
  const body = JSON.parse(String(init?.body));
  const content: string = body.messages.filter((message: { role: string }) => message.role === "user").at(-1).content;
  const prompt = JSON.parse(content.split("\n\nThe previous response was invalid:", 1)[0]!);
  const resolution = prompt.hostObservation?.skillResolution;
  if (!resolution || resolution.outcome) return undefined;
  const read = resolution.reads?.find((receipt: { skillId: string }) => receipt.skillId === skillId);
  const call = !resolution.catalogBrowsed ? { toolName: "skill.list", args: {} }
    : !skillId && typeof resolution.nextOffset === "number"
      ? { toolName: "skill.list", args: { offset: resolution.nextOffset } }
    : !skillId ? { toolName: "skill.report_gap", args: { reason: "No catalog skill covers the requested process." } }
    : !read ? { toolName: "skill.read", args: { skillId } }
    : { toolName: "skill.select", args: { skillId, readReceiptId: read.readReceiptId, reason } };
  if (read && call.toolName === "skill.select") {
    expect(body.response_format.json_schema.schema.$defs.controlCall.anyOf).toContainEqual(expect.objectContaining({
      properties: expect.objectContaining({
        toolName: { const: "skill.select", type: "string" },
        args: { anyOf: expect.arrayContaining([expect.objectContaining({ properties: expect.objectContaining({
          readReceiptId: { const: read.readReceiptId, type: "string" },
          confirmMethod: { anyOf: [{ type: "boolean" }, { type: "null" }] }
        }) })]) }
      })
    }));
  }
  return openAiStructuredResponse({
    turnId: body.response_format?.json_schema?.schema?.properties?.turnId?.const ?? prompt.exchangeId,
    sessionState: "Resolving the skill before construction.",
    assistantMessage: { messageId: `${prompt.exchangeId}:summary`, text: "I’ll review the catalog and build the requested factor tree." },
    action: { type: "action_batch", batch: { calls: [{ ...call, externalCallId: `${prompt.exchangeId}:skill` }] } }
  });
}

async function readJson(response: Response) {
  return await response.json() as {
    schemaVersion?: string;
    ok: boolean;
    runId?: string;
    status?: string;
    snapshot?: {
      runId: string;
      status: string;
      request?: {
        executionBindingId?: string;
        providerConfig?: Record<string, unknown>;
        workspace?: { vdtId?: string };
      };
      executionSummary?: {
        executionProfile: string;
        engineAdapterId: string;
        backendId: string;
        modelId: string;
        protocolVersion: string;
        cliVersion: string | null;
        toolIsolation: string;
        qualificationStatus: string;
        capabilityEvidenceHash: string | null;
        capabilityProfileHash: string;
        toolCatalogHash: string;
        sessionStatus?: string;
        recoveryStatus?: string;
        sessionEpoch?: number;
      };
      visibleContext?: { brief?: { businessContext?: string } };
      finalReport?: string;
      pendingQuestions?: Array<{ id: string }>;
      selectedSkills: Array<{ id: string }>;
      draftProject?: { rootNodeId: string; graph: { nodes: Array<{ id: string; baselineValue?: number }> } };
      events: Array<{ type: string; seq: number }>;
    };
    error?: { code?: string; message?: string; retryable?: boolean };
  };
}

function agentRunIds(): string[] {
  return [...((agentRuntime.store as unknown as { runs: Map<string, unknown> }).runs.keys())];
}

async function waitForNewAgentRun(previousIds: string[]): Promise<string> {
  const previous = new Set(previousIds);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const runId = agentRunIds().find((id) => !previous.has(id));
    if (runId) return runId;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for agent run.");
}

async function waitForRunSnapshot(
  runId: string,
  predicate: (snapshot: NonNullable<Awaited<ReturnType<typeof readJson>>["snapshot"]>) => boolean
) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await getRun(new Request(`http://localhost:3000/api/agent/runs/${runId}`), {
      params: Promise.resolve({ runId })
    });
    const body = await readJson(response);
    if (body.snapshot && predicate(body.snapshot)) {
      return body.snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const state = agentRuntime.store.getState(runId);
  throw new Error(`Timed out waiting for agent run "${runId}": ${JSON.stringify({
    status: state.status,
    error: state.error,
    pendingQuestions: state.pendingQuestions?.map((question) => question.id),
    lastToolResult: state.lastToolResult,
    durableTail: state.supervisorPersistenceV2?.eventOutbox?.slice(-4)
  })}`);
}

async function waitForManagedRuntimeRun() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((runtimeGlobal.__vdtStudioDevelopmentRuntime?.runs.size ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for managed runtime request.");
}

async function waitForProviderCalls(providerFetch: { mock: { calls: unknown[][] } }, count: number) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (providerFetch.mock.calls.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${count} provider call${count === 1 ? "" : "s"}.`);
}

async function waitForSupervisorReleased(runId: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!isStructuredModelAgentRunActive(runId)) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for Supervisor lifecycle cleanup for ${runId}.`);
}

beforeEach(() => {
  vi.stubEnv("VDT_APP_MODE", "development_web");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetActiveSupervisorRunsForTests();
  delete runtimeGlobal.__vdtStudioDevelopmentRuntime;
});

describe("agent runs API", { timeout: 30_000 }, () => {
  it("publishes only read-only binding summaries and selects the server default by opaque ID", async () => {
    const response = await getExecutionBindings(new Request("http://localhost/api/agent/runs"));
    const body = await response.json() as {
      schemaVersion: number;
      ok: boolean;
      defaultBindingId: string | null;
      bindings: Array<Record<string, unknown>>;
    };

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toMatchObject({
      schemaVersion: 1,
      ok: true,
      defaultBindingId: DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID,
      bindings: [expect.objectContaining({
        bindingId: DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID,
        executionProfile: "model_agent",
        engineAdapterId: "http-structured-replay-canary-v1",
        backendId: "mock",
        modelId: "deterministic-test-model"
      })]
    });
    expect(JSON.stringify(body)).not.toMatch(/apiKey|executable|providerConfig|securityConfig/);
  });

  it("serializes the initial delta once and keeps later continuation prompts bounded", () => {
    const marker = `large-context-${"x".repeat(32_000)}`;
    const contextHash = `sha256:${"a".repeat(64)}`;
    const payload = buildModelProviderTurnPayload({
      exchangeId: "exchange-1",
      stableCallKey: "turn-1",
      previousCursor: null,
      delta: {
        type: "initial_context",
        context: { marker, project: { nodes: [{ id: "root" }] } },
        contextHash
      }
    });

    expect(payload.input).toEqual({
      exchangeId: "exchange-1",
      stableCallKey: "turn-1",
      previousCursor: null,
      deltaType: "initial_context"
    });
    expect(payload.input).not.toHaveProperty("delta");
    expect(payload.userPrompt.split(marker)).toHaveLength(2);

    const secondPayload = buildModelProviderTurnPayload({
      exchangeId: "exchange-2",
      stableCallKey: "turn-2",
      previousCursor: "cursor-1",
      delta: {
        type: "tool_results",
        batchId: "batch-1",
        results: [{ status: "succeeded", resultHash: `sha256:${"b".repeat(64)}` }]
      }
    }, {
      schemaVersion: 1,
      contextHash,
      confirmedTurnCount: 1,
      lastConfirmed: {
        exchangeId: "exchange-1",
        stableCallKey: "turn-1",
        cursor: "cursor-1",
        inputHash: `sha256:${"c".repeat(64)}`,
        outputHash: `sha256:${"d".repeat(64)}`
      },
      semanticState: "Goal: build Ore hauled VDT. Confirmed: initial brief. Pending: apply the first tool batch."
    });
    const secondPrompt = JSON.parse(secondPayload.userPrompt) as Record<string, unknown>;
    expect(secondPrompt).not.toHaveProperty("initialContext");
    expect(secondPrompt).not.toHaveProperty("project");
    expect(secondPrompt).toMatchObject({
      sessionContinuation: {
        semanticState: "Goal: build Ore hauled VDT. Confirmed: initial brief. Pending: apply the first tool batch."
      }
    });
    expect(secondPayload.userPrompt).not.toContain(marker);
    expect(secondPayload.userPrompt).not.toContain('"initialContext"');
    expect(secondPayload.userPrompt).not.toContain('"project"');
    expect(new TextEncoder().encode(secondPayload.userPrompt).byteLength).toBeLessThan(2_048);
    expect(deriveModelAgentSessionBindingId("binding", "run-a")).not.toBe(
      deriveModelAgentSessionBindingId("binding", "run-b")
    );
  });

  it("resolves a binding-only start on the server and persists its authoritative execution identity", async () => {
    const hash = `sha256:${"b".repeat(64)}`;
    const capability: Extract<AgentCapabilityProfile, { executionProfile: "model_agent" }> = {
      schemaVersion: 1,
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "legacy-micro-cli-compat-test-v1",
      backendId: "mock",
      protocolVersion: "structured-turn-v1",
      sessionStrategy: "structured_turn",
      toolCatalogHash: hash,
      toolIsolation: "permission_only",
      qualification: {
        status: "unverified",
        platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
        testedAt: null,
        evidenceHash: null
      },
      supportsNativeSession: false,
      supportsResume: false,
      supportsStructuredEvents: true,
      supportsToolBridge: true,
      supportsQuestions: true,
      supportsCancellation: true,
      supportsUsageMetrics: true,
      cli: null
    };
    const bindingId = `model_agent_route_${Date.now()}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId,
      enabled: true,
      modelId: "mock-model-server-owned",
      capability,
      legacyCompatibilityAdapter: {
        providerId: "mock",
        providerConfig: { maxTokens: 1_234, apiKey: "server-secret-must-not-echo" }
      }
    });

    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled" },
        executionBindingId: bindingId
      }));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body.snapshot?.request).toMatchObject({ executionBindingId: bindingId });
      expect(body.snapshot?.request?.providerConfig).toBeUndefined();
      expect(body.snapshot?.executionSummary).toMatchObject({
        executionProfile: "model_agent",
        engineAdapterId: "legacy-micro-cli-compat-test-v1",
        backendId: "mock",
        modelId: "mock-model-server-owned",
        protocolVersion: "structured-turn-v1",
        cliVersion: null,
        toolIsolation: "permission_only",
        qualificationStatus: "unverified",
        capabilityEvidenceHash: null,
        capabilityProfileHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        toolCatalogHash: hash
      });
      expect(agentRuntime.store.getState(body.runId!).executionSummary).toMatchObject(
        body.snapshot?.executionSummary ?? {}
      );
      expect(agentRuntime.store.getState(body.runId!).request.skillResolution).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("resolves marker-free F-08 requests in English and Russian and builds after an explicit catalog gap", async () => {
    const cases = [
      {
        rootKpi: "Monthly face-loading output",
        industry: "Surface resource extraction",
        businessContext: "Mass removed from the working face by primary loading machines, governed by fleet availability, pass size, and cycles per hour.",
        skillId: "mining.excavation"
      },
      {
        rootKpi: "Месячный объем выемки с забоя",
        industry: "Открытая разработка месторождения",
        businessContext: "Масса, забираемая из рабочего забоя погрузочными машинами, зависит от доступности парка, объема одного прохода и числа циклов в час.",
        skillId: "mining.excavation"
      },
      {
        rootKpi: "Archive preparation hours",
        businessContext: "Add the time archivists spend tagging donated tapes and checking the digitized recordings.",
        skillId: undefined
      }
    ];
    const library = await loadDefaultSkillLibrary();
    for (const request of cases.slice(0, 2)) {
      expect(retrieveSkills(request, library).map(({ skill }) => skill.id)).not.toContain(request.skillId);
    }

    const bindingId = "f08-model-agent";
    const dispose = agentExecutionBindingRegistry.register({
      bindingId, enabled: true, modelId: "f08-test-model",
      capability: {
        schemaVersion: 1, executionProfile: "model_agent", engineId: "in-product-model-agent",
        engineAdapterId: "http-direct-openai-test-v1", backendId: "openai_compatible",
        protocolVersion: "structured-turn-v1", sessionStrategy: "structured_turn",
        toolCatalogHash: currentModelAgentToolCatalogHash(), toolIsolation: "permission_only",
        qualification: {
          status: "unverified", platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
          testedAt: null, evidenceHash: null
        },
        supportsNativeSession: false, supportsResume: false, supportsStructuredEvents: true,
        supportsToolBridge: true, supportsQuestions: true, supportsCancellation: true, supportsUsageMetrics: false, cli: null
      },
      modelEngineAdapter: { providerId: "openai_compatible", providerConfig: { baseUrl: "https://api.openai.com/v1", apiKey: "test-key" } }
    });
    const selections = [];
    try {
      for (const { skillId, ...input } of cases) {
        const builder = new VdtBuilderSession();
        const { project } = builder.createDraft({ rootKpi: input.rootKpi, projectTitle: input.rootKpi });
        const plan = {
          version: 1, goal: input.rootKpi,
          nodes: ["first_factor", "second_factor"].map((nodeId) => ({ nodeId, parentNodeId: project.rootNodeId, kind: "input" }))
        };
        let planSent = false;
        let firstBrief: unknown;
        vi.stubGlobal("fetch", async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          const turnId = body.response_format.json_schema.schema.properties.turnId.const;
          const content: string = body.messages.find((message: { role: string }) => message.role === "user").content;
          const prompt = JSON.parse(content.split("\n\nThe previous response was invalid:", 1)[0]!);
          firstBrief ??= prompt.originalBrief;
          const resolution = skillResolutionResponse(init, skillId);
          if (resolution) return resolution;
          if (!planSent) {
            const id = skillId ?? "generic.logical_kpi_decomposition";
            expect(prompt.hostObservation.activeMethod).toMatchObject({
              id, source: "agent", version: expect.any(Number), contentHash: expect.stringMatching(/^sha256:/u),
              selectedGuidance: library.byId.get(id)!.raw
            });
            expect(prompt.delta.results[0].payload.output).not.toHaveProperty("selectedGuidance");
            planSent = true;
            return openAiStructuredResponse({
              turnId, sessionState: "Record the original request’s factors.", assistantMessage: null,
              action: { type: "action_batch", batch: { calls: [{ toolName: "vdt.set_decomposition_plan", args: { plan } }] } }
            });
          }
          return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal || signal.aborted) reject(signal?.reason ?? new Error("Fixture provider was interrupted."));
            else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        });
        const started = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
          mode: "continue_project",
          input: { ...input, prompt: input.businessContext, project },
          executionBindingId: bindingId,
          options: { researchMode: "off", autoApplyPatches: true }
        }));
        expect(started.status).toBe(200);
        const { runId } = await readJson(started);
        expect(runId).toBeDefined();
        const state = () => agentRuntime.store.getState(runId!);
        try {
          await waitForRunSnapshot(runId!, () => Boolean(state().builder?.getProject().graph.nodes[0]?.decompositionPlan));
          expect(firstBrief).toMatchObject({ rootKpi: input.rootKpi, prompt: input.businessContext, skillResolution: "agent_semantic" });
          expect(firstBrief).not.toHaveProperty("selectedSkill");
          expect(state().events.find((event) => event.type === "skill_search")?.metadata).toMatchObject({
            toolName: "skill.list", candidateIds: expect.arrayContaining(["mining.excavation"]), nextOffset: null
          });
          if (skillId) {
            const [selected] = state().selectedSkills;
            const read = state().events.find((event) => event.type === "skill_read")!;
            const decision = state().events.find((event) => event.type === "skill_selected")!;
            expect(selected).toMatchObject({ id: skillId, version: expect.any(Number), contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
            expect(read.metadata).toMatchObject({
              id: skillId, version: selected!.version, contentHash: selected!.contentHash, readReceiptId: expect.any(String),
              selectionChanged: false, selectedSkillIdsBefore: [], selectedSkillIdsAfter: []
            });
            expect(decision.metadata).toMatchObject({
              toolName: "skill.select", readReceiptIds: [read.metadata?.readReceiptId],
              resolutionMode: "agent_semantic", usedLegacyMarkers: false, usedLanguageAliases: false
            });
            const browse = state().events.find((event) => event.metadata?.toolName === "skill.list" && event.type === "skill_search")!;
            expect([browse.seq, read.seq, decision.seq]).toEqual([browse.seq, read.seq, decision.seq].sort((a, b) => a - b));
            selections.push({ id: selected!.id, version: selected!.version, contentHash: selected!.contentHash });
          } else {
            expect(state().selectedSkills).toMatchObject([{ id: "generic.logical_kpi_decomposition", source: "agent" }]);
            expect(state().request.skillResolution?.outcome).toBe("selected");
            expect(state().events).toContainEqual(expect.objectContaining({
              metadata: expect.objectContaining({ toolName: "skill.report_gap", outcome: "no_applicable_skill", catalogComplete: true })
            }));
          }
        } finally {
          await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${runId}/cancel`, { method: "POST" }), { params: Promise.resolve({ runId: runId! }) });
          await waitForSupervisorReleased(runId!);
        }
      }
      expect(selections).toHaveLength(2);
      expect(selections[0]).toEqual(selections[1]);
    } finally { dispose(); }
  });

  it.each(["grounded", "estimated", "identity wrapper", "checked plan"] as const)("publishes only the verified calculation in direct OpenAI construction (%s)", async (scenario) => {
    const estimatedRefunds = scenario === "estimated";
    const identity = scenario === "identity wrapper";
    const checkedPlan = scenario === "checked plan";
    const rootKpi = "Чистая выручка";
    const knownInputs = "Помоги построить VDT чистой выручки за апрель. Продали 120 товаров, цена по прайсу — 50 долларов за товар. На каждую продажу действовала скидка 10%.";
    const refundNote = estimatedRefunds ? "Редактируемая оценка возвратов за апрель" : "Возвраты составили 500 долларов";
    const prompt = `${knownInputs} ${estimatedRefunds
      ? "Из выручки после скидки вычти возвраты. Используй редактируемую оценку, если сумма неизвестна."
      : `${refundNote}, эта сумма уже после скидки.`} НДС не учитываем.`;
    const builder = new VdtBuilderSession();
    builder.createDraft({ rootKpi, projectTitle: rootKpi, unit: "USD" });
    const project = builder.getProject();
    const parentNodeId = project.rootNodeId;
    const factorParent = identity ? "net_revenue" : parentNodeId;
    const factors = [
      { nodeId: "sales_qty", unit: "units", value: 120, note: "Продали 120 товаров" },
      { nodeId: "price_per_item", unit: scenario === "grounded" ? "USD" : "USD/item", value: 50, note: "цена по прайсу — 50 долларов за товар" },
      { nodeId: "discount_rate", unit: "%", value: 10, note: "На каждую продажу действовала скидка 10%" },
      { nodeId: "returns_amount", unit: "USD", value: 500, note: refundNote }
    ];
    const formula = "sales_qty * price_per_item * (1 - discount_rate / 100) - returns_amount";
    const wrapper = { nodeId: "net_revenue", parentNodeId, kind: "calculated" };
    const inputs = factors.map(({ nodeId }) => ({ nodeId, parentNodeId: factorParent, kind: "input" }));
    const plan = { version: 1, goal: rootKpi, nodes: [...(identity ? [wrapper] : []), ...inputs] };
    const invalidPlan = { toolName: "vdt.set_decomposition_plan", args: {
      plan: { ...plan, nodes: checkedPlan ? [
        { ...wrapper, nodeId: parentNodeId, parentNodeId: null },
        ...inputs.map((input) => ({ ...input, parentNodeId: null })), wrapper,
        ...["gross_revenue", "discounted_revenue"].map((nodeId) => ({ ...wrapper, nodeId }))
      ] : [wrapper] }
    } };
    const sourcedValues = factors.map(({ nodeId, value, note }) => ({ nodeId, value, note,
      provenance: estimatedRefunds && nodeId === "returns_amount" ? "default_assumption" : "user_provided_value" }));
    const calls: Array<{ toolName: string; args: Record<string, unknown> } | "apply_hierarchy_repair" | "apply_plan_repair"> = [
      ...(identity ? [invalidPlan, invalidPlan] : []),
      ...(checkedPlan ? [invalidPlan, "apply_plan_repair" as const] : [{ toolName: "vdt.set_decomposition_plan", args: { plan } }]),
      ...(identity ? [
        { toolName: "vdt.add_driver", args: { nodeId: factorParent, parentNodeId, type: "calculated", name: "Net revenue", unit: "USD" } },
        { toolName: "vdt.set_formula", args: { nodeId: factorParent, formula: "0" } }
      ] : []),
      { toolName: "vdt.add_drivers_batch", args: {
        drivers: factors.map(({ nodeId, unit }) => ({ nodeId, parentNodeId: factorParent, name: nodeId, type: "input",
          unit: checkedPlan && nodeId === "discount_rate" ? "" : unit }))
      } },
      ...(checkedPlan ? [{ toolName: "vdt.set_formula", args: {
        nodeId: parentNodeId, formula: "sales_qty * price_per_item * 0.9 - 500"
      } }] : []),
      ...(checkedPlan ? [
        { toolName: "vdt.fill_input_values_batch", args: { values: sourcedValues.slice(0, 2) } },
        { toolName: "vdt.fill_input_values_batch", args: { values: [{ ...sourcedValues[0]!, nodeId: "discount_rate" }] } },
        { toolName: "vdt.fill_input_values_batch", args: { values: sourcedValues.slice(2) } }
      ] : [{ toolName: "vdt.fill_input_values_batch", args: { values: sourcedValues } }]),
      { toolName: "vdt.set_formula", args: {
        nodeId: factorParent, formula
      } },
      ...(identity ? [
        { toolName: "vdt.set_formula", args: { nodeId: parentNodeId, formula: factorParent } },
        "apply_hierarchy_repair" as const,
        "apply_hierarchy_repair" as const
      ] : []),
      { toolName: "run.request_finish", args: {} }
    ];
    let releaseFinal!: () => void;
    const finalGate = new Promise<void>((resolve) => { releaseFinal = resolve; });
    let callIndex = 0;
    const wrongOpening = "This yields 5,500 USD for the month.";
    const wrongFinal = "Итог расчёта — 5 500 USD.";
    const skillReason = "Метод учитывает выручку после скидок и возвратов.";
    const skillStatus = expect.objectContaining({
      kind: "status", text: `Finance revenue and profit decomposition. ${skillReason}`
    });
    const providerFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const turnId = body.response_format.json_schema.schema.properties.turnId.const;
      const context = JSON.parse(body.messages.find((message: { role: string }) => message.role === "user").content);
      const call = calls[callIndex++];
      if (call) return openAiStructuredResponse({
        turnId, sessionState: "Continue building from the confirmed graph.",
        assistantMessage: callIndex === 1 ? { messageId: "opening", text: wrongOpening } : null,
        action: typeof call === "string" ? { type: call } : { type: "action_batch", batch: { calls: [call] } }
      });
      await finalGate;
      return openAiStructuredResponse({
        turnId, sessionState: "The finish receipt is verified.",
        assistantMessage: { messageId: "preamble", text: wrongOpening },
        action: {
          type: "final", messageId: "final", finishReceiptId: context.finishReceiptId, text: wrongFinal
        }
      });
    });
    vi.stubGlobal("fetch", (url: unknown, init?: RequestInit) =>
      skillResolutionResponse(init, "finance.revenue_profit", skillReason) ?? providerFetch(url, init));
    const bindingId = `direct-openai-verified-calculation-${scenario.replaceAll(" ", "-")}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId, enabled: true, modelId: "gpt-5-nano",
      capability: {
        schemaVersion: 1, executionProfile: "model_agent", engineId: "in-product-model-agent",
        engineAdapterId: "http-direct-openai-test-v1", backendId: "openai_compatible",
        protocolVersion: "structured-turn-v1", sessionStrategy: "structured_turn",
        toolCatalogHash: currentModelAgentToolCatalogHash(), toolIsolation: "permission_only",
        qualification: {
          status: "unverified", platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
          testedAt: null, evidenceHash: null
        },
        supportsNativeSession: false, supportsResume: false, supportsStructuredEvents: true,
        supportsToolBridge: true, supportsQuestions: true, supportsCancellation: true, supportsUsageMetrics: false,
        cli: null
      },
      modelEngineAdapter: {
        providerId: "openai_compatible",
        providerConfig: { baseUrl: "https://api.openai.com/v1", apiKey: "test-key", reasoningEffort: "low" }
      }
    });
    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "continue_project",
        input: { rootKpi, prompt, project, unit: "USD", timePeriod: "Month" },
        executionBindingId: bindingId,
        options: { autoApplyPatches: true, continueWithAssumptions: estimatedRefunds, researchMode: "off" }
      }));
      expect(response.status).toBe(200);
      const runId = (await readJson(response)).runId!;
      await waitForProviderCalls(providerFetch, calls.length + 1);
      const beforeFinal = await waitForRunSnapshot(runId, (snapshot) => snapshot.status === "running");
      expect(beforeFinal).toMatchObject({
        events: expect.arrayContaining([
          expect.objectContaining({ type: "tool_call_completed", message: "run.request_finish: FINISH_VERIFIED." })
        ]),
        chatMessages: [expect.objectContaining({ role: "user", text: prompt }), skillStatus]
      });
      expect(JSON.stringify(beforeFinal)).not.toContain(wrongOpening);
      const requests = providerFetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(requests[0].messages[0].content).toContain("Set assistantMessage to null");
      expect(requests[0].messages[0].content).not.toContain("The first turn must include an assistantMessage");
      if (scenario === "grounded") {
        const formulaTurn = JSON.parse(requests[3].messages.find((message: { role: string }) => message.role === "user").content);
        expect(formulaTurn.delta.results).toEqual(expect.arrayContaining([
          expect.objectContaining({
            toolName: "vdt.fill_input_values_batch",
            payload: expect.objectContaining({ output: expect.objectContaining({
              sourceUnitCorrections: [{ nodeId: "price_per_item", previousUnit: "USD", unit: "USD/item" }]
            }) })
          })
        ]));
      }
      if (checkedPlan) {
        const observations = requests.map((item) =>
          JSON.parse(item.messages.find((message: { role: string }) => message.role === "user").content));
        expect(observations[0].delta).not.toHaveProperty("context");
        expect(observations[0].delta.results[0]).toMatchObject({ toolName: "skill.select", resultCode: "OK" });
        expect(observations[0].originalBrief).toMatchObject({ prompt, rootKpi, unit: "USD" });
        expect(observations[0].confirmedKnowledge.literalUserQuantities.map(({ value }: { value: number }) => value))
          .toEqual([120, 50, 10, 500]);
        expect(requests[0].messages[0].content).toContain("Start with the source quantities at confirmedKnowledge.literalUserQuantities");
        expect(observations[1].planReview).toMatchObject({ checkedPlan: plan,
          issues: expect.arrayContaining([`PLAN_DUPLICATE_NODE: ${parentNodeId}`]) });
        expect(observations[1].hostObservation).toMatchObject({ revision: 0, hasDecompositionPlan: false });
        expect(JSON.stringify(requests[0].response_format.json_schema.schema)).not.toContain("apply_plan_repair");
        expect(JSON.stringify(requests[1].response_format.json_schema.schema)).toContain("apply_plan_repair");
        expect(observations[1].availableTools.map(({ name }: { name: string }) => name)).toEqual(["vdt.set_decomposition_plan"]);
        expect(observations[2].delta.results[0]).toMatchObject({ toolName: "vdt.set_decomposition_plan", resultCode: "OK" });
        expect(observations[4].delta.results[0]).toMatchObject({ resultCode: "SOURCE_PROVENANCE_INCOMPLETE", payload: {
          error: { details: { nodeId: parentNodeId, unboundSourceFacts: [
            { value: 10, quote: factors[2]!.note, unit: "%" }, { value: 500, quote: refundNote }
          ] } }
        } });
        expect(observations[4].hostObservation).toMatchObject({ revision: 2 });
        expect(observations[5].confirmedKnowledge.literalUserQuantities.map(({ value }: { value: number }) => value))
          .toEqual([10, 500]);
        const fill = requests[5].response_format.json_schema.schema.$defs.toolCall.anyOf.find(({ properties }: {
          properties: { toolName: { const?: string } }
        }) => properties.toolName.const === "vdt.fill_input_values_batch");
        expect(fill.properties.args.properties.values.items.anyOf.map(({ properties }: {
          properties: { value: { const: number } }
        }) => properties.value.const)).toEqual([10, 500]);
        expect(observations[6].delta.results[0]).toMatchObject({ resultCode: "DUPLICATE_SOURCE_FACT", payload: {
          error: { details: { nodeId: "discount_rate", usedBy: "sales_qty" } }
        } });
        expect(observations[6].hostObservation).toMatchObject({ revision: 3 });
      }
      if (identity) {
        const observations = requests.map((item) =>
          JSON.parse(item.messages.find((message: { role: string }) => message.role === "user").content));
        expect(observations[1].planReview).toMatchObject({ issues: [`CALCULATION_NEEDS_FACTORS: ${factorParent}`] });
        expect(observations[2].delta.results[0]).toMatchObject({
          resultCode: "INVALID_DECOMPOSITION_PLAN",
          payload: { error: { details: { calculatedNodesWithoutFactors: [factorParent] } } }
        });
        expect(requests[4].response_format.json_schema.schema.$defs.toolCall.anyOf).toContainEqual(expect.objectContaining({
          properties: expect.objectContaining({ toolName: { type: "string", const: "vdt.set_formula" },
            args: expect.objectContaining({ properties: expect.objectContaining({ nodeId: expect.objectContaining({ enum: [parentNodeId] }) }) })
          })
        }));
        expect(observations[5].delta.results[0]).toMatchObject({ resultCode: "FORMULA_TARGET_NOT_READY", payload: {
          error: { details: { nodeId: factorParent, readyTargets: [parentNodeId] } }
        } });
        expect(observations[5].hostObservation.nodes.find(([id]: string[]) => id === factorParent)?.[4]).toBeNull();
        const repairTurns = observations.flatMap(({ hostObservation }, index) =>
          hostObservation?.hierarchyRepair ? [{ hostObservation, request: requests[index] }] : []);
        expect(repairTurns).toHaveLength(2);
        expect(repairTurns[0]!.hostObservation).toMatchObject({
          projectReadyForFinish: false, duplicateRootOutput: { nodeId: factorParent, formula }
        });
        for (const { request } of repairTurns) {
          expect(JSON.stringify(request.response_format.json_schema.schema)).not.toContain("run.request_finish");
        }
        expect(repairTurns[0]!.hostObservation.hierarchyRepair.map(({ toolName }: { toolName: string }) => toolName))
          .toEqual(["vdt.set_formula", ...Array.from({ length: factors.length }, () => "vdt.reparent_branch")]);
        expect(repairTurns[1]!.hostObservation.hierarchyRepair.map(({ toolName }: { toolName: string }) => toolName))
          .toEqual(["vdt.delete_node", "vdt.set_decomposition_plan"]);
      }
      expect(requests.at(-1).response_format.json_schema.schema.properties).toMatchObject({
        assistantMessage: { type: "null" },
        action: { anyOf: [{ properties: { text: { type: "null" } } }] }
      });

      releaseFinal();
      const completed = await waitForRunSnapshot(runId, (snapshot) => snapshot.status === "succeeded");
      const finalText = expect.stringMatching(/Итог расчёта «Чистая выручка» — 4\s900 USD\./u);
      expect(completed).toMatchObject({
        finalReport: finalText,
        chatMessages: [
          expect.objectContaining({ role: "user", text: prompt }),
          skillStatus,
          expect.objectContaining({ kind: "final_report", text: finalText })
        ]
      });
      expect(completed.finalReport).toContain(formula);
      expect(completed.finalReport).toContain("price_per_item — 50 USD/item");
      expect(completed.finalReport).toContain("returns_amount — 500 USD");
      expect(completed.draftProject?.graph.nodes).toHaveLength(5);
      expect(completed.draftProject?.graph.nodes).toEqual(expect.arrayContaining(factors.map(({ nodeId, value, note, unit }) =>
        expect.objectContaining({
          id: nodeId, baselineValue: value, unit: nodeId === "price_per_item" ? "USD/item" : unit,
          valueSource: expect.objectContaining({ note: expect.stringContaining(note) })
        }))));
      if (estimatedRefunds) {
        expect(completed.finalReport).toContain("В расчёте использованы редактируемые оценки.");
        expect(completed.finalReport).toContain("returns_amount — 500 USD (редактируемая оценка)");
      } else {
        expect(completed.finalReport).not.toContain("редактируемые оценки");
      }
      await waitForSupervisorReleased(runId);
      const abort = new AbortController();
      const replay = await getEvents(new Request(`http://localhost:3000/api/agent/runs/${runId}/events`, {
        signal: abort.signal
      }), { params: Promise.resolve({ runId }) });
      abort.abort();
      const events = (await replay.text()).split("\n").filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)));
      expect(events.filter((event) => event.type === "assistant_message")).toHaveLength(0);
      expect(events.filter((event) => event.type === "final")).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ text: finalText }) })
      ]);
      expect(JSON.stringify({ completed, events })).not.toContain(wrongOpening);
      expect(JSON.stringify({ completed, events })).not.toContain(wrongFinal);
    } finally {
      releaseFinal();
      dispose();
    }
  });

  it.each(["openai_compatible", "ollama"] as const)("runs a binding-only %s Model Agent through one Supervisor session and resumes it with deltas", async (providerId) => {
    const toolCatalogHash = currentModelAgentToolCatalogHash();
    const capability: Extract<AgentCapabilityProfile, { executionProfile: "model_agent" }> = {
      schemaVersion: 1,
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "http-structured-turn-test-v1",
      backendId: providerId,
      protocolVersion: "structured-turn-v1",
      sessionStrategy: "structured_turn",
      toolCatalogHash,
      toolIsolation: "permission_only",
      qualification: {
        status: "unverified",
        platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
        testedAt: null,
        evidenceHash: null
      },
      supportsNativeSession: false,
      supportsResume: false,
      supportsStructuredEvents: true,
      supportsToolBridge: true,
      supportsQuestions: true,
      supportsCancellation: true,
      supportsUsageMetrics: false,
      cli: null
    };
    const firstTurn = {
      turnId: "turn-1",
      sessionState: "Goal: build Ore hauled VDT. Pending: confirm reporting period before graph work.",
      assistantMessage: {
        messageId: "message-1",
        text: "I will build the VDT in this bound session."
      },
      action: {
        type: "question",
        messageId: "question-message-1",
        questionSetId: "question-set-1",
        questions: [{
          id: "period",
          question: "Which reporting period should I use?",
          reason: "The root formula needs one time basis.",
          required: true,
          expectedAnswerType: "text"
        }]
      }
    };
    const secondTurn = {
      turnId: "turn-2",
      sessionState: "Goal: build Ore hauled VDT. Reporting period confirmed. Pending: confirm root unit.",
      assistantMessage: {
        messageId: "message-2",
        text: "I kept the same session and received the reporting period."
      },
      action: {
        type: "question",
        messageId: "question-message-2",
        questionSetId: "question-set-2",
        questions: [{
          id: "unit",
          question: "Which root unit should I use?",
          reason: "The calculation must have a consistent unit.",
          required: true,
          expectedAnswerType: "text"
        }]
      }
    };
    const turnResponse = (output: unknown) => providerId === "ollama"
      ? Response.json({ done: true, message: { content: JSON.stringify(output) } })
      : openAiStructuredResponse(output);
    const fixtureTurns = [firstTurn, secondTurn, firstTurn];
    let fixtureTurn = 0, lastFixtureTurn = firstTurn;
    const providerFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? "{}"));
      // Native Ollama reviews proposed construction questions before publication.
      // A review is not another user turn or permission to skip a real question.
      if (providerId === "ollama" && JSON.stringify(request.format).includes('"questionDisposition"')) {
        return turnResponse({ ...lastFixtureTurn, questionDisposition: "ask_user" });
      }
      lastFixtureTurn = fixtureTurns[fixtureTurn++] ?? firstTurn;
      return turnResponse(lastFixtureTurn);
    });
    vi.stubGlobal("fetch", providerFetch);

    const instructions = { userInstructions: "Answer in Russian.\n\nExplain assumptions." };
    const retiredProjectRule = "Retired project rule must not be applied.";
    const rulesDatabase = openVdtStorageDatabase(process.cwd());
    rulesDatabase.createProject({ id: `personalised_route_${providerId}`, name: "Instruction workspace", metadata: { personalisation: { enabled: true, text: retiredProjectRule } } });
    rulesDatabase.close();
    const bindingId = `structured_model_route_${providerId}_${Date.now()}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId,
      enabled: true,
      modelId: "server-owned-model",
      capability,
      modelEngineAdapter: {
        providerId,
        ...(providerId === "openai_compatible" ? { providerConfig: {
          baseUrl: "https://models.example.test/v1",
          apiKey: "server-secret-must-not-echo",
          model: "server-owned-model"
        } } : {}),
        maxTokens: 4_000
      }
    });

    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled", prompt: "Build an Ore hauled VDT.", personalisation: { ...instructions, projectRules: retiredProjectRule } },
        workspace: { projectId: `personalised_route_${providerId}` },
        executionBindingId: bindingId
      }));
      const body = await readJson(response);
      expect(response.status).toBe(200);
      expect(body.snapshot?.request?.providerConfig).toBeUndefined();

      const waiting = await waitForRunSnapshot(body.runId!, (snapshot) =>
        snapshot.status === "needs_user_input" && snapshot.pendingQuestions?.[0]?.id === "period"
      );
      expect(waiting.executionSummary).toMatchObject({
        executionProfile: "model_agent",
        engineAdapterId: "http-structured-turn-test-v1",
        backendId: providerId,
        modelId: "server-owned-model",
        sessionEpoch: 1
      });
      expect(providerFetch).toHaveBeenCalledTimes(providerId === "ollama" ? 2 : 1);

      const instructionDuringQuestion = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        { type: "user_instruction", text: "Skip the active question." }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(instructionDuringQuestion.status).toBe(409);
      expect(await readJson(instructionDuringQuestion)).toMatchObject({
        error: { code: "MODEL_AGENT_INTERACTION_RESPONSE_REQUIRED" }
      });

      const firstProviderBody = JSON.parse(String((providerFetch.mock.calls[0]?.[1] as RequestInit).body)) as {
        messages: Array<{ role: string; content: string }>;
        format?: unknown;
      };
      const firstPrompt = JSON.parse(firstProviderBody.messages.find((message) => message.role === "user")!.content) as {
        delta: { type: string; context?: { tools?: unknown[]; brief?: { personalisation?: unknown } } };
      };
      expect(JSON.stringify(firstPrompt)).not.toContain(retiredProjectRule);
      if (providerId === "ollama") {
        expect(firstPrompt).toMatchObject({
          originalBrief: { personalisation: instructions },
          toolSchemasAvailable: ["skill.list"]
        });
        expect(firstPrompt).not.toHaveProperty("delta");
        expect(JSON.stringify(firstProviderBody.format)).toContain('"toolName":{"type":"string","const":"skill.list"}');
        expect(JSON.stringify(firstProviderBody.format)).not.toContain('"toolName":{"type":"string","const":"skill.search"}');
        expect(JSON.stringify(firstProviderBody.format)).not.toContain('"toolName":{"type":"string","const":"vdt.add_driver"}');
      } else {
        expect(firstPrompt.delta.type).toBe("initial_context");
        expect(firstPrompt.delta.context?.brief?.personalisation).toEqual(instructions);
        expect(firstPrompt.delta.context?.tools?.length).toBeGreaterThan(10);
      }

      const answerResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        { type: "user_answer", answers: { period: "year" } }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(answerResponse.status).toBe(200);

      await waitForRunSnapshot(body.runId!, (snapshot) =>
        snapshot.status === "needs_user_input" && snapshot.pendingQuestions?.[0]?.id === "unit"
      );
      expect(providerFetch).toHaveBeenCalledTimes(providerId === "ollama" ? 4 : 2);
      const secondProviderBody = JSON.parse(String((providerFetch.mock.calls[providerId === "ollama" ? 2 : 1]?.[1] as RequestInit).body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const secondPrompt = JSON.parse(secondProviderBody.messages.filter((message) => message.role === "user").at(-1)!.content) as {
        delta: { type: string; context?: unknown };
        sessionContinuation: {
          schemaVersion: number;
          contextHash: string;
          confirmedTurnCount: number;
          semanticState: string;
          lastConfirmed: {
            exchangeId: string;
            stableCallKey: string;
            cursor: string;
            inputHash: string;
            outputHash: string;
          };
        };
      };
      if (providerId === "ollama") {
        expect(secondPrompt).toMatchObject({
          originalBrief: { personalisation: instructions },
          confirmedKnowledge: { recentUserAnswers: [expect.objectContaining({ answers: { period: "year" } })] },
          toolSchemasAvailable: ["skill.list"]
        });
        expect(secondPrompt).not.toHaveProperty("delta");
      } else {
        expect(secondPrompt.delta).toMatchObject({ type: "human_input" });
        expect(secondPrompt.delta).not.toHaveProperty("context");
        expect(secondPrompt.sessionContinuation).toMatchObject({
          schemaVersion: 1,
          confirmedTurnCount: 1,
          semanticState: firstTurn.sessionState,
          lastConfirmed: {
            exchangeId: "exchange-1-1",
            stableCallKey: "turn-1-1"
          }
        });
        expect(secondPrompt.sessionContinuation.contextHash).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(secondPrompt.sessionContinuation.lastConfirmed.inputHash).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(secondPrompt.sessionContinuation.lastConfirmed.outputHash).toMatch(/^sha256:[a-f0-9]{64}$/);
      }
      const secondPromptText = JSON.stringify(secondPrompt);
      expect(secondPromptText).toContain("Answer in Russian.");
      expect(secondPromptText).toContain("Explain assumptions.");
      expect(secondPromptText).not.toContain(retiredProjectRule);
      expect(secondPromptText).not.toContain('"initialContext"');
      expect(secondPromptText).not.toContain('"project"');
      expect(new TextEncoder().encode(secondPromptText).byteLength).toBeLessThan(8_192);

      const eventsResponse = await getEvents(new Request(
        `http://localhost:3000/api/agent/runs/${body.runId}/events`
      ), { params: Promise.resolve({ runId: body.runId! }) });
      const reader = eventsResponse.body!.getReader();
      const firstChunk = await reader.read();
      reader.releaseLock();
      await eventsResponse.body?.cancel();
      const firstSseChunk = new TextDecoder().decode(firstChunk.value);
      expect(firstSseChunk).toContain("event: agent_event");
      expect(firstSseChunk).toContain('"schemaVersion":2');
      expect(firstSseChunk).toContain('"source":"runtime"');

      const secondRunResponse = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled second run" },
        executionBindingId: bindingId
      }));
      const secondRunBody = await readJson(secondRunResponse);
      expect(secondRunResponse.status).toBe(200);
      await waitForRunSnapshot(secondRunBody.runId!, (snapshot) => snapshot.status === "needs_user_input");
      const firstSessionBinding = agentRuntime.store.getState(body.runId!).supervisorPersistenceV2?.binding.bindingId;
      const secondSessionBinding = agentRuntime.store.getState(secondRunBody.runId!).supervisorPersistenceV2?.binding.bindingId;
      expect(firstSessionBinding).toMatch(/^session-binding:[a-f0-9]{40}$/);
      expect(secondSessionBinding).toMatch(/^session-binding:[a-f0-9]{40}$/);
      expect(secondSessionBinding).not.toBe(firstSessionBinding);
      expect(agentRuntime.store.getState(body.runId!).request.executionBindingId).toBe(bindingId);
      expect(agentRuntime.store.getState(secondRunBody.runId!).request.executionBindingId).toBe(bindingId);
      expect(providerFetch).toHaveBeenCalledTimes(providerId === "ollama" ? 6 : 3);

      const secondCancelled = await cancelRun(new Request(
        `http://localhost:3000/api/agent/runs/${secondRunBody.runId}/cancel`,
        { method: "POST" }
      ), { params: Promise.resolve({ runId: secondRunBody.runId! }) });
      expect((await readJson(secondCancelled)).status).toBe("cancelled");
      await waitForSupervisorReleased(secondRunBody.runId!);

      const cancelled = await cancelRun(new Request(
        `http://localhost:3000/api/agent/runs/${body.runId}/cancel`,
        { method: "POST" }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(await readJson(cancelled)).toMatchObject({
        ok: true,
        status: "cancelled",
        snapshot: { status: "cancelled" }
      });
      await waitForSupervisorReleased(body.runId!);
      expect(isStructuredModelAgentRunActive(body.runId!)).toBe(false);
      expect(providerFetch).toHaveBeenCalledTimes(providerId === "ollama" ? 6 : 3);
    } finally {
      dispose();
    }
  });

  it.each(["repeated_failure", "correct_single_driver", "turn_budget"] as const)("bounds an Ollama session and preserves its draft: %s", async (scenario) => {
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Ore hauled", rootKpi: "Ore hauled", unit: "t" });
    const rootNodeId = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: rootNodeId, nodeId: "retained_input", name: "Retained input", type: "input", baselineValue: 42, unit: "t" });
    builder.updateNode({nodeId:rootNodeId,patch:{decompositionPlan:{version:1,goal:"Add a payload while preserving existing context",nodes:[{nodeId:"retained_input",parentNodeId:rootNodeId,kind:"context",rationale:"Existing retained observation"},{nodeId:"payload",parentNodeId:rootNodeId,kind:"input"}]}}});
    const initialProject = builder.getProject();
    const toolCatalogHash = currentModelAgentToolCatalogHash();
    const capability: Extract<AgentCapabilityProfile, { executionProfile: "model_agent" }> = {
      schemaVersion: 1, executionProfile: "model_agent", engineId: "in-product-model-agent",
      engineAdapterId: "http-structured-loop-test-v1", backendId: "ollama",
      protocolVersion: "structured-turn-v1", sessionStrategy: "structured_turn", toolCatalogHash,
      toolIsolation: "permission_only",
      qualification: { status: "unverified", platform: { os: "test", arch: "test", runtimeVersion: "node-test" }, testedAt: null, evidenceHash: null },
      supportsNativeSession: false, supportsResume: false, supportsStructuredEvents: true,
      supportsToolBridge: true, supportsQuestions: true, supportsCancellation: true,
      supportsUsageMetrics: false, cli: null
    };
    let turnNumber = 0;
    const providerFetch = vi.fn(async (_url: unknown, init: RequestInit) => {
      const index = turnNumber++;
      const driver = { parentNodeId: rootNodeId, nodeId: "payload", name: "Payload", type: "input", unit: "t", baselineValue: 50 };
      const shouldRepair = scenario === "correct_single_driver" && index === 1;
      if (shouldRepair) {
        const requestBody = JSON.parse(String(init.body));
        const delta = JSON.parse(requestBody.messages.filter((message: { role: string }) => message.role === "user").at(-1).content).delta;
        expect(delta.results[0].toolName).toBe("tools.describe");
        expect(delta.results[0].status).toBe("succeeded");
        expect(delta.results[0].payload.output.tools[1].inputJsonSchema.properties.drivers.minItems).toBe(2);
        expect(delta.results.at(-1).payload.feedback.suggestedNextTools).toEqual(["vdt.add_driver"]);
        expect(delta.results.at(-1).payload.error.message).toContain("expected>=2");
      }
      const questionReview = scenario === "correct_single_driver" && index === 3;
      if (questionReview) {
        const requestBody = JSON.parse(String(init.body));
        const prompt = JSON.parse(requestBody.messages.filter((message: { role: string }) => message.role === "user").at(-1).content);
        expect(prompt.hostQuestionReview.proposedQuestions).toEqual([
          { question: "Which operating period should this output model cover?", reason: "The measurement period is missing." }
        ]);
      }
      const action = scenario === "correct_single_driver" && index >= 2
        ? { type: "question", messageId: "question-loop", questionSetId: "questions-loop", questions: [{
            id: "next", question: "Which operating period should this output model cover?",
            reason: "The measurement period is missing.", required: true, expectedAnswerType: "text"
          }] }
        : { type: "action_batch", batch: { calls: [
          ...(index === 0 ? [{ externalCallId: "describe-loop-tools", toolName: "tools.describe", args: { toolNames: ["vdt.add_driver", "vdt.add_drivers_batch"] } }] : []),
          {
            externalCallId: `loop-call-${index}`,
            toolName: shouldRepair ? "vdt.add_driver" : "vdt.add_drivers_batch",
            args: shouldRepair ? driver : { drivers: [{ ...driver, name: `Payload attempt ${index}` }] }
          }] } };
      return Response.json({ done: true, message: { content: JSON.stringify({
        turnId: `loop-turn-${questionReview ? 2 : index}`, sessionState: "Goal: add the payload driver and establish its period.",
        assistantMessage: null, action, ...(questionReview ? { questionDisposition: "ask_user" } : {})
      }) } });
    });
    vi.stubGlobal("fetch", providerFetch);
    const bindingId = `structured_loop_${scenario}_${Date.now()}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId, enabled: true, modelId: "server-owned-model", capability,
      modelEngineAdapter: { providerId: "ollama" }
    });
    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "continue_project",
        input: { rootKpi: "Ore hauled", unit: "t", prompt: "Add a Payload input driver of 50 t.", project: initialProject },
        options: { autoApplyPatches: true, ...(scenario === "turn_budget" ? { maxSteps: 2 } : {}) },
        executionBindingId: bindingId
      }));
      const body = await readJson(response);
      expect(response.status).toBe(200);
      if (scenario === "correct_single_driver") {
        const runId = body.runId!;
        await waitForRunSnapshot(runId, snapshot => snapshot.status === "waiting_approval");
        const pending = agentRuntime.store.getState(runId);
        const proposal = pending.pendingMutationProposal!;
        expect(proposal.policy.requireApprovalForGraphStructure).toBe(true);
        expect(pending.builder?.getProject().graph).toEqual(initialProject.graph);
        expect(proposal.previewProject.graph.nodes.find(node => node.id === "payload")?.baselineValue).toBe(50);
        const approved = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
          type: "approval", approved: true, proposalId: proposal.id, selectedChangeIds: proposal.selectedChangeIds
        }), { params: Promise.resolve({ runId }) });
        expect(approved.status).toBe(200);
      }
      const snapshot = await waitForRunSnapshot(body.runId!, (snapshot) => scenario === "correct_single_driver"
        ? snapshot.status === "needs_user_input" && snapshot.pendingQuestions?.[0]?.id === "next"
        : snapshot.status === "failed");
      const state = agentRuntime.store.getState(body.runId!);
      expect(snapshot.draftProject?.graph.nodes.find((node) => node.id === "retained_input")?.baselineValue).toBe(42);
      expect(providerFetch).toHaveBeenCalledTimes(scenario === "turn_budget" ? 2 : scenario === "correct_single_driver" ? 4 : 3);
      expect(state.supervisorPersistenceV2?.finishReceipt).toBeNull();
      if (scenario === "correct_single_driver") {
        expect(snapshot.draftProject?.graph.nodes.find((node) => node.id === "payload")?.baselineValue).toBe(50);
        await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${body.runId}/cancel`, { method: "POST" }), {
          params: Promise.resolve({ runId: body.runId! })
        });
      } else {
        expect(state.error?.code).toBe(scenario === "turn_budget" ? "MAX_MODEL_TURNS_EXCEEDED" : "MODEL_TOOL_RETRY_LIMIT_EXCEEDED");
        expect(snapshot.draftProject?.graph.nodes).toHaveLength(initialProject.graph.nodes.length);
      }
      await waitForSupervisorReleased(body.runId!);
    } finally {
      dispose();
    }
  });

  it("reconciles a stale mutation and binds each queued instruction to its selected KPI", async () => {
    const toolCatalogHash = currentModelAgentToolCatalogHash();
    const capability: Extract<AgentCapabilityProfile, { executionProfile: "model_agent" }> = {
      schemaVersion: 1,
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "http-stale-reconciliation-test-v1",
      backendId: "openai_compatible",
      protocolVersion: "structured-turn-v1",
      sessionStrategy: "structured_turn",
      toolCatalogHash,
      toolIsolation: "permission_only",
      qualification: {
        status: "unverified",
        platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
        testedAt: null,
        evidenceHash: null
      },
      supportsNativeSession: false,
      supportsResume: false,
      supportsStructuredEvents: true,
      supportsToolBridge: true,
      supportsQuestions: true,
      supportsCancellation: true,
      supportsUsageMetrics: false,
      cli: null
    };
    const initialBuilder = new VdtBuilderSession({ now: () => "2026-08-26T10:00:00.000Z" });
    initialBuilder.createDraft({ projectTitle: "Ore hauled", rootKpi: "Ore hauled" });
    initialBuilder.addDriver({ parentNodeId: initialBuilder.getProject().rootNodeId, nodeId: "payload", name: "Payload", type: "input", unit: "t", baselineValue: 0, relation: "positive_driver" });
    const initialProject = initialBuilder.getProject();
    const rootNodeId = initialProject.rootNodeId;
    let resolveInference!: (response: Response) => void;
    const inference = new Promise<Response>((resolve) => {
      resolveInference = resolve;
    });
    const correctedQuestion = {
      turnId: "turn-after-reconciliation",
      sessionState: "Goal: continue the current VDT. Manual root rename confirmed; stale driver discarded.",
      assistantMessage: {
        messageId: "message-after-reconciliation",
        text: "I reconciled the manual project change and discarded the stale mutation."
      },
      action: {
        type: "question",
        messageId: "question-after-reconciliation",
        questionSetId: "question-set-after-reconciliation",
        questions: [{
          id: "continue-after-manual-change",
          question: "Should I continue from the manually updated project head?",
          reason: "The previous mutation was fenced as stale.",
          required: true,
          expectedAnswerType: "text"
        }]
      }
    };
    const providerFetch = vi.fn()
      .mockImplementationOnce(() => inference)
      .mockResolvedValueOnce(openAiStructuredResponse(correctedQuestion));
    vi.stubGlobal("fetch", providerFetch);

    const bindingId = `structured_stale_route_${Date.now()}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId,
      enabled: true,
      modelId: "server-owned-model",
      capability,
      modelEngineAdapter: {
        providerId: "openai_compatible",
        providerConfig: {
          baseUrl: "https://models.example.test/v1",
          apiKey: "server-secret-must-not-echo",
          model: "server-owned-model"
        }
      }
    });

    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled", prompt: "Explain the selected KPI.", project: initialProject, selectedNodeId: rootNodeId },
        executionBindingId: bindingId
      }));
      const body = await readJson(response);
      expect(response.status).toBe(200);
      await waitForProviderCalls(providerFetch, 1);
      expect(providerFetch).toHaveBeenCalledTimes(1);

      const firstProviderBody = JSON.parse(String((providerFetch.mock.calls[0]?.[1] as RequestInit).body)) as { messages: Array<{ role: string; content: string }> };
      const firstPrompt = JSON.parse(firstProviderBody.messages.find((message) => message.role === "user")!.content);
      expect(firstPrompt.delta.context.selectedNode).toMatchObject({ id: rootNodeId, name: "Ore hauled", childIds: ["payload"] });

      const manualResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        {
          type: "manual_project_change",
          projectRevision: initialBuilder.getRevision() + 1,
          change: {
            kind: "node_updated",
            nodeId: rootNodeId,
            patch: { name: "Manually updated Ore hauled" },
            summary: "User renamed the root while inference was active."
          }
        }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(manualResponse.status).toBe(200);

      const missingSelectionResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        { type: "user_instruction", text: "Explain this KPI.", selectedNodeId: "deleted-kpi" }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(missingSelectionResponse.status).toBe(409);
      expect(await readJson(missingSelectionResponse)).toMatchObject({ error: { code: "MODEL_AGENT_SELECTED_NODE_MISSING" } });

      const selectedPayloadResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        { type: "user_instruction", text: "Explain this KPI.", selectedNodeId: "payload" }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(selectedPayloadResponse.status).toBe(200);

      const queuedInstructionResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        {
          type: "user_instruction",
          text: "Keep the manually revised root name in the next checkpoint.",
          selectedNodeId: rootNodeId,
          personalisation: { userInstructions: "Reply in Russian." }
        }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(queuedInstructionResponse.status).toBe(200);

      const wholeTreeResponse = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        { type: "user_instruction", text: "Review the whole model.", selectedNodeId: null }
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(wholeTreeResponse.status).toBe(200);

      resolveInference(openAiStructuredResponse({
        turnId: "stale-turn",
        sessionState: "Goal: continue the current VDT. Proposed stale driver from the prior head.",
        assistantMessage: {
          messageId: "stale-message",
          text: "I prepared the next driver from the earlier project head."
        },
        action: {
          type: "action_batch",
          batch: {
            calls: [{
              externalCallId: "stale-add-driver",
              toolName: "vdt.add_driver",
              args: {
                parentNodeId: rootNodeId,
                nodeId: "must_not_be_added",
                name: "Stale driver",
                type: "input",
                relation: "positive",
                baselineValue: 1
              }
            }]
          }
        }
      }));

      await waitForRunSnapshot(body.runId!, (snapshot) =>
        snapshot.status === "needs_user_input"
        && snapshot.pendingQuestions?.[0]?.id === "continue-after-manual-change"
      );
      expect(providerFetch).toHaveBeenCalledTimes(2);
      const secondProviderBody = JSON.parse(String((providerFetch.mock.calls[1]?.[1] as RequestInit).body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const secondPrompt = JSON.parse(secondProviderBody.messages.filter((message) => message.role === "user").at(-1)!.content) as {
        delta: {
          type: string;
          checkpointDelta?: {
            type?: string;
            reconciliation?: { expectedRevision?: number; currentRevision?: number; manualChanges?: unknown[] };
            results?: Array<{ resultCode?: string }>;
          };
          inputs?: Array<{ type?: string; text?: string }>;
        };
      };
      expect(secondPrompt.delta).toMatchObject({
        type: "checkpoint_inputs",
        checkpointDelta: {
          type: "manual_reconciliation",
          reconciliation: {
            manualChanges: [expect.objectContaining({ kind: "node_updated", nodeId: rootNodeId })]
          },
          results: [expect.objectContaining({ resultCode: "STALE_REVISION" })]
        },
        inputs: [
          { type: "user_instruction", text: expect.stringContaining("Current user request:\nExplain this KPI.") },
          { type: "user_instruction", text: expect.stringContaining("Current user request:\nKeep the manually revised root name in the next checkpoint.") },
          { type: "user_instruction", text: expect.stringContaining("Current user request:\nReview the whole model.") }
        ]
      });
      const queuedInputs = secondPrompt.delta.inputs!;
      expect(queuedInputs[0]!.text).toContain('"id":"payload"');
      expect(queuedInputs[0]!.text).toContain('"name":"Payload"');
      expect(queuedInputs[0]!.text).toContain('"unit":"t"');
      expect(queuedInputs[0]!.text).toContain('"baselineValue":0');
      expect(queuedInputs[1]!.text).toContain(`"id":"${rootNodeId}"`);
      expect(queuedInputs[1]!.text).toContain('"name":"Manually updated Ore hauled"');
      expect(queuedInputs[1]!.text).toContain("Reply in Russian.");
      expect(queuedInputs[2]!.text).toContain('"selectedNode":null');
      expect(queuedInputs[2]!.text).toContain("The prior KPI selection is cleared.");
      expect(queuedInputs[2]!.text).not.toContain(`"id":"${rootNodeId}"`);
      expect(agentRuntime.store.getState(body.runId!).request.input.selectedNodeId).toBeUndefined();
      expect(agentRuntime.store.getState(body.runId!).chatMessages.filter((message) => message.role === "user").map((message) => message.text)).toEqual([
        "Explain the selected KPI.", "Explain this KPI.", "Keep the manually revised root name in the next checkpoint.", "Review the whole model."
      ]);

      const project = agentRuntime.store.getState(body.runId!).builder!.getProject();
      expect(project.graph.nodes.map((node) => node.id)).not.toContain("must_not_be_added");
      expect(project.graph.nodes.find((node) => node.id === rootNodeId)?.name)
        .toBe("Manually updated Ore hauled");
      expect(agentRuntime.store.getState(body.runId!).supervisorPersistenceV2?.eventOutbox).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "checkpoint",
            payload: expect.objectContaining({ reason: "manual_reconciliation" })
          })
        ])
      );
    } finally {
      dispose();
    }
  });

  it("applies an approved mutation through one durable control receipt and replays the acknowledgement", async () => {
    const toolCatalogHash = currentModelAgentToolCatalogHash();
    const capability: Extract<AgentCapabilityProfile, { executionProfile: "model_agent" }> = {
      schemaVersion: 1,
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "http-approved-proposal-test-v1",
      backendId: "openai_compatible",
      protocolVersion: "structured-turn-v1",
      sessionStrategy: "structured_turn",
      toolCatalogHash,
      toolIsolation: "permission_only",
      qualification: {
        status: "unverified",
        platform: { os: "test", arch: "test", runtimeVersion: "node-test" },
        testedAt: null,
        evidenceHash: null
      },
      supportsNativeSession: false,
      supportsResume: false,
      supportsStructuredEvents: true,
      supportsToolBridge: true,
      supportsQuestions: true,
      supportsCancellation: true,
      supportsUsageMetrics: false,
      cli: null
    };
    const initialBuilder = new VdtBuilderSession({ now: () => "2026-08-26T10:00:00.000Z" });
    initialBuilder.createDraft({ projectTitle: "Ore hauled", rootKpi: "Ore hauled" });
    const initialProject = initialBuilder.getProject();
    const rootNodeId = initialProject.rootNodeId;
    initialProject.graph.nodes[0]!.decompositionPlan={version:1,goal:"Add the first driver with explicit approval",nodes:[{nodeId:"approved_driver",parentNodeId:rootNodeId,kind:"input"}]};
    const providerFetch = vi.fn()
      .mockResolvedValueOnce(openAiStructuredResponse({
        turnId: "proposal-turn",
        sessionState: "Goal: build Ore hauled VDT. Pending: user approval for the first driver.",
        assistantMessage: {
          messageId: "proposal-message",
          text: "I prepared the first driver for approval."
        },
        action: {
          type: "action_batch",
          batch: {
            calls: [{
              externalCallId: "propose-approved-driver",
              toolName: "vdt.add_driver",
              args: {
                parentNodeId: rootNodeId,
                nodeId: "approved_driver",
                name: "Approved driver",
                type: "input",
                relation: "positive_driver",
                baselineValue: 1
              }
            }]
          }
        }
      }))
      .mockResolvedValueOnce(openAiStructuredResponse({
        turnId: "post-approval-turn",
        sessionState: "Goal: build Ore hauled VDT. First driver applied. Pending: confirm the next layer.",
        assistantMessage: {
          messageId: "post-approval-message",
          text: "The approved driver is now part of the current project."
        },
        action: {
          type: "question",
          messageId: "post-approval-question-message",
          questionSetId: "post-approval-question-set",
          questions: [{
            id: "continue-after-approval",
            question: "Should I add the next driver layer?",
            reason: "The first approved operation is complete.",
            required: true,
            expectedAnswerType: "text"
          }]
        }
      }));
    vi.stubGlobal("fetch", (url: unknown, init?: RequestInit) => skillResolutionResponse(init) ?? providerFetch(url, init));

    const bindingId = `structured_approved_proposal_${Date.now()}`;
    const dispose = agentExecutionBindingRegistry.register({
      bindingId,
      enabled: true,
      modelId: "server-owned-model",
      capability,
      modelEngineAdapter: {
        providerId: "openai_compatible",
        providerConfig: {
          baseUrl: "https://models.example.test/v1",
          apiKey: "server-secret-must-not-echo",
          model: "server-owned-model"
        }
      }
    });

    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled", project: initialProject },
        executionBindingId: bindingId,
        options: { autoApplyPatches: false }
      }));
      const body = await readJson(response);
      expect(response.status).toBe(200);

      await waitForRunSnapshot(body.runId!, (snapshot) => snapshot.status === "waiting_approval");
      const beforeApproval = agentRuntime.store.getState(body.runId!);
      const proposal = beforeApproval.pendingMutationProposal;
      expect(proposal).toBeDefined();
      expect(beforeApproval.builder?.getProject().graph.nodes.map((node) => node.id))
        .not.toContain("approved_driver");
      const baseRevision = beforeApproval.builder!.getRevision();
      const priorCheckpointId = beforeApproval.supervisorPersistenceV2?.checkpoint?.checkpointId;
      const approvalBody = {
        type: "approval",
        approved: true,
        researchMode: "off",
        proposalId: proposal!.id,
        selectedChangeIds: proposal!.selectedChangeIds
      };

      const approved = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        approvalBody
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(approved.status).toBe(200);

      await waitForRunSnapshot(body.runId!, (snapshot) =>
        snapshot.status === "needs_user_input"
        && snapshot.pendingQuestions?.[0]?.id === "continue-after-approval"
      );
      const afterApproval = agentRuntime.store.getState(body.runId!);
      expect(afterApproval.request.options?.researchMode).toBe("off");
      const committedRevision = afterApproval.builder!.getRevision();
      expect(committedRevision).toBeGreaterThan(baseRevision);
      expect(afterApproval.builder!.getProject().graph.nodes.filter((node) => node.id === "approved_driver"))
        .toHaveLength(1);
      expect(afterApproval.supervisorPersistenceV2?.checkpoint?.checkpointId)
        .not.toBe(priorCheckpointId);
      expect(afterApproval.supervisorPersistenceV2?.eventOutbox).toEqual(expect.arrayContaining([
        expect.objectContaining({
          type: "checkpoint",
          payload: expect.objectContaining({ reason: "human_input_accepted" })
        })
      ]));

      const controlReceipts = afterApproval.supervisorPersistenceV2?.toolOperationReceipts.filter(
        (receipt) => receipt.toolName === "control.apply_approved_proposal"
      ) ?? [];
      expect(controlReceipts.at(-1)).toMatchObject({
        externalCallId: expect.stringMatching(/^approval-apply-[a-f0-9]{40}$/),
        state: "completed",
        expectedRevision: baseRevision,
        committedRevision,
        replayResult: expect.objectContaining({
          status: "succeeded",
          resultCode: "APPROVED_PROPOSAL_APPLIED"
        })
      });

      const secondProviderBody = JSON.parse(String((providerFetch.mock.calls[1]?.[1] as RequestInit).body));
      const secondProviderWire = JSON.stringify(secondProviderBody);
      expect(secondProviderWire).not.toContain("control.apply_approved_proposal");
      expect(secondProviderWire).not.toContain("committedRevision");
      expect(secondProviderWire).not.toContain(proposal!.id);
      const providerCallsBeforeReplay = providerFetch.mock.calls.length;

      const replay = await postMessage(jsonRequest(
        `http://localhost:3000/api/agent/runs/${body.runId}/messages`,
        approvalBody
      ), { params: Promise.resolve({ runId: body.runId! }) });
      expect(replay.status).toBe(200);
      expect(providerFetch).toHaveBeenCalledTimes(providerCallsBeforeReplay);

      const afterReplay = agentRuntime.store.getState(body.runId!);
      expect(afterReplay.builder!.getRevision()).toBe(committedRevision);
      expect(afterReplay.builder!.getProject().graph.nodes.filter((node) => node.id === "approved_driver"))
        .toHaveLength(1);
      expect(afterReplay.status).toBe("needs_user_input");
      expect(afterReplay.pendingQuestions?.[0]?.id).toBe("continue-after-approval");
      expect(afterReplay.supervisorPersistenceV2?.toolOperationReceipts.filter(
        (receipt) => receipt.toolName === "control.apply_approved_proposal" && receipt.state === "completed"
      )).toHaveLength(1);
    } finally {
      dispose();
    }
  });

  it("fails closed for unknown bindings and rejects client-owned target configuration", async () => {
    const missing = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      executionBindingId: "missing_server_binding"
    }));
    expect(missing.status).toBe(409);
    expect(await readJson(missing)).toMatchObject({
      error: { code: "AGENT_EXECUTION_BINDING_UNAVAILABLE" }
    });

    for (const field of ["executionProfile", "engineAdapterId", "executable", "model", "securityConfig"] as const) {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "generate_vdt",
        input: { rootKpi: "Ore hauled" },
        executionBindingId: "missing_server_binding",
        [field]: "client-owned"
      }));
      expect(response.status).toBe(400);
    }
  });

  it("rejects a forged mode, model, or revision and web research from an unverified local binding before starting work", async () => {
    const binding = createLocalModelAgentBinding("ollama", "qwen3:8b", currentModelAgentToolCatalogHash());
    const dispose = agentExecutionBindingRegistry.register(binding);
    const providerFetch = vi.fn();
    vi.stubGlobal("fetch", providerFetch);
    const start = {
      mode: "review_project",
      outcome: "answer",
      input: { rootKpi: "Output", prompt: "Explain this KPI." },
      executionBindingId: binding.bindingId
    };
    const expectedExecution = { mode: "legacy", profileVersion: 1, providerId: "ollama", modelId: binding.modelId, modelRevision: null };
    try {
      const previousIds = agentRunIds();
      for (const attempt of [
        { expectedExecution: { ...expectedExecution, mode: "local" } },
        { expectedExecution: { ...expectedExecution, providerId: "openai_compatible" } },
        { expectedExecution: { ...expectedExecution, modelId: "different-model" } },
        { expectedExecution: { ...expectedExecution, modelRevision: `sha256:${"b".repeat(64)}` } },
        { expectedExecution, options: { researchMode: "on" } }
      ]) {
        const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", { ...start, ...attempt }));
        expect(response.status).toBe(409);
        expect((await readJson(response)).error?.code).toBe("AGENT_EXECUTION_CAPABILITY_DENIED");
      }
      expect(agentRunIds()).toEqual(previousIds);
      expect(providerFetch).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("consumes a BYOK start offer once and continues its live checkpoint with the pinned provider", async () => {
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "https://model.example.test/v1");
    const offer = openAiSessionBindings(agentExecutionBindingRegistry).admitProvider({
      providerId: "openai_compatible",
      providerConfig: { model: "pinned-api-model", apiKey: "synthetic-session-key", baseUrl: "https://model.example.test/v1" }
    }, currentModelAgentToolCatalogHash());
    const providerFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("pinned-api-model");
      const prompt = JSON.parse(body.messages.filter((message: { role: string }) => message.role === "user").at(-1).content);
      const question = providerFetch.mock.calls.length === 1 ? "first_scope" : "second_scope";
      return openAiStructuredResponse({
        turnId: prompt.exchangeId,
        sessionState: "Clarify the scope.",
        assistantMessage: null,
        action: {
          type: "question", messageId: `message-${question}`, questionSetId: `questions-${question}`,
          questions: [{ id: question, question: "Which project scope applies?", reason: "The requested scope is ambiguous.", required: true, expectedAnswerType: "text" }]
        }
      });
    });
    vi.stubGlobal("fetch", providerFetch);
    const request = {
      mode: "review_project",
      outcome: "answer",
      input: { rootKpi: "Output", prompt: "Explain this KPI." },
      executionBindingId: offer.bindingId,
      expectedExecution: { mode: "api_keys", profileVersion: 1, providerId: offer.backendId, modelId: offer.modelId, modelRevision: null }
    };
    const attempts = await Promise.all([startRun(jsonRequest("http://localhost:3000/api/agent/runs", request)),
      startRun(jsonRequest("http://localhost:3000/api/agent/runs", request))]);
    const started = attempts.find(response => response.status === 200);
    expect(attempts.map(response => response.status).sort()).toEqual([200, 409]);
    const { runId } = await readJson(started!);
    const routeParams = { params: Promise.resolve({ runId: runId! }) };
    try {
      await waitForRunSnapshot(runId!, snapshot => snapshot.pendingQuestions?.[0]?.id === "first_scope");
      expect(agentExecutionBindingRegistry.has(offer.bindingId)).toBe(false);
      const mismatched = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
        type: "user_answer", answers: { first_scope: "Use another mode." }, expectedExecutionMode: "local"
      }), routeParams);
      expect(mismatched.status).toBe(409);
      expect((await readJson(mismatched)).error?.code).toBe("AGENT_EXECUTION_CAPABILITY_DENIED");
      expect(providerFetch).toHaveBeenCalledTimes(1);
      expect(agentRuntime.store.getSnapshot(runId!).pendingQuestions?.[0]?.id).toBe("first_scope");
      const escalate = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
        type: "user_answer", answers: { first_scope: "Use search." }, researchMode: "on"
      }), routeParams);
      expect(escalate.status).toBe(400);
      expect(providerFetch).toHaveBeenCalledTimes(1);
      const resumed = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
        type: "user_answer", answers: { first_scope: "Use the current model." }, expectedExecutionMode: "api_keys", researchMode: "off"
      }), routeParams);
      expect(resumed.status).toBe(200);
      await waitForRunSnapshot(runId!, snapshot => snapshot.pendingQuestions?.[0]?.id === "second_scope");
      expect(agentRuntime.store.getState(runId!).request.options?.researchMode).toBe("off");
      expect(providerFetch).toHaveBeenCalledTimes(2);
    } finally {
      await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${runId}/cancel`, { method: "POST" }), routeParams);
      await waitForSupervisorReleased(runId!);
    }
  });

  it("uses the owned transport for verified Local and fences a changed revision before checkpoint effects", async () => {
    const revision = `sha256:${"b".repeat(64)}`;
    let observedRevision = revision;
    let turns = 0;
    const ownedFetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("verified-model:1");
      const questionReview = JSON.stringify(body.format).includes('"questionDisposition"');
      if (!questionReview) turns++;
      const scope = turns === 1 ? "local_scope" : "revised_scope";
      return Response.json({ done: true, message: { content: JSON.stringify({
        turnId: `local-turn-${turns}`,
        sessionState: "Clarify scope.",
        assistantMessage: null,
        action: {
          type: "question", messageId: `message-${scope}`, questionSetId: `questions-${scope}`,
          questions: [{
            id: scope, question: "Which scope applies?", reason: "The scope is ambiguous.",
            required: true, expectedAnswerType: "text"
          }]
        },
        ...(questionReview ? { questionDisposition: "ask_user" } : {})
      }) } });
    });
    const fixture = new AgentExecutionBindingRegistry([], {
      resolveOwnedLocalHttpRoute: (target, selection) => selection.modelRevision === observedRevision
        ? { ...target, ...selection, fetch: ownedFetch } : undefined
    });
    vi.spyOn(agentExecutionBindingRegistry, "revalidateLocalRoute").mockImplementation(definition => fixture.revalidateLocalRoute(definition));
    const ambientFetch = vi.fn();
    vi.stubGlobal("fetch", ambientFetch);
    const binding = createLocalModelAgentBinding("ollama", "verified-model:1", currentModelAgentToolCatalogHash(), undefined, {
      providerId: "ollama", modelId: "verified-model:1", profileVersion: "fixture:v1", modelRevision: revision
    });
    const dispose = agentExecutionBindingRegistry.register(binding);
    let runId: string | undefined;
    try {
      const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
        mode: "review_project", outcome: "answer", input: { rootKpi: "Output", prompt: "Explain output." },
        executionBindingId: binding.bindingId,
        expectedExecution: { mode: "local", profileVersion: 1, providerId: "ollama", modelId: binding.modelId, modelRevision: revision }
      }));
      expect(response.status).toBe(200);
      ({ runId } = await readJson(response));
      await waitForRunSnapshot(runId!, snapshot => snapshot.pendingQuestions?.[0]?.id === "local_scope");
      const params = { params: Promise.resolve({ runId: runId! }) };
      const accepted = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
        type: "user_answer", answers: { local_scope: "Current project." }, expectedExecutionMode: "local"
      }), params);
      expect(accepted.status).toBe(200);
      await waitForRunSnapshot(runId!, snapshot => snapshot.pendingQuestions?.[0]?.id === "revised_scope");
      const acceptedCalls = ownedFetch.mock.calls.length;
      observedRevision = `sha256:${"c".repeat(64)}`;
      const responseToQuestion = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
        type: "user_answer", answers: { revised_scope: "The confirmed selection." }, expectedExecutionMode: "local"
      }), params);
      expect(responseToQuestion.status).toBe(409);
      expect(agentRuntime.store.getSnapshot(runId!).pendingQuestions?.[0]?.id).toBe("revised_scope");
      expect(ownedFetch).toHaveBeenCalledTimes(acceptedCalls);
      expect(ambientFetch).not.toHaveBeenCalled();
    } finally {
      if (runId) {
        await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${runId}/cancel`, { method: "POST" }), {
          params: Promise.resolve({ runId })
        });
        await waitForSupervisorReleased(runId);
      }
      dispose();
    }
  });

  it("keeps the legacy per-decision provider route disabled in production without explicit opt-in", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VDT_AGENT_LEGACY_COMPATIBILITY_ENABLED", "false");

    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      providerId: "mock"
    }));

    expect(response.status).toBe(409);
    expect(await readJson(response)).toMatchObject({
      error: { code: "AGENT_LEGACY_COMPATIBILITY_DISABLED" }
    });
  });

  it("keeps legacy provider starts disabled in development without explicit opt-in", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VDT_AGENT_LEGACY_COMPATIBILITY_ENABLED", "false");

    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled", prompt: "Build a haulage model" },
      providerId: "mock"
    }));
    const body = await readJson(response);

    expect(response.status).toBe(409);
    expect(body.error?.code).toBe("AGENT_LEGACY_COMPATIBILITY_DISABLED");
  });

  it.each([
    ["hosted_web", "desktop"],
    ["invalid", "desktop"],
    [undefined, undefined]
  ] as const)("fails closed in mode %s regardless of loopback URL and Host", async (mode, publicMode) => {
    vi.stubEnv("VDT_APP_MODE", mode);
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", publicMode);
    const previousIds = agentRunIds();

    const response = await startRun(jsonRequest("http://127.0.0.1:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "Build a production VDT.",
        rootKpi: "Production Volume"
      },
      providerId: "mock"
    }, {
      headers: {
        "content-type": "application/json",
        host: "localhost:3000"
      }
    }));
    const body = await readJson(response);

    expect(response.status).toBe(403);
    expect(body).toMatchObject({
      schemaVersion: "vdt_storage_error_response.v1",
      ok: false,
      error: {
        code: "HOSTED_REVISION_WRITES_DISABLED",
        retryable: false
      }
    });
    expect(agentRunIds()).toEqual(previousIds);
  });

  it("accepts blank optional brief fields from the agent composer", async () => {
    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 Komatsu PC1250 and 2 Komatsu PC2000",
        rootKpi: "Ore Excavation",
        industry: "",
        businessContext: "",
        unit: "ton",
        timePeriod: "Year",
        goal: "",
        levelOfDetail: "",
        selectedNodeId: ""
      },
      workspace: {
        projectId: "project_ore_excavation",
        projectName: "",
        industry: "",
        description: ""
      },
      providerId: "mock",
      options: { continueWithAssumptions: false }
    }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.snapshot?.status).toBe("running");
    expect(body.snapshot?.visibleContext?.brief?.businessContext).toBe("I have 5 Komatsu PC1250 and 2 Komatsu PC2000");
    const snapshot = await waitForRunSnapshot(body.runId!, (run) => run.selectedSkills.length > 0);
    expect(snapshot.selectedSkills.length).toBeGreaterThan(0);
  });

  it("preserves workspace.vdtId on stored agent run request", async () => {
    const database = openVdtStorageDatabase(process.cwd());
    try {
      if (!database.getProject("project_production_volume")) database.createProject({ id: "project_production_volume", name: "Production Volume" });
      if (!database.getVdt("vdt_existing_001")) database.createVdt({ id: "vdt_existing_001", projectId: "project_production_volume", name: "Existing VDT", rootKpi: "Production Volume" });
    } finally { database.close(); }
    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "continue_project",
      input: {
        prompt: "Extend the existing model",
        rootKpi: "Production Volume"
      },
      workspace: {
        projectId: "project_production_volume",
        vdtId: "vdt_existing_001"
      },
      providerId: "mock"
    }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.snapshot?.request?.workspace?.vdtId).toBe("vdt_existing_001");
  });

  it("returns a JSON error when an agent run snapshot cannot be loaded", async () => {
    vi.spyOn(agentRuntime.store, "has").mockImplementation(() => {
      throw new Error("sqlite lookup failed");
    });

    const response = await getRun(new Request("http://localhost:3000/api/agent/runs/broken"), {
      params: Promise.resolve({ runId: "broken" })
    });
    const body = await readJson(response);

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(body.ok).toBe(false);
    expect(body.error?.message).toContain("sqlite lookup failed");
  });

  it("maps synchronous persistence errors through the frozen storage envelope", async () => {
    vi.spyOn(agentRuntime, "startRunInBackground").mockImplementation(() => {
      throw new VdtStorageError(
        "MIGRATION_IN_PROGRESS",
        "migration lease is active",
        true
      );
    });

    const response = await startRun(jsonRequest(
      "http://localhost:3000/api/agent/runs",
      {
        mode: "generate_vdt",
        input: {
          prompt: "Build a production VDT.",
          rootKpi: "Production Volume"
        },
        providerId: "mock"
      }
    ));

    expect(response.status).toBe(409);
    expect(response.headers.get("Retry-After")).toBe("1");
    expect(await readJson(response)).toMatchObject({
      schemaVersion: "vdt_storage_error_response.v1",
      ok: false,
      error: {
        code: "MIGRATION_IN_PROGRESS",
        retryable: true
      }
    });
  });

  it("keeps provider initialization failures on the agent request envelope", async () => {
    const response = await startRun(jsonRequest(
      "http://localhost:3000/api/agent/runs",
      {
        mode: "generate_vdt",
        input: {
          prompt: "Build a production VDT.",
          rootKpi: "Production Volume"
        },
        providerId: "local_runner"
      }
    ));
    const body = await readJson(response);

    expect(response.status).toBe(500);
    expect(body.schemaVersion).toBeUndefined();
    expect(body).toMatchObject({
      ok: false,
      error: {
        code: "AGENT_START_FAILED"
      }
    });
  });

  it("starts a run, asks required questions, replays SSE events, resumes, and cancels", async () => {
    const startResponse = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "mock",
      providerConfig: {
        command: "forbidden"
      }
    }));
    expect(startResponse.status).toBe(400);
    expect((await readJson(startResponse)).error?.message).toContain("command");

    const validStartResponse = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "mock",
      options: { autoApplyPatches: true, maxAutoDepth: 4 }
    }));
    const startBody = await readJson(validStartResponse);

    expect(validStartResponse.status).toBe(200);
    expect(startBody.snapshot?.status).toBe("running");
    expect(startBody.snapshot?.events.find((event) => event.type === "user_instruction")).toBeDefined();
    expect(startBody.snapshot?.draftProject).toBeUndefined();

    const runId = startBody.runId!;
    const needsInput = await waitForRunSnapshot(runId, (snapshot) => snapshot.status === "needs_user_input");
    expect(needsInput.selectedSkills.map((skill) => skill.id)).toEqual(["mining.haulage_truck_cycle"]);
    expect(needsInput.pendingQuestions?.map((question) => question.id)).toEqual(
      expect.arrayContaining(["payload_per_trip_t", "operating_hours"])
    );
    expect(needsInput.draftProject).toBeUndefined();

    const snapshotResponse = await getRun(new Request(`http://localhost:3000/api/agent/runs/${runId}`), {
      params: Promise.resolve({ runId })
    });
    expect((await readJson(snapshotResponse)).snapshot?.runId).toBe(runId);

    const eventsResponse = await getEvents(new Request(`http://localhost:3000/api/agent/runs/${runId}/events`), {
      params: Promise.resolve({ runId })
    });
    const reader = eventsResponse.body!.getReader();
    const firstChunk = await reader.read();
    reader.releaseLock();
    await eventsResponse.body?.cancel();
    expect(new TextDecoder().decode(firstChunk.value)).toContain("event: agent_event");
    expect(new TextDecoder().decode(firstChunk.value)).toContain("run_started");

    const resumedResponse = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
      type: "user_answer",
      answers: {
        payload_per_trip_t: "40 tonnes",
        operating_hours: "4000 hours/year"
      }
    }), {
      params: Promise.resolve({ runId })
    });
    expect(resumedResponse.status).toBe(200);
    const acceptedAnswer = await readJson(resumedResponse);
    expect(acceptedAnswer.snapshot?.status).toBe("running");

    const resumed = await waitForRunSnapshot(runId, (snapshot) => snapshot.status === "succeeded");
    expect(resumed.draftProject?.graph.nodes.map((node) => node.id)).toEqual(
      expect.arrayContaining(["ore_haulage", "number_of_trucks", "haul_distance_km", "loaded_speed_kmh", "empty_speed_kmh"])
    );
    expect(resumed.draftProject?.graph.nodes.find((node) => node.id === "number_of_trucks")?.baselineValue).toBe(5);

    const cancelResponse = await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${runId}/cancel`, { method: "POST" }), {
      params: Promise.resolve({ runId })
    });
    expect((await readJson(cancelResponse)).status).toBe("cancelled");
  }, 20_000);

  it("uses the managed local runtime for local_runner agent planning without standalone pairing", async () => {
    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "local_runner",
      providerConfig: {
        backendId: "mock"
      },
      options: { continueWithAssumptions: false }
    }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.snapshot?.status).toBe("running");
    const snapshot = await waitForRunSnapshot(body.runId!, (run) => run.status === "needs_user_input");
    expect(snapshot.selectedSkills.map((skill) => skill.id)).toEqual(["mining.haulage_truck_cycle"]);
    expect(snapshot.events.find((event) => event.type === "tool_call_started")).toBeDefined();
  });

  it("uses the managed local runtime for desktop local_runner agent planning without standalone pairing", async () => {
    vi.stubEnv("VDT_APP_MODE", "desktop");

    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "local_runner",
      providerConfig: {
        backendId: "mock"
      },
      options: { continueWithAssumptions: false }
    }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.snapshot?.status).toBe("running");
    const snapshot = await waitForRunSnapshot(body.runId!, (run) => run.status === "needs_user_input");
    expect(snapshot.selectedSkills.map((skill) => skill.id)).toEqual(["mining.haulage_truck_cycle"]);
  });

  it("elevates retry timeout via prepareRetryExecution before handling the message", async () => {
    const startResponse = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "Build a haulage model.",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "mock",
      providerConfig: {
        timeoutMs: 60_000
      },
      options: { maxSteps: 3 }
    }));
    const startBody = await readJson(startResponse);
    expect(startResponse.status).toBe(200);
    const runId = startBody.runId!;

    agentRuntime.store.updateRun(runId, {
      status: "needs_user_input",
      phase: "reporting",
      firstResponseCompleted: true,
      retryableError: {
        code: "TIMEOUT",
        message: "Backend timed out.",
        retryCount: 1,
        createdAt: new Date().toISOString()
      }
    });

    const response = await postMessage(jsonRequest(`http://localhost:3000/api/agent/runs/${runId}/messages`, {
      type: "user_answer",
      answers: { retry: "retry_last_step" }
    }), {
      params: Promise.resolve({ runId })
    });

    expect(response.status).toBe(200);
    expect(agentRuntime.store.getState(runId).request.providerConfig?.timeoutMs).toBe(AGENT_DECISION_TIMEOUT_FLOOR_MS);
  });

  it("refreshes stale managed local runtime manifests before agent decisions", async () => {
    const staleContext = createLocalRuntimeContext({ auditSink: () => undefined });
    const staleManifest = staleContext.manifests.get("mock");
    if (!staleManifest) throw new Error("Expected mock manifest.");
    (staleContext.manifests as Map<string, typeof staleManifest>).set("mock", Object.freeze({
      ...staleManifest,
      taskTypes: staleManifest.taskTypes.filter((taskType) => taskType !== "agent_decision"),
      schemaIds: staleManifest.schemaIds.filter((schemaId) => schemaId !== "agent-decision-v1")
    }));
    const staleManifests = staleContext.manifests;
    const ownedRuns = staleContext.runs;
    runtimeGlobal.__vdtStudioDevelopmentRuntime = staleContext;

    const response = await startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "local_runner",
      providerConfig: {
        backendId: "mock"
      },
      options: { continueWithAssumptions: false }
    }));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.snapshot?.status).toBe("running");
    await waitForManagedRuntimeRun();
    expect(runtimeGlobal.__vdtStudioDevelopmentRuntime).toBe(staleContext);
    expect(runtimeGlobal.__vdtStudioDevelopmentRuntime?.runs).toBe(ownedRuns);
    expect(staleContext.manifests).not.toBe(staleManifests);
    expect(staleManifests.get("mock")?.taskTypes).not.toContain("agent_decision");
    expect(runtimeGlobal.__vdtStudioDevelopmentRuntime?.manifests.get("mock")?.taskTypes).toContain("agent_decision");
    expect(runtimeGlobal.__vdtStudioDevelopmentRuntime?.manifests.get("mock")?.schemaIds).toContain("agent-decision-v1");
  });

  it("cancels the managed local runtime request when an agent run is cancelled", async () => {
    let markExecutableResolutionStarted!: () => void;
    const executableResolutionStarted = new Promise<void>(resolve => {
      markExecutableResolutionStarted = resolve;
    });
    let finishExecutableResolution!: (executable: string) => void;
    const executable = new Promise<string>(resolve => {
      finishExecutableResolution = resolve;
    });
    const spawn = vi.fn();
    const context = createLocalRuntimeContext({
      executor: {
        resolveExecutable: () => {
          markExecutableResolutionStarted();
          return executable;
        },
        spawn
      }
    });
    runtimeGlobal.__vdtStudioDevelopmentRuntime = context;
    const previousIds = agentRunIds();
    const startPromise = startRun(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: {
        prompt: "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h",
        rootKpi: "Ore haulage",
        unit: "tonnes/year",
        timePeriod: "year"
      },
      providerId: "local_runner",
      providerConfig: {
        backendId: "codex_subscription",
        timeoutMs: 30_000
      },
      options: { continueWithAssumptions: false }
    }));

    const runId = await waitForNewAgentRun(previousIds);
    await executableResolutionStarted;
    const [managedRun] = context.runs.values();
    try {
      expect(managedRun).toBeDefined();
      const cancelResponse = await cancelRun(new Request(`http://localhost:3000/api/agent/runs/${runId}/cancel`, { method: "POST" }), {
        params: Promise.resolve({ runId })
      });
      expect((await readJson(cancelResponse)).status).toBe("cancelled");
    } finally {
      finishExecutableResolution(fakeCodex);
    }

    const startResponse = await startPromise;
    expect(startResponse.status).toBe(200);
    const cancelled = await waitForRunSnapshot(runId, (snapshot) => snapshot.status === "cancelled");
    expect(cancelled.status).toBe("cancelled");
    await managedRun!.settled;
    expect(managedRun).toMatchObject({ status: "cancelled", error: { code: "CANCELLED" } });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("maps lazy SQLite initialization failures through the frozen storage envelope", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vdt-agent-db-open-"));
    const invalidDataDir = path.join(root, "not-a-directory");
    fs.writeFileSync(invalidDataDir, "file", "utf8");
    vi.stubEnv("VDT_DATA_DIR", invalidDataDir);
    delete runtimeGlobal.__vdtAgentRuntime;
    vi.resetModules();

    try {
      const { POST } = await import("./route");
      const response = await POST(jsonRequest(
        "http://localhost:3000/api/agent/runs",
        {
          mode: "generate_vdt",
          input: {
            prompt: "Build a production VDT.",
            rootKpi: "Production Volume"
          },
          providerId: "mock"
        }
      ));
      const body = await readJson(response);

      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("application/json");
      expect(body).toMatchObject({
        schemaVersion: "vdt_storage_error_response.v1",
        ok: false,
        error: {
          code: "VDT_STORAGE_INTERNAL_ERROR",
          retryable: false
        }
      });
    } finally {
      delete runtimeGlobal.__vdtAgentRuntime;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["codex_session_canary", "codex", "Codex"],
    ["claude_session_canary", "claude", "Claude"]
  ] as const)("POST routes %s through startExternalCliAgentRun", async (bindingId, cliId, label) => {
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "true");
    delete runtimeGlobal.__vdtAgentRuntime;
    delete runtimeGlobal.__vdtAgentExecutionBindingRegistry;
    delete runtimeGlobal.__vdtExternalAgentEngines;
    delete runtimeGlobal.__vdtCursorSessionBindingProbe;
    delete runtimeGlobal.__vdtCliSessionRegistrationOutcomes;
    vi.resetModules();

    vi.doMock("@vdt-studio/model-bridge/node", async (importOriginal) => {
      const original = await importOriginal<typeof import("@vdt-studio/model-bridge/node")>();
      return {
        ...original,
        detectSubscriptionCli: vi.fn(async (id: string) => {
          if (id !== cliId) {
            return { id, backendId: id, installed: false, executable: null, version: null, alias: id };
          }
          return {
            id,
            backendId: `${cliId}_subscription`,
            installed: true,
            executable: `/opt/vdt-test/bin/${cliId}`,
            version: "1.0.0",
            alias: cliId
          };
        })
      };
    });

    const runtime = await import("./runtime");
    await runtime.ensureServerManagedExecutionBindings();
    expect(runtime.externalAgentEngineForBinding(bindingId)).toBeDefined();

    const supervisor = await import("./supervisor-runtime");
    const startSpy = vi.spyOn(supervisor, "startExternalCliAgentRun").mockRejectedValue(
      new supervisor.PublicSupervisorRunError(
        "AGENT_EXTERNAL_CAPABILITY_UNQUALIFIED",
        `The ${label} session adapter is not hard-qualified on this host.`,
        409
      )
    );

    const { POST } = await import("./route");
    const response = await POST(jsonRequest("http://localhost:3000/api/agent/runs", {
      mode: "generate_vdt",
      input: { rootKpi: "Ore hauled" },
      executionBindingId: bindingId,
      expectedExecution: { mode: "cli_subscription", profileVersion: 1, providerId: `${cliId}_subscription`, modelId: "auto", modelRevision: null }
    }));
    const body = await readJson(response);

    expect(startSpy).toHaveBeenCalledWith(expect.objectContaining({
      bindingDefinition: expect.objectContaining({ bindingId }),
      allowUnqualifiedExternalCanary: true
    }));
    expect(response.status).toBe(409);
    expect(body.error?.code).toBe("AGENT_EXTERNAL_CAPABILITY_UNQUALIFIED");
    expect(body.error?.message).toContain(label);
  }, 30_000);
});
