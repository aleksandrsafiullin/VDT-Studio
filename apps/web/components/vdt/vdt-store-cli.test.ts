import { beforeEach, describe, expect, it, vi, type MockedFunction } from "vitest";
import { cloneProject, productionVolumeProject, reconcileIncomingKpiPlan, type VdtChangeSet } from "@vdt-studio/vdt-core";
import { DEFAULT_EXECUTION_SETTINGS, type ExecutionSettings } from "@/lib/execution-mode-catalog";
import type { VdtAgentRunSnapshot } from "@/lib/agent-client";
import { resolveSelectedCliReadiness } from "@/lib/cli-readiness";

const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: (key: string) => store[key] ?? null,
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    }
  };
})();

vi.stubGlobal("localStorage", localStorageMock);

const { selectedNodeForAgentChat, shouldContinueOpenVdt, useVdtStudioStore, filterAgentChatHistoryForVdt, purgeAgentChatHistoryForVdt } = await import("./vdt-store");
import * as vdtStorageClient from "@/lib/vdt-storage-client";

beforeEach(() => {
  useVdtStudioStore.setState({
    personalisation: { instructions: [] },
    chatKpiContextExcludedVdtId: undefined,
    isGenerating: false,
    generateActivity: undefined,
    agentChatHistory: [],
    aiError: undefined,
    activeAgentRunId: undefined,
    agentRun: undefined,
    agentEvents: [],
    agentPendingQuestions: undefined,
    agentError: undefined,
    agentConnectionStatus: "disconnected",
    workspace: {
      ...useVdtStudioStore.getState().workspace,
      activeVdtId: undefined
    }
  });
});

function mockDeepenChangeSet(): VdtChangeSet {
  return reconcileIncomingKpiPlan(useVdtStudioStore.getState().project, {
    id: "changeset_deepen_unplanned_downtime",
    taskType: "deepen_node",
    backendId: "mock",
    createdAt: "2026-01-01T00:00:00.000Z",
    additions: [
      {
        id: "add_equipment_failure_downtime",
        nodeId: "equipment_failure_downtime",
        parentNodeId: "unplanned_downtime",
        relation: "negative_driver",
        name: "Equipment Failure Downtime",
        unit: "hours/month",
        type: "input"
      },
      {
        id: "add_process_interruption_downtime",
        nodeId: "process_interruption_downtime",
        parentNodeId: "unplanned_downtime",
        relation: "negative_driver",
        name: "Process Interruption Downtime",
        unit: "hours/month",
        type: "input"
      }
    ],
    updates: [{ id: "update_incoming_formula", nodeId: "unplanned_downtime", patch: { type: "calculated", formula: "equipment_failure_downtime + process_interruption_downtime" } }],
    deletions: [],
    edgeChanges: [],
    assumptions: [],
    questions: [],
    warnings: []
  }, "unplanned_downtime");
}

function byokExecutionSettings(): ExecutionSettings {
  return {
    ...DEFAULT_EXECUTION_SETTINGS,
    executionMode: "byok",
    gatewayPresetId: "openai-default",
    byokGateway: "none",
    byokProtocol: "openai",
    useMockProvider: false,
    apiKey: "test-key",
    model: "gpt-test"
  };
}

function agentExecutionBindingsGetResponse(options?: {
  backendId?: string;
  externalBackendId?: string;
  externalModelId?: string;
  empty?: boolean;
}) {
  if (options?.empty) {
    return {
      schemaVersion: 1,
      ok: true,
      defaultBindingId: null,
      bindings: []
    };
  }

  if (options?.externalBackendId) {
    return {
      schemaVersion: 1,
      ok: true,
      defaultBindingId: null,
      bindings: [{
        bindingId: `${options.externalBackendId}_session`,
        executionProfile: "external_cli_agent",
        engineId: "checkpoint-session",
        engineAdapterId: "checkpoint-session-v1",
        backendId: options.externalBackendId,
        modelId: options.externalModelId ?? "agent-default"
      }]
    };
  }

  const backendId = options?.backendId ?? "openai_compatible";
  return {
    schemaVersion: 1,
    ok: true,
    defaultBindingId: "model_agent_default",
    bindings: [{
      bindingId: "model_agent_default",
      executionProfile: "model_agent",
      engineId: "in-product-model-agent",
      engineAdapterId: "http-structured-replay-canary-v1",
      backendId,
      modelId: "gpt-test"
    }]
  };
}

function respondAgentRunsEndpoint(
  url: string,
  init: RequestInit | undefined,
  options: {
    bindings?: ReturnType<typeof agentExecutionBindingsGetResponse>;
    admission?: Response | undefined;
    onPost: (init?: RequestInit) => Response | Promise<Response>;
  }
): Response | Promise<Response> | null {
  if (url.endsWith("/api/agent/bindings/provider") && init?.method === "POST") {
    if (options.admission) return options.admission;
    const body = JSON.parse(String(init.body));
    return jsonResponse({ ok: true, binding: {
      bindingId: "api_byok_session_test", executionProfile: "model_agent",
      backendId: body.providerId, modelId: body.providerConfig.model,
      modelReasoning: body.providerConfig.modelReasoning
    } });
  }
  if (!url.endsWith("/api/agent/runs")) return null;
  if (init?.method === "POST") {
    return options.onPost(init);
  }
  return jsonResponse(options.bindings ?? agentExecutionBindingsGetResponse());
}

function mockAgentStartFetch(
  runId = "agent-run-start-1",
  bindings: ReturnType<typeof agentExecutionBindingsGetResponse> = agentExecutionBindingsGetResponse(),
  admission?: Response
) {
  const fetchMock = vi.mocked(fetch);
  vi.stubGlobal("EventSource", class {
    addEventListener() {}
    close() {}
  });
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
      bindings,
      admission,
      onPost: (postInit) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          runId,
          snapshot: {
            runId,
            status: "running",
            phase: "planning_decomposition",
            request: JSON.parse(String(postInit?.body)),
            selectedSkills: [],
            events: [],
            createdAt: "2026-06-27T00:00:00.000Z",
            updatedAt: "2026-06-27T00:00:00.000Z"
          }
        })
      } as Response)
    });
    if (agentRunsResponse) return agentRunsResponse;

    return {
      ok: true,
      status: 200,
      json: async () => ({ agents: [] })
    } as Response;
  });
  return fetchMock;
}

function parseAgentStartBody(fetchMock: MockedFunction<typeof fetch>) {
  const startCall = fetchMock.mock.calls.find(
    ([url, init]) => String(url).endsWith("/api/agent/runs") && init?.method === "POST"
  );
  expect(startCall).toBeDefined();
  const [, requestInit] = startCall!;
  return JSON.parse(String(requestInit?.body)) as {
    mode?: string;
    outcomeSelection?: string;
    outcome?: string;
    input?: { prompt?: string; project?: { id?: string }; businessContext?: string; personalisation?: { userInstructions?: string; projectRules?: string } };
    workspace?: { vdtId?: string };
    executionBindingId?: string;
    providerId?: string;
    providerConfig?: unknown;
  };
}

function emptyGraphProject() {
  return {
    ...cloneProject(productionVolumeProject),
    graph: { nodes: [], edges: [] }
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
    json: async () => payload
  } as Response;
}

function runtimeSnapshotFixture(overrides: Record<string, unknown> = {}) {
  const runId = typeof overrides.runId === "string" ? overrides.runId : "agent-run-store-1";
  const updatedAt = "2026-06-24T10:00:05.000Z";
  const project = cloneProject(productionVolumeProject);
  const request = {
    mode: "generate_vdt",
    input: {
      rootKpi: "Production Volume",
      industry: "Mining"
    },
    providerId: "mock",
    options: {
      autoApplyPatches: true,
      continueWithAssumptions: false,
      maxSteps: 40
    }
  };

  return {
    runId,
    status: "succeeded",
    phase: "reporting",
    request,
    project,
    selectedSkills: [
      {
        id: "mining.production_volume",
        path: "packages/vdt-agent/skills/mining/production-volume.md",
        title: "Production volume",
        score: 92,
        reason: "Matched production volume mining context.",
        matchedTerms: ["production", "volume"]
      }
    ],
    events: [
      {
        id: `${runId}:1`,
        runId,
        seq: 1,
        timestamp: "2026-06-24T10:00:01.000Z",
        phase: "classifying_request",
        type: "classification",
        title: "Classified request",
        message: "Classified request as mining / production throughput."
      },
      {
        id: `${runId}:2`,
        runId,
        seq: 2,
        timestamp: updatedAt,
        phase: "reporting",
        type: "final_report",
        title: "Final report",
        message: "Generated final report."
      }
    ],
    chatMessages: [],
    publicStatus: {
      phase: "ready",
      message: "Validation result: Graph validation passed.",
      updatedAt
    },
    visibleContext: {
      threadId: runId,
      visibleTitle: "Production Volume",
      brief: {
        rootKpi: "Production Volume",
        industry: "Mining"
      },
      project: {
        id: project.id,
        name: project.name,
        rootNodeName: "Production Volume",
        rootNodeUnit: "tonnes/year"
      },
      visibleMessages: []
    },
    finalReport: "Validation result: Graph validation passed.",
    createdAt: "2026-06-24T10:00:00.000Z",
    updatedAt,
    completedAt: updatedAt,
    ...overrides
  };
}

function stubEventSource() {
  vi.stubGlobal("EventSource", class {
    addEventListener() {}
    close() {}
  });
}

describe("vdt-store change-set workflow", () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ agents: [] })
      })
    );
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      selectedNodeId: "unplanned_downtime",
      changeSetSelection: new Set<string>(),
      pendingChangeSet: undefined,
      aiActionError: undefined,
      providerId: "mock",
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        useMockProvider: true,
        gatewayPresetId: "mock"
      }
    });
  });

  it.each(["generate_vdt", "review_project"] as const)("startAgentRun preserves the request and instructions for %s", async (mode) => {
    const prompt = "I have 5 trucks\nAverage distance 2.7 km\nAverage load speed - 7 km/h\nAverage empty speed - 11 km/h";
    const fetchMock = vi.mocked(fetch);
    vi.stubGlobal("EventSource", class {
      addEventListener() {}
      close() {}
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        onPost: (postInit) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            runId: "agent-run-start-1",
            snapshot: {
              runId: "agent-run-start-1",
              status: "needs_user_input",
              phase: "asking_clarifying_questions",
              request: JSON.parse(String(postInit?.body)),
              selectedSkills: [{ id: "mining.haulage_truck_cycle", path: "mining/haulage-truck-cycle.md", title: "Truck cycle", score: 92, reason: "AI selected truck cycle.", matchedTerms: [] }],
              events: [],
              pendingQuestions: [{ id: "payload_per_trip_t", question: "Payload?", reason: "Needed.", required: true }],
              createdAt: "2026-06-27T00:00:00.000Z",
              updatedAt: "2026-06-27T00:00:00.000Z"
            }
          })
        } as Response)
      });
      if (agentRunsResponse) return agentRunsResponse;

      return {
        ok: true,
        status: 200,
        json: async () => ({ agents: [] })
      } as Response;
    });
    useVdtStudioStore.setState({
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "byok",
        gatewayPresetId: "openai-default",
        byokProtocol: "openai",
        useMockProvider: false,
        apiKey: "test-key",
        model: "gpt-test"
      },
      brief: {
        rootKpi: "Ore haulage",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/year",
        timePeriod: "year",
        goal: "Build a VDT",
        levelOfDetail: "medium"
      }
    });

    useVdtStudioStore.getState().savePersonalisation({ instructions: [{ id: "test-rule", enabled: true, text: "Reply in Russian and explain assumptions." }] });
    await useVdtStudioStore.getState().startAgentRun(prompt, { mode, researchMode: "on" });

    const body = parseAgentStartBody(fetchMock);
    expect(body.executionBindingId).toBe("api_byok_session_test");
    expect(body).not.toHaveProperty("providerId");
    expect(body).not.toHaveProperty("providerConfig");
    expect((body as { options?: { researchMode?: string } }).options?.researchMode).toBe("on");
    expect(body.input?.prompt).toBe(prompt);
    expect(body.mode).toBe(mode);
    expect(body.input?.personalisation?.userInstructions).toBe("Reply in Russian and explain assumptions.");
    expect(body.input?.businessContext ?? "").not.toContain(prompt);
    expect(useVdtStudioStore.getState().agentRun?.selectedSkills.map((skill) => skill.id)).toEqual([
      "mining.haulage_truck_cycle"
    ]);
  });

  it("aborts provider admission on Stop and ignores a late grant", async () => {
    const fetchMock = vi.mocked(fetch);
    let admit!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { admit = resolve; });
    fetchMock.mockImplementation(async (url) => {
      if (url === "/api/agent/bindings/provider") return delayed;
      throw new Error("Unexpected start");
    });
    useVdtStudioStore.setState({ executionSettings: byokExecutionSettings() });
    const pending = useVdtStudioStore.getState().startAgentRun("Add a driver");
    expect(fetchMock).toHaveBeenCalledOnce();
    const signal = fetchMock.mock.calls[0]![1]?.signal;
    useVdtStudioStore.getState().cancelGenerate();
    expect(signal?.aborted).toBe(true);
    admit(Response.json({ ok: true, binding: {
      bindingId: "api_byok_session_test", executionProfile: "model_agent", backendId: "openai_compatible", modelId: "gpt-test"
    } }));
    await expect(pending).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(useVdtStudioStore.getState().agentError).toBeUndefined();
    expect(useVdtStudioStore.getState().agentStartPending).toBeUndefined();
  });

  it("startAgentRun stops when the trusted host rejects a custom BYOK endpoint", async () => {
    const fetchMock = mockAgentStartFetch("agent-run-unbound", agentExecutionBindingsGetResponse({ empty: true }),
      jsonResponse({ ok: false, error: "This custom endpoint must be configured on the trusted host before API chat can use it." }, 400));
    useVdtStudioStore.setState({
      executionSettings: { ...byokExecutionSettings(), gatewayPresetId: "custom", customizeBaseUrl: true, baseUrl: "https://gateway.example/v1" },
      brief: {
        rootKpi: "Ore haulage",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/year",
        timePeriod: "year",
        goal: "Build a VDT",
        levelOfDetail: "medium"
      }
    });

    const started = await useVdtStudioStore.getState().startAgentRun("Build a model");

    expect(started).toBe(false);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).endsWith("/api/agent/runs") && init?.method === "POST"
      )
    ).toBe(false);
    expect(useVdtStudioStore.getState().agentError).toMatch(/configured on the trusted host/i);
    expect(useVdtStudioStore.getState().isGenerating).toBe(false);
  });

  it("startAgentRun rejects an admitted binding whose backend does not match the selected API", async () => {
    const fetchMock = mockAgentStartFetch(
      "agent-run-mismatch",
      agentExecutionBindingsGetResponse({ backendId: "mock" }),
      jsonResponse({ ok: true, binding: { bindingId: "api_byok_session_wrong", executionProfile: "model_agent", backendId: "mock", modelId: "gpt-test" } })
    );
    useVdtStudioStore.setState({
      executionSettings: { ...byokExecutionSettings(), gatewayPresetId: "custom", customizeBaseUrl: true, baseUrl: "https://gateway.example/v1" },
      brief: {
        rootKpi: "Ore haulage",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/year",
        timePeriod: "year",
        goal: "Build a VDT",
        levelOfDetail: "medium"
      }
    });

    const started = await useVdtStudioStore.getState().startAgentRun("Build a model");

    expect(started).toBe(false);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).endsWith("/api/agent/runs") && init?.method === "POST"
      )
    ).toBe(false);
    expect(useVdtStudioStore.getState().agentError).toMatch(/did not match the selected model and reasoning/i);
    expect(useVdtStudioStore.getState().isGenerating).toBe(false);
  });

  it("direct OpenAI skips catalog discovery, admits the session and keeps the key out of the run", async () => {
    const fetchMock = mockAgentStartFetch("agent-run-admitted", agentExecutionBindingsGetResponse({ empty: true }));
    useVdtStudioStore.setState({ executionSettings: byokExecutionSettings(), brief: { rootKpi: "Excavation", unit: "t", timePeriod: "Year" } });
    await expect(useVdtStudioStore.getState().startAgentRun("Build the draft")).resolves.toBe(true);
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ["/api/agent/bindings/provider", "POST"], ["/api/agent/runs", "POST"]
    ]);
    const body = parseAgentStartBody(fetchMock);
    expect(body.executionBindingId).toBe("api_byok_session_test");
    expect(body).not.toHaveProperty("providerConfig");
    expect(JSON.stringify(body)).not.toContain("test-key");
    const admission = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/agent/bindings/provider"));
    expect(JSON.parse(String(admission?.[1]?.body))).toMatchObject({ operation: "admit", providerId: "openai_compatible", providerConfig: { apiKey: "test-key", model: "gpt-test" } });
  });

  it("startAgentRun can select a discovered server binding without sending provider authority", async () => {
    const fetchMock = mockAgentStartFetch("agent-run-bound-model");

    const started = await useVdtStudioStore.getState().startAgentRun(
      "Build through the bound Model Agent.",
      { executionBindingId: "model_agent_default" }
    );
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
      ["/api/agent/runs", "GET"], ["/api/agent/runs", "POST"]
    ]);

    const body = parseAgentStartBody(fetchMock) as ReturnType<typeof parseAgentStartBody> & {
      executionBindingId?: string;
      providerId?: string;
      providerConfig?: unknown;
    };
    expect(started).toBe(true);
    expect(body.executionBindingId).toBe("model_agent_default");
    expect(body).not.toHaveProperty("providerId");
    expect(body).not.toHaveProperty("providerConfig");
  });

  it("startAgentRun on existing project sends continue_project with storage workspace projectId", async () => {
    const prompt = "Add a maintenance downtime driver";
    const vdtId = "vdt_existing_001";
    const storageProjectId = "project_Ore_haulage_abc";
    const project = {
      ...cloneProject(productionVolumeProject),
      id: "project_ore_shipped_by_dump_trucks"
    };
    const fetchMock = vi.mocked(fetch);
    vi.stubGlobal("EventSource", class {
      addEventListener() {}
      close() {}
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        onPost: (postInit) => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            runId: "agent-run-continue-1",
            snapshot: {
              runId: "agent-run-continue-1",
              status: "running",
              phase: "planning_decomposition",
              request: JSON.parse(String(postInit?.body)),
              selectedSkills: [],
              events: [],
              createdAt: "2026-06-27T00:00:00.000Z",
              updatedAt: "2026-06-27T00:00:00.000Z"
            }
          })
        } as Response)
      });
      if (agentRunsResponse) return agentRunsResponse;

      return {
        ok: true,
        status: 200,
        json: async () => ({ agents: [] })
      } as Response;
    });
    useVdtStudioStore.setState({
      project,
      workspace: {
        ...useVdtStudioStore.getState().workspace,
        activeProjectId: storageProjectId,
        activeVdtId: vdtId
      },
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "byok",
        gatewayPresetId: "openai-default",
        byokProtocol: "openai",
        useMockProvider: false,
        apiKey: "test-key",
        model: "gpt-test"
      },
      brief: {
        rootKpi: "Ore shipped by dump trucks",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/month",
        timePeriod: "month",
        goal: "Extend the model",
        levelOfDetail: "medium"
      }
    });

    await useVdtStudioStore.getState().startAgentRun(prompt);

    const body = parseAgentStartBody(fetchMock) as ReturnType<typeof parseAgentStartBody> & {
      workspace?: { projectId?: string; vdtId?: string };
    };
    expect(body.mode).toBe("continue_project");
    expect(body.input?.prompt).toBe(prompt);
    expect(body.input?.project?.id).toBe("project_ore_shipped_by_dump_trucks");
    expect(body.workspace?.projectId).toBe(storageProjectId);
    expect(body.workspace?.projectId).not.toBe(project.id);
    expect(body.workspace?.vdtId).toBe(vdtId);
  });

  it("resumePersistedAgentRun clears stale ids when backend run 404s", async () => {
    const runId = "agent-run-missing";
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/agent/runs/${runId}`)) {
        return {
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ error: { message: "Agent run was not found." } })
        } as Response;
      }
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: runId,
      generateActivity: {
        runId,
        status: "running",
        phase: "waiting_provider",
        phaseStartedAt: "2026-06-27T00:00:00.000Z",
        startedAt: "2026-06-27T00:00:00.000Z",
        updatedAt: "2026-06-27T00:00:00.000Z",
        providerId: "openai_compatible",
        providerLabel: "OpenAI",
        appMode: "development_web",
        canCancel: true,
        cancelRequested: false
      }
    });

    await useVdtStudioStore.getState().resumePersistedAgentRun();

    const state = useVdtStudioStore.getState();
    expect(state.activeAgentRunId).toBeUndefined();
    expect(state.generateActivity).toBeUndefined();
    expect(state.agentError).toBeUndefined();
    expect(state.aiError).toBeUndefined();
  });

  it("connectAgentEvents clears stale ids when refresh fetch 404s", async () => {
    const runId = "agent-run-sse-missing";
    let agentEventHandler: ((event: MessageEvent) => void) | undefined;
    vi.stubGlobal("EventSource", class {
      addEventListener(type: string, handler: (event: MessageEvent) => void) {
        if (type === "agent_event") {
          agentEventHandler = handler;
        }
        if (type === "open") {
          handler({} as MessageEvent);
        }
      }
      close() {}
    });

    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/api/agent/runs/${runId}`)) {
        return {
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ error: { message: "Agent run was not found." } })
        } as Response;
      }
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: runId,
      agentRun: runtimeSnapshotFixture({ runId, status: "running", completedAt: undefined }) as VdtAgentRunSnapshot,
      generateActivity: {
        runId,
        status: "running",
        phase: "waiting_provider",
        phaseStartedAt: "2026-06-27T00:00:00.000Z",
        startedAt: "2026-06-27T00:00:00.000Z",
        updatedAt: "2026-06-27T00:00:00.000Z",
        providerId: "openai_compatible",
        providerLabel: "OpenAI",
        appMode: "development_web",
        canCancel: true,
        cancelRequested: false
      }
    });

    useVdtStudioStore.getState().connectAgentEvents(runId);
    agentEventHandler?.({
      data: JSON.stringify({
        id: `${runId}:evt:error`,
        runId,
        seq: 1,
        type: "error",
        phase: "reporting",
        title: "Run failed",
        message: "Run failed",
        timestamp: "2026-06-27T00:00:01.000Z"
      })
    } as MessageEvent);

    await vi.waitFor(() => {
      expect(useVdtStudioStore.getState().activeAgentRunId).toBeUndefined();
    });
    expect(useVdtStudioStore.getState().generateActivity).toBeUndefined();
    expect(useVdtStudioStore.getState().agentError).toBeUndefined();
  });

  it("startAgentRun blocks when activeVdtId is set without activeProjectId", async () => {
    const vdtId = "vdt_orphan_001";
    const fetchMock = mockAgentStartFetch("agent-run-blocked");
    const project = {
      ...cloneProject(productionVolumeProject),
      id: "project_ore_shipped_by_dump_trucks"
    };
    useVdtStudioStore.setState({
      project,
      workspace: {
        ...useVdtStudioStore.getState().workspace,
        activeVdtId: vdtId,
        activeProjectId: undefined
      },
      executionSettings: byokExecutionSettings(),
      brief: {
        rootKpi: "Ore shipped by dump trucks",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/month",
        timePeriod: "month",
        goal: "Extend the model",
        levelOfDetail: "medium"
      }
    });

    const started = await useVdtStudioStore.getState().startAgentRun("Extend the model");

    expect(started).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/agent/runs"))).toBe(false);
    expect(useVdtStudioStore.getState().agentError).toMatch(/workspace project/i);
    expect(useVdtStudioStore.getState().isGenerating).toBe(false);
  });

  it.each(["calendar_time", "unplanned_downtime", "deleted-kpi"])("new chat captures the current valid selection %s for an open VDT", async (selectedNodeId) => {
    mockAgentStartFetch("agent-run-selected-kpi");
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      selectedNodeId,
      workspace: { ...useVdtStudioStore.getState().workspace, activeProjectId: "selected-kpi-project", activeVdtId: "selected-kpi-vdt" },
      executionSettings: byokExecutionSettings()
    });

    expect(await useVdtStudioStore.getState().startAgentRun("Explain this KPI.")).toBe(true);
    const body = parseAgentStartBody(vi.mocked(fetch));
    expect(body.mode).toBe("continue_project");
    expect(body.input?.project).toMatchObject({ id: productionVolumeProject.id });
    expect(body.input).toMatchObject({ prompt: "Explain this KPI." });
    expect((body.input as { selectedNodeId?: string }).selectedNodeId).toBe(selectedNodeId === "deleted-kpi" ? undefined : selectedNodeId);
  });

  it("forwards Automatic as an explicit opt-in with the original chat request", async () => {
    mockAgentStartFetch("agent-run-automatic-outcome");
    useVdtStudioStore.setState({ executionSettings: byokExecutionSettings() });
    const prompt = "Построй дерево, замеры будут позже.";
    expect(await useVdtStudioStore.getState().startAgentRun(prompt, { outcomeSelection: "automatic" })).toBe(true);
    const body = parseAgentStartBody(vi.mocked(fetch));
    expect(body.outcomeSelection).toBe("automatic");
    expect(body.outcome).toBeUndefined();
    expect(body.input?.prompt).toBe(prompt);
  });

  it("clears only the current tree's chat KPI context and restores it on a deliberate selection", () => {
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject), selectedNodeId: "calendar_time",
      workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: "context-tree-a" }
    });
    useVdtStudioStore.getState().clearAgentKpiContext();
    expect(useVdtStudioStore.getState().selectedNodeId).toBe("calendar_time");
    expect(selectedNodeForAgentChat(useVdtStudioStore.getState())).toBeUndefined();
    useVdtStudioStore.setState({ aiError: "Unrelated update" });
    expect(selectedNodeForAgentChat(useVdtStudioStore.getState())).toBeUndefined();
    useVdtStudioStore.setState({ workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: "context-tree-b" } });
    expect(selectedNodeForAgentChat(useVdtStudioStore.getState())?.id).toBe("calendar_time");
    useVdtStudioStore.setState({ workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: "context-tree-a" } });
    expect(selectedNodeForAgentChat(useVdtStudioStore.getState())).toBeUndefined();
    useVdtStudioStore.getState().selectNode("calendar_time");
    expect(selectedNodeForAgentChat(useVdtStudioStore.getState())?.id).toBe("calendar_time");
  });

  it.each(["dismissed", "explicit_null"])("starts a whole-tree chat without restoring the inspector selection: %s", async (scope) => {
    mockAgentStartFetch("agent-run-whole-tree");
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject), selectedNodeId: "calendar_time",
      workspace: { ...useVdtStudioStore.getState().workspace, activeProjectId: "context-project", activeVdtId: "context-tree" },
      executionSettings: byokExecutionSettings()
    });
    if (scope === "dismissed") useVdtStudioStore.getState().clearAgentKpiContext();
    expect(await useVdtStudioStore.getState().startAgentRun("Review the whole model.", scope === "explicit_null" ? { selectedNodeId: null } : undefined)).toBe(true);
    const body = parseAgentStartBody(vi.mocked(fetch));
    expect(body.mode).toBe("continue_project");
    expect(body.input?.project).toMatchObject({ id: productionVolumeProject.id });
    expect(body.input).not.toHaveProperty("selectedNodeId");
    expect(useVdtStudioStore.getState().selectedNodeId).toBe("calendar_time");
  });

  it("startAgentRun with empty graph uses generate_vdt without input.project", async () => {
    mockAgentStartFetch("agent-run-generate-empty");
    useVdtStudioStore.setState({
      project: emptyGraphProject(),
      workspace: {
        ...useVdtStudioStore.getState().workspace,
        activeVdtId: undefined
      },
      executionSettings: byokExecutionSettings(),
      brief: {
        rootKpi: "New KPI",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/month",
        timePeriod: "month",
        goal: "Start fresh",
        levelOfDetail: "medium"
      }
    });

    await useVdtStudioStore.getState().startAgentRun("Build from scratch");

    const body = parseAgentStartBody(vi.mocked(fetch));
    expect(body.mode).toBe("generate_vdt");
    expect(body.input?.project).toBeUndefined();
    expect(body.input).not.toHaveProperty("selectedNodeId");
    expect(body.workspace?.vdtId).toBeUndefined();
  });

  it("startAgentRun with nodes but no activeVdtId uses generate_vdt without input.project", async () => {
    mockAgentStartFetch("agent-run-generate-no-vdt");
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      executionSettings: byokExecutionSettings(),
      brief: {
        rootKpi: "Production Volume",
        industry: "Mining",
        businessContext: "",
        unit: "tonnes/month",
        timePeriod: "month",
        goal: "Extend the model",
        levelOfDetail: "medium"
      }
    });

    await useVdtStudioStore.getState().startAgentRun("Add a driver");

    const body = parseAgentStartBody(vi.mocked(fetch));
    expect(body.mode).toBe("generate_vdt");
    expect(body.input?.project).toBeUndefined();
    expect(body.workspace?.vdtId).toBeUndefined();
  });

  describe("shouldContinueOpenVdt", () => {
    it("returns true only when activeVdtId and nodes are both present", () => {
      const project = cloneProject(productionVolumeProject);
      expect(shouldContinueOpenVdt({
        project,
        workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: "vdt_001" }
      })).toBe(true);
    });

    it("returns false when activeVdtId is set but graph is empty", () => {
      expect(shouldContinueOpenVdt({
        project: emptyGraphProject(),
        workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: "vdt_001" }
      })).toBe(false);
    });

    it("returns false when graph has nodes but activeVdtId is missing", () => {
      expect(shouldContinueOpenVdt({
        project: cloneProject(productionVolumeProject),
        workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: undefined }
      })).toBe(false);
    });

    it("returns false when neither activeVdtId nor nodes are present", () => {
      expect(shouldContinueOpenVdt({
        project: emptyGraphProject(),
        workspace: { ...useVdtStudioStore.getState().workspace, activeVdtId: undefined }
      })).toBe(false);
    });
  });

  it.each(["calendar_time", null])("sendAgentInstruction preserves research mode and explicit KPI scope %s", async (selectedNodeId) => {
    const runId = "agent-run-research-mode";
    let capturedMessageBody: unknown;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/agent/runs/${runId}/messages`)) {
        capturedMessageBody = JSON.parse(String(init?.body));
        return jsonResponse({
          ok: true,
          snapshot: runtimeSnapshotFixture({
            runId,
            status: "running",
            phase: "planning_decomposition",
            completedAt: undefined,
            chatMessages: []
          })
        });
      }
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: runId,
      agentRun: runtimeSnapshotFixture({
        runId,
        status: "running",
        phase: "planning_decomposition",
        completedAt: undefined
      }) as VdtAgentRunSnapshot
    });

    const accepted = await useVdtStudioStore.getState().sendAgentInstruction(
      "Continue without web research.",
      selectedNodeId,
      "off"
    );

    expect(accepted).toBe(true);
    expect(capturedMessageBody).toMatchObject({
      type: "user_instruction",
      text: "Continue without web research.",
      selectedNodeId,
      researchMode: "off"
    });
  });

  it("fences a paused API run after a local switch and resumes only with its pinned selection", async () => {
    const runId = "agent-run-api-before-switch";
    const paused = runtimeSnapshotFixture({
      runId,
      status: "needs_user_input",
      completedAt: undefined,
      executionSummary: {
        executionMode: "api_keys",
        executionProfile: "model_agent",
        backendId: "openai_compatible",
        modelId: "gpt-test"
      }
    }) as VdtAgentRunSnapshot;
    vi.mocked(fetch).mockClear().mockResolvedValue(jsonResponse({ ok: true, snapshot: paused }));
    useVdtStudioStore.setState({ agentRun: paused, activeAgentRunId: runId, executionSettings: byokExecutionSettings() });

    useVdtStudioStore.getState().setExecutionCategory("local_models");
    expect(await useVdtStudioStore.getState().sendAgentInstruction("Use the latest production figures")).toBe(false);
    await useVdtStudioStore.getState().sendAgentAnswers({ scope: "delivered tonnes" });
    await useVdtStudioStore.getState().sendAgentApproval(true, undefined, "proposal_1");
    await useVdtStudioStore.getState().continueAgentRun();
    expect(fetch).not.toHaveBeenCalled();
    expect(useVdtStudioStore.getState().agentError).toContain("Execution settings changed");
    expect(useVdtStudioStore.getState().activeAgentRunId).toBe(runId);

    useVdtStudioStore.getState().setExecutionCategory("byok");
    await useVdtStudioStore.getState().sendAgentAnswers({ scope: "delivered tonnes" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe(`/api/agent/runs/${runId}/messages`);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      type: "user_answer",
      expectedExecutionMode: "api_keys",
      answers: { scope: "delivered tonnes" }
    });
  });

  function pendingQuestion(kind: "text" | "number" = "text", overrides: Partial<VdtAgentRunSnapshot> = {}) {
    const question = { id: "current", question: "Which value?", reason: "Set the input.", required: true, answerKind: kind };
    const run = runtimeSnapshotFixture({
      runId: "typed-answer", status: "needs_user_input", pendingQuestions: [question], completedAt: undefined, ...overrides
    }) as VdtAgentRunSnapshot;
    useVdtStudioStore.setState({
      agentRun: run, activeAgentRunId: run.runId, isGenerating: true,
      generateActivity: {
        runId: run.runId, status: "needs_user_input", phase: "waiting_provider", phaseStartedAt: run.updatedAt,
        startedAt: run.createdAt, updatedAt: run.updatedAt, providerId: "openai_compatible", providerLabel: "Test",
        appMode: "development_web", canCancel: true, cancelRequested: false, runtimeAgentRun: run
      }
    });
    return run;
  }

  it.each([["text", "примени второй", "примени второй"], ["number", "0", 0], ["number", "-1,25", -1.25]] as const)(
    "routes typed %s reply %s through the live question and sends only the answer", async (kind, text, answer) => {
      const run = pendingQuestion(kind);
      const fetcher = vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: {
        ...run, status: "running", pendingQuestions: undefined
      } }));
      const send = useVdtStudioStore.getState().sendAgentInstruction;
      const first = send(text, "not-part-of-an-answer", "off");
      await expect(send(text)).resolves.toBe(false);
      await expect(first).resolves.toBe(true);
      expect(fetcher).toHaveBeenCalledTimes(1);
      const [url, init] = fetcher.mock.calls[0]!;
      expect(url).toBe("/api/agent/runs/typed-answer/messages");
      expect(JSON.parse(String(init?.body))).toEqual({
        type: "user_answer", structuredAnswers: [{ questionId: "current", fields: { answer } }], researchMode: "off"
      });
    });

  it("leaves a failed typed answer available for retry and refuses ambiguous values", async () => {
    const run = pendingQuestion("number");
    const fetcher = vi.mocked(fetch).mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: { ...run, status: "running", pendingQuestions: undefined } }));
    const send = useVdtStudioStore.getState().sendAgentInstruction;
    for (const invalid of ["", " ", "1,2.3", "later"]) await expect(send(invalid)).resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    await expect(send("2,7")).resolves.toBe(false);
    expect(useVdtStudioStore.getState().generateActivity?.status).toBe("needs_user_input");
    await expect(send("2,7")).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]![1]!.body).toBe(fetcher.mock.calls[1]![1]!.body);
  });

  it("never routes free text, including assent, as approval or an instruction during review", async () => {
    const run = pendingQuestion("text", { status: "waiting_approval", pendingQuestions: undefined });
    const fetcher = vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ ok: true, snapshot: { ...run, status: "running" } }));
    const state = useVdtStudioStore.getState();
    await expect(state.sendAgentInstruction("Approve")).resolves.toBe(false);
    await expect(state.sendAgentInstruction("примени второй")).resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    await state.sendAgentApproval(true, ["change"], "proposal", undefined, "off");
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toEqual({
      type: "approval", approved: true, selectedChangeIds: ["change"], proposalId: "proposal", researchMode: "off"
    });
  });

  it("does not send an answer to another tree or guess which of several questions to answer", async () => {
    const run = pendingQuestion();
    pendingQuestion("text", { pendingQuestions: [run.pendingQuestions![0]!, { ...run.pendingQuestions![0]!, id: "other" }] });
    const send = useVdtStudioStore.getState().sendAgentInstruction;
    await expect(send("Use the first")).resolves.toBe(false);
    pendingQuestion("text", { request: { ...run.request, workspace: { projectId: "old-project", vdtId: "old-tree" } } });
    await expect(send("Use the first")).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends structured answers from restored activity and marks the pending delivery immediately", async () => {
    const fetchMock = vi.mocked(fetch);
    let capturedMessageBody: unknown;
    let resolveMessage: ((response: Response) => void) | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/agent/runs/agent-run-restored/messages")) {
        capturedMessageBody = JSON.parse(String(init?.body));
        return await new Promise<Response>((resolve) => {
          resolveMessage = resolve;
        });
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ agents: [] })
      } as Response;
    });

    useVdtStudioStore.setState({
      activeAgentRunId: undefined,
      agentRun: undefined,
      generateActivity: {
        runId: "agent-run-restored",
        status: "needs_user_input",
        phase: "waiting_provider",
        phaseStartedAt: "2026-06-27T00:00:00.000Z",
        startedAt: "2026-06-27T00:00:00.000Z",
        updatedAt: "2026-06-27T00:00:00.000Z",
        providerId: "openai_compatible",
        providerLabel: "OpenAI",
        appMode: "development_web",
        canCancel: true,
        cancelRequested: false,
        publicStatus: {
          phase: "waiting_user",
          message: "Waiting for your answer.",
          updatedAt: "2026-06-27T00:00:00.000Z"
        }
      }
    });

    const sendPromise = useVdtStudioStore.getState().sendAgentAnswers([
      {
        questionId: "fleet_in_scope",
        fields: {
          excavator_count: 5,
          haul_truck_count: 10
        }
      }
    ]);

    expect(capturedMessageBody).toMatchObject({
      type: "user_answer",
      structuredAnswers: [
        {
          questionId: "fleet_in_scope",
          fields: {
            excavator_count: 5,
            haul_truck_count: 10
          }
        }
      ]
    });
    expect(useVdtStudioStore.getState().activeAgentRunId).toBe("agent-run-restored");
    expect(useVdtStudioStore.getState().generateActivity?.status).toBe("running");
    expect(useVdtStudioStore.getState().generateActivity?.publicStatus?.message).toBe("Sending your answer…");

    resolveMessage?.({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        snapshot: {
          runId: "agent-run-restored",
          status: "running",
          phase: "planning_decomposition",
          request: {
            mode: "generate_vdt",
            input: {
              prompt: "Build an excavation model.",
              rootKpi: "Excavation"
            },
            providerId: "openai_compatible"
          },
          selectedSkills: [],
          events: [],
          chatMessages: [],
          publicStatus: {
            phase: "planning_model",
            message: "Reading your answer...",
            updatedAt: "2026-06-27T00:00:01.000Z"
          },
          visibleContext: {
            threadId: "agent-run-restored",
            visibleTitle: "Excavation",
            visibleMessages: []
          },
          createdAt: "2026-06-27T00:00:00.000Z",
          updatedAt: "2026-06-27T00:00:01.000Z"
        }
      })
    } as Response);
    await sendPromise;

    expect(useVdtStudioStore.getState().generateActivity?.status).toBe("running");
    expect(useVdtStudioStore.getState().agentRun?.runId).toBe("agent-run-restored");
  });

  it("sends mutation approval messages from the active agent run", async () => {
    const fetchMock = vi.mocked(fetch);
    let capturedMessageBody: unknown;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/agent/runs/agent-run-approval/messages")) {
        capturedMessageBody = JSON.parse(String(init?.body));
        return jsonResponse({
          ok: true,
          snapshot: runtimeSnapshotFixture({
            runId: "agent-run-approval",
            status: "running",
            phase: "building_graph",
            completedAt: undefined
          })
        });
      }
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: "agent-run-approval",
      generateActivity: {
        runId: "agent-run-approval",
        status: "running",
        phase: "waiting_provider",
        phaseStartedAt: "2026-06-27T00:00:00.000Z",
        startedAt: "2026-06-27T00:00:00.000Z",
        updatedAt: "2026-06-27T00:00:00.000Z",
        providerId: "mock",
        providerLabel: "Mock",
        appMode: "development_web",
        canCancel: true,
        cancelRequested: false
      }
    });

    await useVdtStudioStore.getState().sendAgentApproval(
      true,
      ["add_working_time"],
      "agent-run-approval:mutation:1"
    );

    expect(capturedMessageBody).toEqual({
      type: "approval",
      approved: true,
      proposalId: "agent-run-approval:mutation:1",
      selectedChangeIds: ["add_working_time"]
    });
    expect(useVdtStudioStore.getState().agentRun?.runId).toBe("agent-run-approval");
  });

  it("toggleChangeSelection updates selected change entry ids", () => {
    const changeSet = mockDeepenChangeSet();
    useVdtStudioStore.setState({
      pendingChangeSet: changeSet,
      changeSetSelection: new Set(["add_equipment_failure_downtime", "add_process_interruption_downtime"])
    });

    useVdtStudioStore.getState().toggleChangeSelection("add_equipment_failure_downtime");

    expect(useVdtStudioStore.getState().changeSetSelection).toEqual(
      new Set(["add_process_interruption_downtime"])
    );

    useVdtStudioStore.getState().toggleChangeSelection("add_equipment_failure_downtime");

    expect(useVdtStudioStore.getState().changeSetSelection).toEqual(
      new Set(["add_process_interruption_downtime", "add_equipment_failure_downtime"])
    );
  });

  it("applyPendingChangeSet appends a version snapshot and applies the coherent incoming formula layer", () => {
    const changeSet = mockDeepenChangeSet();
    useVdtStudioStore.setState({
      pendingChangeSet: changeSet,
      changeSetSelection: new Set([...changeSet.additions, ...changeSet.updates, ...changeSet.edgeChanges].map(row => row.id))
    });

    const initialVersionCount = useVdtStudioStore.getState().project.versions.length;
    const initialNodeCount = useVdtStudioStore.getState().project.graph.nodes.length;

    useVdtStudioStore.getState().applyPendingChangeSet();

    const state = useVdtStudioStore.getState();
    expect(state.pendingChangeSet).toBeUndefined();
    expect(state.changeSetSelection.size).toBe(0);
    expect(state.project.versions.length).toBe(initialVersionCount + 1);
    expect(state.project.versions.at(-1)?.name).toBe("Before adding drivers");
    expect(state.project.versions.at(-1)?.taskType).toBe("deepen_node");
    expect(state.project.graph.nodes.length).toBe(initialNodeCount + 2);
    expect(state.project.graph.nodes.map((node) => node.id)).toContain("equipment_failure_downtime");
    expect(state.project.graph.nodes.map((node) => node.id)).toContain("process_interruption_downtime");
    expect(state.project.graph.nodes.find(node => node.id === "unplanned_downtime")).toMatchObject({ type: "calculated", formula: "equipment_failure_downtime + process_interruption_downtime" });
  });

  it("discardPendingChangeSet clears pending change-set state", () => {
    useVdtStudioStore.setState({
      pendingChangeSet: mockDeepenChangeSet(),
      changeSetSelection: new Set(["add_equipment_failure_downtime"]),
      aiActionError: "stale error"
    });

    useVdtStudioStore.getState().discardPendingChangeSet();

    const state = useVdtStudioStore.getState();
    expect(state.pendingChangeSet).toBeUndefined();
    expect(state.changeSetSelection.size).toBe(0);
    expect(state.aiActionError).toBeUndefined();
  });

  it("addManualIncomingKpi creates an editable incoming KPI under the selected node", () => {
    const initialNodeCount = useVdtStudioStore.getState().project.graph.nodes.length;

    useVdtStudioStore.getState().addManualIncomingKpi("calendar_time");

    const state = useVdtStudioStore.getState();
    const parent = state.project.graph.nodes.find((node) => node.id === "calendar_time");
    const added = state.project.graph.nodes.find((node) => node.id === parent?.formula);
    const edge = state.project.graph.edges.find((candidate) => candidate.targetNodeId === added?.id);

    expect(state.project.graph.nodes.length).toBe(initialNodeCount + 1);
    expect(parent).toMatchObject({
      type: "calculated",
      status: "edited"
    });
    expect(added).toMatchObject({
      name: "New incoming KPI",
      type: "input",
      status: "edited",
      unit: "hours/month",
      aiGenerated: false
    });
    expect(edge).toMatchObject({
      sourceNodeId: "calendar_time",
      targetNodeId: added?.id,
      relation: "formula_dependency",
      aiGenerated: false
    });
    expect(state.selectedNodeId).toBe(added?.id);
    expect(state.selectedPanelTab).toBe("properties");
  });

  it("requestIncomingKpisWithAi posts a structured single-level action without a chat instruction", async () => {
    const runId = "agent-run-incoming-kpis";
    let capturedMessageBody: unknown;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/agent/runs/${runId}/messages`)) {
        capturedMessageBody = JSON.parse(String(init?.body));
        return jsonResponse({
          ok: true,
          snapshot: runtimeSnapshotFixture({
            runId,
            status: "running",
            phase: "building_graph",
            completedAt: undefined,
            chatMessages: []
          })
        });
      }
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: runId,
      agentRun: runtimeSnapshotFixture({
        runId,
        status: "running",
        phase: "building_graph",
        completedAt: undefined
      }) as VdtAgentRunSnapshot,
      generateActivity: {
        runId,
        status: "running",
        phase: "waiting_provider",
        phaseStartedAt: "2026-06-27T00:00:00.000Z",
        startedAt: "2026-06-27T00:00:00.000Z",
        updatedAt: "2026-06-27T00:00:00.000Z",
        providerId: "mock",
        providerLabel: "Mock",
        appMode: "development_web",
        canCancel: true,
        cancelRequested: false
      }
    });

    const accepted = await useVdtStudioStore.getState().requestIncomingKpisWithAi("calendar_time");

    expect(accepted).toBe(true);
    expect(capturedMessageBody).toEqual({
      type: "deepen_node",
      selectedNodeId: "calendar_time"
    });
    expect(useVdtStudioStore.getState().agentRun?.chatMessages).toEqual([]);
    expect(useVdtStudioStore.getState().selectedNodeId).toBe("calendar_time");
  });

  it("requestIncomingKpisWithAi starts a project-aware agent chat when no active run can continue", async () => {
    const fetchMock = vi.mocked(fetch);
    let capturedStartBody: Record<string, unknown> | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        onPost: (postInit) => {
          capturedStartBody = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-continue-project",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-continue-project",
              status: "running",
              phase: "building_graph",
              completedAt: undefined,
              request: capturedStartBody
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;
      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      activeAgentRunId: undefined,
      agentRun: undefined,
      generateActivity: undefined,
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "byok",
        gatewayPresetId: "openai-default",
        apiKey: "test-api-key"
      }
    });

    const accepted = await useVdtStudioStore.getState().requestIncomingKpisWithAi("calendar_time");

    const input = capturedStartBody?.input as { project?: { id?: string }; selectedNodeId?: string; prompt?: string };
    expect(accepted).toBe(true);
    expect(capturedStartBody).toMatchObject({
      mode: "deepen_node"
    });
    expect(input.selectedNodeId).toBe("calendar_time");
    expect(input.project?.id).toBe(productionVolumeProject.id);
    expect(input.prompt).toBeUndefined();
  });

  it("restoreVersionSnapshot reverts graph and discards pending change set", () => {
    const changeSet = mockDeepenChangeSet();
    const initialNodeCount = useVdtStudioStore.getState().project.graph.nodes.length;

    useVdtStudioStore.setState({
      pendingChangeSet: changeSet,
      changeSetSelection: new Set([...changeSet.additions, ...changeSet.updates, ...changeSet.edgeChanges].map(row => row.id))
    });
    useVdtStudioStore.getState().applyPendingChangeSet();

    const versionId = useVdtStudioStore.getState().project.versions.at(-1)!.id;
    expect(useVdtStudioStore.getState().project.graph.nodes.length).toBe(initialNodeCount + 2);

    useVdtStudioStore.setState({
      pendingChangeSet: changeSet,
      changeSetSelection: new Set(["add_equipment_failure_downtime"]),
      aiActionError: "stale preview"
    });

    useVdtStudioStore.getState().restoreVersionSnapshot(versionId);

    const state = useVdtStudioStore.getState();
    expect(state.pendingChangeSet).toBeUndefined();
    expect(state.changeSetSelection.size).toBe(0);
    expect(state.aiActionError).toBeUndefined();
    expect(state.project.graph.nodes.length).toBe(initialNodeCount);
    expect(state.project.graph.nodes.map((node) => node.id)).not.toContain("equipment_failure_downtime");
  });

});

describe("vdt-store cli rescan", () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ agents: [] })
      })
    );
    useVdtStudioStore.setState({
      cliDetectionAgents: undefined,
      removedCliAgentIds: [],
      isTestingCliByAgent: {},
      cliTestStatusByAgent: {},
      cliDetectionError: undefined,
      isRescanningClis: false,
      rescanningCliId: undefined,
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "local_cli",
        selectedCliAgentId: "claude",
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        command: "claude"
      },
      providerConfig: {
        localRunnerPresetId: "custom_cli_json",
        runnerUrl: "http://127.0.0.1:8765",
        runnerProviderId: "cli_stub",
        command: "claude",
        timeoutSec: 60
      },
      providerId: "local_runner",
      runnerPairingToken: "test-session-token"
    });
  });

  it("removes a selected subscription persistently, resets its memory override and shows a safe ready fallback", async () => {
    useVdtStudioStore.setState({
      cliDetectionAgents: [
        { id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" },
        { id: "codex", installed: true, alias: "codex", executable: "/bin/codex", version: "1", status: "ready" }
      ],
      cliModelByAgent: { codex: { source: "custom", customModel: "codex-test-model" } },
      executionSettings: {
        ...useVdtStudioStore.getState().executionSettings,
        memoryModelMode: "selected_cli", memoryCliAgentId: "claude"
      }
    });
    useVdtStudioStore.getState().removeCliAgent("claude");
    expect(useVdtStudioStore.getState()).toMatchObject({
      removedCliAgentIds: ["claude"],
      executionSettings: { selectedCliAgentId: "codex", memoryModelMode: "same_as_chat", cliModelSelection: { customModel: "codex-test-model" } }
    });
    const persisted = JSON.parse(localStorageMock.getItem("vdt-studio-state")!).state;
    expect(persisted.removedCliAgentIds).toEqual(["claude"]);
    await useVdtStudioStore.persist.rehydrate();
    expect(useVdtStudioStore.getState().removedCliAgentIds).toEqual(["claude"]);
    expect(useVdtStudioStore.getState().executionSettings.memoryCliAgentId).toBeUndefined();
  });

  it("keeps the final removed provider unselected through rescans and reload, with explicit restoration", async () => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude] });
    useVdtStudioStore.getState().removeCliAgent("claude");
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
    expect(useVdtStudioStore.getState().executionSettings.command).toBeUndefined();
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ agents: [claude] }) } as Response);
    await useVdtStudioStore.getState().rescanClis();
    await useVdtStudioStore.persist.rehydrate();
    expect(useVdtStudioStore.getState().removedCliAgentIds).toEqual(["claude"]);
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
    useVdtStudioStore.getState().setSelectedCliAgentId("claude");
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
    useVdtStudioStore.getState().restoreCliAgent("claude");
    useVdtStudioStore.getState().setSelectedCliAgentId("claude");
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBe("claude");
    expect(useVdtStudioStore.getState().removedCliAgentIds).toEqual([]);
  });

  it("deduplicates a pending rescan and does not reselect a provider removed during detection", async () => {
    let resolveScan!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => { resolveScan = resolve; }));
    const first = useVdtStudioStore.getState().rescanClis();
    const duplicate = useVdtStudioStore.getState().rescanClis();
    expect(fetch).toHaveBeenCalledOnce();
    useVdtStudioStore.getState().removeCliAgent("claude");
    resolveScan({ ok: true, json: async () => ({ agents: [{ id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" }] }) } as Response);
    await Promise.all([first, duplicate]);
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
    expect(useVdtStudioStore.getState().removedCliAgentIds).toEqual(["claude"]);
  });

  it("shows received providers before the full scan ends and preserves them after an interrupted scan", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    vi.mocked(fetch).mockResolvedValueOnce(new Response(body, {
      headers: { "content-type": "application/x-ndjson" }
    }));
    const scan = useVdtStudioStore.getState().rescanClis();
    const cursor = { id: "cursor-agent", installed: true, executable: "/bin/agent", alias: "agent", version: "1", status: "ready" };
    stream.enqueue(new TextEncoder().encode(JSON.stringify({ agents: [cursor], modelsByAgent: { "cursor-agent": ["cursor-live"] } }) + "\n"));
    await vi.waitFor(() => expect(useVdtStudioStore.getState().cliDetectionAgents).toContainEqual(cursor));
    expect(useVdtStudioStore.getState().isRescanningClis).toBe(true);
    expect(useVdtStudioStore.getState().cliDiscoveredModelsByAgent["cursor-agent"]).toEqual(["cursor-live"]);
    stream.close();
    await scan;
    expect(useVdtStudioStore.getState()).toMatchObject({
      cliDetectionError: "Provider scan ended early. Try Rescan.", isRescanningClis: false,
      cliDetectionAgents: expect.arrayContaining([cursor])
    });
  });

  it("deduplicates pending tests and discards a late result after provider removal", async () => {
    let resolveTest!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => { resolveTest = resolve; }));
    useVdtStudioStore.setState({ cliDetectionAgents: [{ id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" }] });
    const first = useVdtStudioStore.getState().testCli("claude");
    await useVdtStudioStore.getState().testCli("claude");
    expect(fetch).toHaveBeenCalledOnce();
    useVdtStudioStore.getState().removeCliAgent("claude");
    resolveTest({ ok: true, json: async () => ({ ok: true }) } as Response);
    await first;
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.claude).toBeUndefined();
    expect(useVdtStudioStore.getState().isTestingCliByAgent.claude).toBe(false);
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
  });

  it("retries a failed access check without retaining the previous error", async () => {
    useVdtStudioStore.setState({ cliDetectionAgents: [{ id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" }] });
    vi.mocked(fetch).mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ ok: false, error: "CLI session unavailable" }) } as Response);
    await useVdtStudioStore.getState().testCli("claude");
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.claude?.kind).toBe("error");
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) } as Response);
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ agents: [{ id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" }] }) } as Response);
    await useVdtStudioStore.getState().testCli("claude");
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.claude).toEqual({ kind: "success", message: "Claude Code: CLI access verified. The provider reports an active session." });
  });

  it("invalidates ready access while testing and keeps rejected authentication fail-closed", async () => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude] });
    let finishTest!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => { finishTest = resolve; }));
    const run = useVdtStudioStore.getState().testCli("claude");
    let state = useVdtStudioStore.getState();
    expect(resolveSelectedCliReadiness(state.executionSettings, state.cliDetectionAgents)?.canExecute).toBe(false);
    finishTest({ ok: false, status: 401, json: async () => ({ ok: false, error: "AUTH_REQUIRED: provider sign-in required." }) } as Response);
    await run;
    state = useVdtStudioStore.getState();
    expect(state.cliDetectionAgents?.[0]?.status).toBe("error");
    expect(resolveSelectedCliReadiness(state.executionSettings, state.cliDetectionAgents)?.canExecute).toBe(false);
    expect(state.cliTestStatusByAgent.claude).toMatchObject({ kind: "error", message: "AUTH_REQUIRED: provider sign-in required." });
  });

  it.each(["authentication_required", "missing", "scan_error"])("does not report Test success when fresh verification is %s", async (outcome) => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude] });
    vi.mocked(fetch).mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true }) } as Response);
    vi.mocked(fetch).mockResolvedValueOnce(outcome === "scan_error"
      ? { ok: false, status: 503, json: async () => ({ error: "Runtime verification unavailable" }) } as Response
      : { ok: true, json: async () => ({ agents: outcome === "missing" ? [] : [{ ...claude, status: outcome }] }) } as Response);
    await useVdtStudioStore.getState().testCli("claude");
    const state = useVdtStudioStore.getState();
    expect(state.cliTestStatusByAgent.claude?.kind).not.toBe("success");
    expect(state.isTestingCliByAgent.claude).toBe(false);
    expect(resolveSelectedCliReadiness(state.executionSettings, state.cliDetectionAgents, { detectionError: state.cliDetectionError })?.canExecute).toBe(false);
  });

  it("awaits an overlapping full scan, preserves other providers, then requires a fresh targeted result", async () => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    const codex = { id: "codex" as const, installed: true, alias: "codex", executable: "/bin/codex", version: "1", status: "ready" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude, codex] });
    const scans: Array<(response: Response) => void> = [];
    vi.mocked(fetch).mockImplementation((input) => String(input).includes("detect-clis")
      ? new Promise((resolve) => { scans.push(resolve); })
      : Promise.resolve({ ok: true, json: async () => ({ ok: true }) } as Response));
    const fullScan = useVdtStudioStore.getState().rescanClis();
    const test = useVdtStudioStore.getState().testCli("claude");
    await vi.waitFor(() => expect(scans).toHaveLength(1));
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.claude).toBeUndefined();
    scans[0]!({ ok: true, json: async () => ({ agents: [claude, { ...codex, status: "rate_limited" }] }) } as Response);
    await fullScan;
    await vi.waitFor(() => expect(scans).toHaveLength(2));
    const pending = useVdtStudioStore.getState();
    expect(pending.isTestingCliByAgent.claude).toBe(true);
    expect(pending.cliTestStatusByAgent.claude).toBeUndefined();
    expect(pending.cliDetectionAgents?.find((agent) => agent.id === "codex")?.status).toBe("rate_limited");
    expect(resolveSelectedCliReadiness(pending.executionSettings, pending.cliDetectionAgents, { isScanning: pending.isRescanningClis })?.canExecute).toBe(false);
    scans[1]!({ ok: true, json: async () => ({ agents: [{ ...claude, status: "authentication_required" }] }) } as Response);
    await test;
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.claude?.kind).toBe("info");
    expect(useVdtStudioStore.getState().cliDetectionAgents?.find((agent) => agent.id === "claude")?.status).toBe("authentication_required");
  });

  it("ignores a late ready scan after Test rejects", async () => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude] });
    let finishScan!: (response: Response) => void;
    let finishTest!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation((input) => new Promise((resolve) => {
      if (String(input).includes("detect-clis")) finishScan = resolve;
      else finishTest = resolve;
    }));
    const test = useVdtStudioStore.getState().testCli("claude");
    const scan = useVdtStudioStore.getState().rescanClis();
    finishTest({ ok: false, status: 401, json: async () => ({ error: "AUTH_REQUIRED" }) } as Response);
    await test;
    finishScan({ ok: true, json: async () => ({ agents: [claude] }) } as Response);
    await scan;
    const state = useVdtStudioStore.getState();
    expect(state.cliDetectionAgents?.[0]?.status).toBe("error");
    expect(resolveSelectedCliReadiness(state.executionSettings, state.cliDetectionAgents)?.canExecute).toBe(false);
  });

  it("does not publish or reselect from a late Test result after remove and add back", async () => {
    useVdtStudioStore.setState({ cliDetectionAgents: [{ id: "claude", installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" }] });
    let finishTest!: (response: Response) => void;
    vi.mocked(fetch).mockImplementation(() => new Promise((resolve) => { finishTest = resolve; }));
    const test = useVdtStudioStore.getState().testCli("claude");
    useVdtStudioStore.getState().removeCliAgent("claude");
    useVdtStudioStore.getState().restoreCliAgent("claude");
    finishTest({ ok: true, json: async () => ({ ok: true }) } as Response);
    await test;
    const state = useVdtStudioStore.getState();
    expect(fetch).toHaveBeenCalledOnce();
    expect(state.executionSettings.selectedCliAgentId).toBeUndefined();
    expect(state.cliTestStatusByAgent.claude).toBeUndefined();
    expect(state.cliDetectionAgents?.[0]?.status).toBe("installed");
  });

  it("does not auto-select blocked remaining providers after removal, rescan or reload", async () => {
    const claude = { id: "claude" as const, installed: true, alias: "claude", executable: "/bin/claude", version: "1", status: "ready" as const };
    const codex = { id: "codex" as const, installed: true, alias: "codex", executable: "/bin/codex", version: "1", status: "authentication_required" as const };
    useVdtStudioStore.setState({ cliDetectionAgents: [claude, codex] });
    useVdtStudioStore.getState().removeCliAgent("claude");
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ agents: [claude, codex] }) } as Response);
    await useVdtStudioStore.getState().rescanClis();
    await useVdtStudioStore.persist.rehydrate();
    expect(useVdtStudioStore.getState().executionSettings.selectedCliAgentId).toBeUndefined();
  });

  it("sets empty detection agents on failed rescan instead of leaving undefined", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ error: "detection unavailable" })
      } as Response);

    await useVdtStudioStore.getState().rescanClis();

    const state = useVdtStudioStore.getState();
    expect(state.cliDetectionAgents).toEqual([]);
    expect(state.cliDetectionError).toBe("detection unavailable");
    expect(state.isRescanningClis).toBe(false);
  });

  it("updates selected command and legacy provider config after successful rescan", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
          agents: [
            {
              id: "claude",
              installed: true,
              executable: "/opt/homebrew/bin/claude",
              alias: "/opt/homebrew/bin/claude",
              version: "1.0.0"
            }
          ]
        })
      } as Response);

    await useVdtStudioStore.getState().rescanClis();

    const state = useVdtStudioStore.getState();
    expect(state.executionSettings.command).toBe("/opt/homebrew/bin/claude");
    expect(state.providerConfig.command).toBe("/opt/homebrew/bin/claude");
    expect(state.cliDetectionError).toBeUndefined();
  });

  it("stores enriched detection fields from the detect-clis API", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/usr/local/bin/agent",
            alias: "agent",
            version: "0.46.0",
            status: "ready",
            authSummary: "Cursor account is authenticated and ready.",
            diagnostics: []
          }
        ],
        modelsByAgent: { "cursor-agent": ["auto"] }
      })
    } as Response);

    await useVdtStudioStore.getState().rescanClis();

    const agent = useVdtStudioStore.getState().cliDetectionAgents?.find((entry) => entry.id === "cursor-agent");
    expect(agent?.status).toBe("ready");
    expect(agent?.authSummary).toMatch(/authenticated/i);
    expect(useVdtStudioStore.getState().cliDiscoveredModelsByAgent["cursor-agent"]).toEqual(["auto"]);
  });

  it("persists and hydrates the selected Codex model/effort pair, and clears effort on a new model", () => {
    useVdtStudioStore.getState().setSelectedCliAgentId("codex");
    useVdtStudioStore.getState().setCliModelForAgent("codex", { source: "custom", customModel: "model-a", reasoningEffort: "high" });
    const saved = JSON.parse(localStorageMock.getItem("vdt-studio-state")!).state;
    const hydrated = useVdtStudioStore.persist.getOptions().merge!(saved, {
      ...useVdtStudioStore.getState(), executionSettings: { ...DEFAULT_EXECUTION_SETTINGS }, cliModelByAgent: {}
    });
    expect(hydrated.executionSettings.cliModelSelection).toEqual({ source: "custom", customModel: "model-a", reasoningEffort: "high" });
    useVdtStudioStore.getState().setCliModelForAgent("codex", { source: "custom", customModel: "model-b" });
    expect(useVdtStudioStore.getState().executionSettings.cliModelSelection?.reasoningEffort).toBeUndefined();
  });

  it("stores live models returned by CLI detection", async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/usr/local/bin/cursor-agent",
            alias: "cursor-agent",
            version: "1.0.0"
          }
        ],
        modelsByAgent: { "cursor-agent": ["auto", "gpt-5.5-high"] }
      })
    } as Response);

    await useVdtStudioStore.getState().rescanClis();

    expect(useVdtStudioStore.getState().cliDiscoveredModelsByAgent["cursor-agent"]).toEqual([
      "auto",
      "gpt-5.5-high"
    ]);
  });

  it("posts a real Local CLI connection test to the managed development runtime", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/ai/dev-runtime")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true
          })
        } as Response;
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ agents: [{ id: "claude", installed: true, executable: "/bin/claude", alias: "claude", version: "1", status: "ready" }] })
      } as Response;
    });

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "claude",
          installed: true,
          executable: "/usr/local/bin/claude",
          alias: "/usr/local/bin/claude",
          version: "1.0.0"
        }
      ],
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "local_cli",
        selectedCliAgentId: "claude",
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        command: "/usr/local/bin/claude"
      },
    });

    await useVdtStudioStore.getState().testCli("claude");

    const testProviderCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/ai/dev-runtime"));
    expect(testProviderCall).toBeDefined();

    const [, requestInit] = testProviderCall!;
    const body = JSON.parse(String(requestInit?.body)) as {
      operation?: string;
      backendId?: string;
    };

    expect(body).toEqual({
      operation: "test",
      backendId: "claude_subscription"
    });
    expect(String(requestInit?.body)).not.toContain("pairingToken");

    const state = useVdtStudioStore.getState();
    expect(state.cliTestStatusByAgent.claude?.kind).toBe("success");
  });

  it("posts a real Local CLI connection test for codex without pairing", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/ai/dev-runtime")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true })
        } as Response;
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ agents: [{ id: "codex", installed: true, executable: "/bin/codex", alias: "codex", version: "1", status: "ready" }] })
      } as Response;
    });

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "codex",
          installed: true,
          executable: "/usr/local/bin/codex",
          alias: "/usr/local/bin/codex",
          version: "0.25.0",
          status: "ready",
          authSummary: "ChatGPT subscription is authenticated and ready."
        }
      ],
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "local_cli",
        selectedCliAgentId: "codex",
        command: "/usr/local/bin/codex"
      }
    });

    await useVdtStudioStore.getState().testCli("codex");

    const testProviderCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/api/ai/dev-runtime"));
    expect(testProviderCall).toBeDefined();

    const [, requestInit] = testProviderCall!;
    const body = JSON.parse(String(requestInit?.body)) as {
      operation?: string;
      backendId?: string;
    };

    expect(body.operation).toBe("test");
    expect(body.backendId).toBe("codex_subscription");
    expect(String(requestInit?.body)).not.toContain("pairingToken");
    expect(useVdtStudioStore.getState().cliTestStatusByAgent.codex?.kind).toBe("success");
  });

  it("starts Cursor Agent generation through the canonical agent run without standalone pairing", async () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "desktop");
    const fetchMock = vi.mocked(fetch);
    let capturedBody: Record<string, unknown> | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ externalBackendId: "cursor_subscription" }),
        onPost: (postInit) => {
          capturedBody = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-cursor",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-cursor",
              request: capturedBody
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;
      return jsonResponse({ agents: [] });
    });

    try {
      useVdtStudioStore.setState({
        runnerPairingToken: undefined,
        cliDetectionAgents: [
          {
            id: "cursor-agent",
            installed: true,
            executable: "/Users/aks/.local/bin/agent",
            alias: "agent",
            version: "2026.06.19",
            status: "ready",
            authSummary: "Cursor account is authenticated and ready."
          }
        ],
        executionSettings: {
          ...DEFAULT_EXECUTION_SETTINGS,
          executionMode: "local_cli",
          selectedCliAgentId: "cursor-agent",
          localRunnerPresetId: "custom_cli_json",
          runnerProviderId: "cli_stub",
          timeoutSec: 60,
          cliModelSelection: { source: "agent_default" }
        },
        providerId: "local_runner",
        providerConfig: {
          localRunnerPresetId: "custom_cli_json",
          runnerProviderId: "cli_stub",
          timeoutSec: 60
        }
      });

      await useVdtStudioStore.getState().generateWithAi();

      expect(capturedBody).toMatchObject({
        mode: "generate_vdt",
        executionBindingId: "cursor_subscription_session"
      });
      expect(capturedBody).not.toHaveProperty("providerId");
      expect(capturedBody).not.toHaveProperty("providerConfig");
      expect(JSON.stringify(capturedBody)).not.toContain("pairingToken");
      const state = useVdtStudioStore.getState();
      expect(state.aiError).toBeUndefined();
      expect(state.agentRun?.runId).toBe("agent-run-cursor");
      expect(state.isGenerating).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("fails closed for Codex CLI when no server-managed session adapter is registered", async () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "desktop");
    const fetchMock = vi.mocked(fetch);
    let capturedBody: Record<string, unknown> | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ empty: true }),
        onPost: (postInit) => {
          capturedBody = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-codex",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-codex",
              request: capturedBody
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;
      return jsonResponse({ agents: [] });
    });

    try {
      useVdtStudioStore.setState({
        runnerPairingToken: undefined,
        cliDetectionAgents: [
          {
            id: "codex",
            installed: true,
            executable: "/usr/local/bin/codex",
            alias: "codex",
            version: "0.128.0",
            status: "ready",
            authSummary: "ChatGPT subscription is authenticated and ready."
          }
        ],
        executionSettings: {
          ...DEFAULT_EXECUTION_SETTINGS,
          executionMode: "local_cli",
          selectedCliAgentId: "codex",
          localRunnerPresetId: "custom_cli_json",
          runnerProviderId: "cli_stub",
          timeoutSec: 60,
          cliModelSelection: { source: "agent_default" }
        },
        providerId: "local_runner",
        providerConfig: {
          localRunnerPresetId: "custom_cli_json",
          runnerProviderId: "cli_stub",
          timeoutSec: 60
        }
      });

      await useVdtStudioStore.getState().generateWithAi();

      expect(capturedBody).toBeUndefined();
      const state = useVdtStudioStore.getState();
      expect(state.aiError).toMatch(/no qualified server-managed Codex session binding is available/i);
      expect(state.agentRun).toBeUndefined();
      expect(state.isGenerating).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("shows a real CLI test error from the application API", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => ({ ok: false, error: "Claude Code authentication failed." })
    } as Response);

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "claude",
          installed: true,
          executable: "/usr/local/bin/claude",
          alias: "/usr/local/bin/claude",
          version: "1.0.0"
        }
      ]
    });

    await useVdtStudioStore.getState().testCli("claude");

    const state = useVdtStudioStore.getState();
    expect(state.cliTestStatusByAgent.claude?.kind).toBe("error");
    expect(state.cliTestStatusByAgent.claude?.message).toContain("authentication failed");
  });

  it("generateWithAi surfaces provider errors", async () => {
    const fetchMock = vi.mocked(fetch);
    const providerMessage = "Claude Code authentication failed.";

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "claude",
          installed: true,
          executable: "/usr/local/bin/claude",
          alias: "claude",
          version: "1.0.0",
          status: "ready"
        }
      ]
    });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ externalBackendId: "claude_subscription" }),
        onPost: () => jsonResponse({ ok: false, error: providerMessage }, 502)
      });
      if (agentRunsResponse) return agentRunsResponse;
      return jsonResponse({ agents: [] });
    });

    await useVdtStudioStore.getState().generateWithAi();

    const state = useVdtStudioStore.getState();
    expect(state.aiError).toContain(providerMessage);
    expect(state.isGenerating).toBe(false);

    const generateCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).endsWith("/api/agent/runs") && init?.method === "POST"
    );
    expect(generateCall).toBeDefined();
  });

});

describe("vdt-store generate activity", () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
          bindings: agentExecutionBindingsGetResponse({ backendId: "mock" }),
          onPost: () => jsonResponse({
            ok: true,
            runId: "agent-run-store-1",
            snapshot: runtimeSnapshotFixture()
          })
        });
        if (agentRunsResponse) return agentRunsResponse;
        return jsonResponse({ agents: [] });
      })
    );
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      selectedNodeId: productionVolumeProject.rootNodeId,
      activeScenarioId: productionVolumeProject.scenarios[0]?.id ?? "",
      isGenerating: false,
      generateActivity: undefined,
      aiError: undefined,
      providerId: "mock",
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        useMockProvider: true,
        gatewayPresetId: "mock"
      }
    });
  });

  it("tracks observable generate phases and marks the run ready", async () => {
    await useVdtStudioStore.getState().generateWithAi();

    const state = useVdtStudioStore.getState();
    expect(state.isGenerating).toBe(false);
    expect(state.aiError).toBeUndefined();
    expect(state.generateActivity).toMatchObject({
      status: "ready",
      phase: "ready",
      providerId: "mock",
      providerLabel: "Runtime not configured",
      backendId: "mock",
      canCancel: false
    });
    expect(state.generateActivity?.runId).toBeTruthy();
    expect(state.generateActivity?.completedAt).toBeTruthy();
    expect(state.generateActivity?.agentRun).toMatchObject({
      runId: "agent-run-store-1",
      selectedSkills: expect.arrayContaining([expect.objectContaining({ id: "mining.production_volume" })])
    });
    expect(state.generateActivity?.agentEvents?.map((event) => event.type)).toEqual(expect.arrayContaining([
      "classification",
      "final_report"
    ]));
    expect(state.generateActivity?.finalReport).toBe("Validation result: Graph validation passed.");
    expect(state.generateActivity?.summary).toBe("Validation result: Graph validation passed.");
  });

  it("keeps recovery_required as a cancellable paused run instead of a terminal error", () => {
    useVdtStudioStore.setState({
      generateActivity: undefined,
      activeAgentRunId: undefined,
      agentRun: undefined
    });
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId: "agent-run-recovery",
      status: "recovery_required",
      phase: "reporting",
      completedAt: undefined,
      retryableError: {
        code: "RECOVERY_REQUIRED",
        message: "Recover this run from the last durable checkpoint.",
        retryCount: 0,
        createdAt: "2026-06-24T10:00:05.000Z"
      },
      publicStatus: {
        phase: "retryable_error",
        message: "Recover this run from the last durable checkpoint.",
        updatedAt: "2026-06-24T10:00:05.000Z"
      }
    }) as VdtAgentRunSnapshot);

    const state = useVdtStudioStore.getState();
    expect(state.generateActivity).toMatchObject({
      status: "recovery_required",
      canCancel: true,
      completedAt: undefined
    });
    expect(state.generateActivity?.agentRun?.status).toBe("recovery_required");
    expect(state.activeAgentRunId).toBe("agent-run-recovery");
    expect(state.isGenerating).toBe(false);
  });

  it("stores agent runtime snapshots in chat history using the first user message as the title", () => {
    const runId = "agent-run-history";
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId,
      updatedAt: "2026-06-24T10:10:00.000Z",
      completedAt: "2026-06-24T10:10:00.000Z",
      chatMessages: [
        {
          id: "msg-history-user",
          runId,
          role: "user",
          kind: "instruction",
          text: "Build annual ore production for excavators",
          createdAt: "2026-06-24T10:00:00.000Z"
        },
        {
          id: "msg-history-agent",
          runId,
          role: "assistant",
          kind: "assistant_message",
          text: "I will use the fleet as the starting scope.",
          createdAt: "2026-06-24T10:00:01.000Z"
        }
      ]
    }) as VdtAgentRunSnapshot);

    const state = useVdtStudioStore.getState();
    expect(state.agentChatHistory).toHaveLength(1);
    expect(state.agentChatHistory[0]).toMatchObject({
      runId,
      title: "Build annual ore production for excavators",
      status: "ready",
      messageCount: 2
    });
    expect(state.agentChatHistory[0]?.activity.agentChatMessages).toHaveLength(2);
  });

  it("applyAgentGraphPatch rewrites stale publicStatus on terminal failure", () => {
    const persistError = "Workspace VDT vdt_abc does not belong to project project_graph_slug.";
    for (const stalePhase of ["reading_request", "building_draft"] as const) {
      useVdtStudioStore.setState({
        generateActivity: undefined,
        activeAgentRunId: undefined,
        agentRun: undefined
      });
      useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
        runId: `agent-run-failed-${stalePhase}`,
        status: "failed",
        phase: "planning_decomposition",
        completedAt: "2026-06-24T10:00:05.000Z",
        error: { code: "AGENT_DECISION_LOOP_FAILED", message: persistError },
        publicStatus: {
          phase: stalePhase,
          message: stalePhase === "reading_request"
            ? "Agent is reading your request..."
            : "Building draft graph layers...",
          updatedAt: "2026-06-24T10:00:01.000Z"
        },
        chatMessages: [],
        project: undefined,
        selectedSkills: [],
        events: []
      }) as VdtAgentRunSnapshot);

      const activity = useVdtStudioStore.getState().generateActivity;
      expect(activity?.status).toBe("error");
      expect(activity?.publicStatus?.phase).toBe("retryable_error");
      expect(activity?.publicStatus?.message).toBe(persistError);
      expect(activity?.publicStatus?.phase).not.toBe(stalePhase);
    }
  });

  it("starts a new agent chat by archiving the current transcript and clearing the panel", () => {
    const runId = "agent-run-new-chat";
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId,
      chatMessages: [
        {
          id: "msg-new-chat-user",
          runId,
          role: "user",
          kind: "instruction",
          text: "Create a drilling VDT",
          createdAt: "2026-06-24T10:00:00.000Z"
        }
      ]
    }) as VdtAgentRunSnapshot);

    const accepted = useVdtStudioStore.getState().startNewAgentChat();

    const state = useVdtStudioStore.getState();
    expect(accepted).toBe(true);
    expect(state.generateActivity).toBeUndefined();
    expect(state.activeAgentRunId).toBeUndefined();
    expect(state.agentRun).toBeUndefined();
    expect(state.agentChatHistory[0]).toMatchObject({
      runId,
      title: "Create a drilling VDT"
    });
  });

  it("opens an archived agent chat back into the visible agent panel", () => {
    const runId = "agent-run-open-history";
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId,
      chatMessages: [
        {
          id: "msg-open-history-user",
          runId,
          role: "user",
          kind: "instruction",
          text: "Compare monthly crusher throughput",
          createdAt: "2026-06-24T10:00:00.000Z"
        }
      ]
    }) as VdtAgentRunSnapshot);
    expect(useVdtStudioStore.getState().startNewAgentChat()).toBe(true);

    const opened = useVdtStudioStore.getState().openAgentChat(runId);

    const state = useVdtStudioStore.getState();
    expect(opened).toBe(true);
    expect(state.generateActivity).toMatchObject({
      runId,
      status: "ready",
      agentChatMessages: expect.arrayContaining([
        expect.objectContaining({ text: "Compare monthly crusher throughput" })
      ])
    });
    expect(state.agentRun?.runId).toBe(runId);
    expect(state.isGenerating).toBe(false);
  });

  it("starts a new chat from a running agent chat by keeping the running chat in history", () => {
    const runId = "agent-run-history-running";
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId,
      status: "running",
      phase: "building_graph",
      project: undefined,
      finalReport: undefined,
      completedAt: undefined,
      publicStatus: {
        phase: "building_draft",
        message: "Building the draft.",
        updatedAt: "2026-06-24T10:00:05.000Z"
      },
      chatMessages: [
        {
          id: "msg-running-user",
          runId,
          role: "user",
          kind: "instruction",
          text: "Build a live model",
          createdAt: "2026-06-24T10:00:00.000Z"
        }
      ]
    }) as VdtAgentRunSnapshot);

    const accepted = useVdtStudioStore.getState().startNewAgentChat();

    const state = useVdtStudioStore.getState();
    expect(accepted).toBe(true);
    expect(state.generateActivity).toBeUndefined();
    expect(state.isGenerating).toBe(false);
    expect(state.agentChatHistory[0]).toMatchObject({
      runId,
      status: "running",
      title: "Build a live model"
    });
    expect(state.aiError).toBeUndefined();
  });

  it("starts local CLI generation as an agent run and applies the returned snapshot", async () => {
    const fetchMock = vi.mocked(fetch);
    let capturedStartBody: Record<string, unknown> | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ externalBackendId: "codex_subscription" }),
        onPost: (postInit) => {
          capturedStartBody = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-local-cli",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-local-cli",
              request: capturedStartBody,
              executionSummary: { backendId: "codex_subscription" }
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;

      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "codex",
          installed: true,
          executable: "/usr/local/bin/codex",
          alias: "codex",
          version: "0.128.0",
          status: "ready",
          authSummary: "ChatGPT subscription is authenticated and ready."
        }
      ],
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "local_cli",
        selectedCliAgentId: "codex",
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        timeoutSec: 60,
        cliModelSelection: { source: "agent_default" }
      },
      providerId: "local_runner",
      providerConfig: {
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        timeoutSec: 60
      }
    });

    await useVdtStudioStore.getState().generateWithAi();

    const activity = useVdtStudioStore.getState().generateActivity;
    expect(capturedStartBody).toMatchObject({
      mode: "generate_vdt",
      executionBindingId: "codex_subscription_session"
    });
    expect(capturedStartBody).not.toHaveProperty("providerId");
    expect(activity).toMatchObject({
      status: "ready",
      phase: "ready",
      backendId: "codex_subscription",
      canCancel: false
    });
    expect(activity?.summary).toBe("Validation result: Graph validation passed.");
    expect(activity?.agentRun).toMatchObject({
      runId: "agent-run-local-cli",
      status: "succeeded",
      selectedSkills: expect.arrayContaining([expect.objectContaining({ id: "mining.production_volume" })])
    });
    expect(activity?.agentEvents?.map((event) => event.type)).toEqual(expect.arrayContaining([
      "classification",
      "final_report"
    ]));
    expect(activity?.finalReport).toBe("Validation result: Graph validation passed.");
  });

  it("keeps needs_user_input status and questions from runtime agentRun snapshots", async () => {
    stubEventSource();
    const fetchMock = vi.mocked(fetch);
    let capturedStartBody: Record<string, unknown> | undefined;
    let cancelRequested = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ externalBackendId: "codex_subscription" }),
        onPost: (postInit) => {
          capturedStartBody = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-needs-input",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-needs-input",
              status: "needs_user_input",
              phase: "asking_clarifying_questions",
              request: capturedStartBody,
              project: undefined,
              finalReport: undefined,
              pendingQuestions: [
                {
                  id: "rated_truck_payload",
                  question: "What is the rated truck payload?",
                  reason: "Needed to calculate haulage capacity.",
                  required: true
                }
              ],
              publicStatus: {
                phase: "waiting_user",
                message: "Waiting for your answer.",
                updatedAt: "2026-06-24T10:00:05.000Z"
              },
              completedAt: undefined
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;
      if (url.endsWith("/api/agent/runs/agent-run-needs-input/cancel")) {
        cancelRequested = true;
        return jsonResponse({ ok: true });
      }
      if (url.endsWith("/api/agent/runs/agent-run-needs-input")) {
        return jsonResponse({
          ok: true,
          snapshot: runtimeSnapshotFixture({
            runId: "agent-run-needs-input",
            status: "cancelled",
            phase: "asking_clarifying_questions",
            request: capturedStartBody,
            project: undefined,
            finalReport: undefined,
            publicStatus: {
              phase: "retryable_error",
              message: "Agent run cancelled.",
              updatedAt: "2026-06-24T10:00:06.000Z"
            },
            completedAt: "2026-06-24T10:00:06.000Z"
          })
        });
      }

      return jsonResponse({ agents: [] });
    });

    useVdtStudioStore.setState({
      cliDetectionAgents: [
        {
          id: "codex",
          installed: true,
          executable: "/usr/local/bin/codex",
          alias: "codex",
          version: "0.128.0",
          status: "ready",
          authSummary: "ChatGPT subscription is authenticated and ready."
        }
      ],
      executionSettings: {
        ...DEFAULT_EXECUTION_SETTINGS,
        executionMode: "local_cli",
        selectedCliAgentId: "codex",
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        timeoutSec: 60,
        cliModelSelection: { source: "agent_default" }
      },
      providerId: "local_runner",
      providerConfig: {
        localRunnerPresetId: "custom_cli_json",
        runnerProviderId: "cli_stub",
        timeoutSec: 60
      }
    });

    await useVdtStudioStore.getState().generateWithAi();
    expect(capturedStartBody).toMatchObject({
      mode: "generate_vdt",
      executionBindingId: "codex_subscription_session"
    });
    await vi.waitFor(() => expect(useVdtStudioStore.getState().generateActivity?.status).toBe("needs_user_input"));

    const activity = useVdtStudioStore.getState().generateActivity;
    expect(activity?.questionsForUser).toEqual(["What is the rated truck payload?"]);
    expect(activity?.agentRun?.status).toBe("needs_user_input");
    expect(activity?.canCancel).toBe(true);

    useVdtStudioStore.getState().cancelGenerate();
    await vi.waitFor(() => expect(cancelRequested).toBe(true));
    await vi.waitFor(() => expect(useVdtStudioStore.getState().generateActivity?.status).toBe("cancelled"));
  });

  it("cancels an active agent run through cancelGenerate", async () => {
    stubEventSource();
    let cancelRequested = false;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ backendId: "mock" }),
        onPost: () => jsonResponse({
          ok: true,
          runId: "agent-run-cancel",
          snapshot: runtimeSnapshotFixture({
            runId: "agent-run-cancel",
            status: "running",
            phase: "building_graph",
            finalReport: undefined,
            project: undefined,
            publicStatus: {
              phase: "building_draft",
              message: "Building the next visible layer.",
              updatedAt: "2026-06-24T10:00:05.000Z"
            },
            completedAt: undefined
          })
        })
      });
      if (agentRunsResponse) return agentRunsResponse;
      if (url.endsWith("/api/agent/runs/agent-run-cancel/cancel")) {
        cancelRequested = true;
        return jsonResponse({ ok: true });
      }
      if (url.endsWith("/api/agent/runs/agent-run-cancel")) {
        return jsonResponse({
          ok: true,
          snapshot: runtimeSnapshotFixture({
            runId: "agent-run-cancel",
            status: "cancelled",
            phase: "building_graph",
            finalReport: undefined,
            project: undefined,
            publicStatus: {
              phase: "retryable_error",
              message: "Agent run cancelled.",
              updatedAt: "2026-06-24T10:00:06.000Z"
            },
            completedAt: "2026-06-24T10:00:06.000Z"
          })
        });
      }
      return jsonResponse({ agents: [] });
    });

    await useVdtStudioStore.getState().generateWithAi();
    await vi.waitFor(() => expect(useVdtStudioStore.getState().generateActivity?.status).toBe("running"));

    useVdtStudioStore.getState().cancelGenerate();
    expect(useVdtStudioStore.getState().generateActivity).toMatchObject({
      status: "running",
      cancelRequested: true,
      canCancel: false,
      message: "Cancelling agent run..."
    });
    await vi.waitFor(() => expect(cancelRequested).toBe(true));
    await vi.waitFor(() => expect(useVdtStudioStore.getState().generateActivity?.status).toBe("cancelled"));

    const state = useVdtStudioStore.getState();
    expect(state.isGenerating).toBe(false);
    expect(state.aiError).toBeUndefined();
    expect(state.generateActivity).toMatchObject({
      status: "cancelled",
      canCancel: false,
      message: "Cancelling agent run..."
    });
  });

  it("does not call the deprecated one-shot generate endpoint", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const agentRunsResponse = respondAgentRunsEndpoint(url, init, {
        bindings: agentExecutionBindingsGetResponse({ backendId: "mock" }),
        onPost: (postInit) => {
          const request = JSON.parse(String(postInit?.body)) as Record<string, unknown>;
          return jsonResponse({
            ok: true,
            runId: "agent-run-no-legacy",
            snapshot: runtimeSnapshotFixture({
              runId: "agent-run-no-legacy",
              request
            })
          });
        }
      });
      if (agentRunsResponse) return agentRunsResponse;
      return jsonResponse({ agents: [] });
    });

    await useVdtStudioStore.getState().generateWithAi();

    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/ai/generate-vdt"))).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/api/ai/dev-runtime"))).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/agent/runs"))).toBe(true);
  });
});

describe("vdt-store renameScenario", () => {
  const scenarioId = "scenario_reduce_unplanned_downtime";
  const originalName = "Reduce unplanned downtime";

  beforeEach(() => {
    localStorageMock.clear();
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      activeScenarioId: scenarioId
    });
  });

  it("trims whitespace from the new name", () => {
    useVdtStudioStore.getState().renameScenario(scenarioId, "  Optimized downtime  ");

    const scenario = useVdtStudioStore.getState().project.scenarios.find((s) => s.id === scenarioId);
    expect(scenario?.name).toBe("Optimized downtime");
  });

  it("no-ops on empty or whitespace-only names", () => {
    const before = useVdtStudioStore.getState().project;

    useVdtStudioStore.getState().renameScenario(scenarioId, "   ");
    expect(useVdtStudioStore.getState().project).toBe(before);

    useVdtStudioStore.getState().renameScenario(scenarioId, "");
    expect(useVdtStudioStore.getState().project).toBe(before);
    expect(
      useVdtStudioStore.getState().project.scenarios.find((s) => s.id === scenarioId)?.name
    ).toBe(originalName);
  });

  it("renames the scenario and updates timestamps", () => {
    const beforeProjectUpdatedAt = useVdtStudioStore.getState().project.updatedAt;
    const beforeScenarioUpdatedAt = useVdtStudioStore
      .getState()
      .project.scenarios.find((s) => s.id === scenarioId)?.updatedAt;

    useVdtStudioStore.getState().renameScenario(scenarioId, "Lower downtime case");

    const state = useVdtStudioStore.getState();
    const scenario = state.project.scenarios.find((s) => s.id === scenarioId);

    expect(scenario?.name).toBe("Lower downtime case");
    expect(scenario?.updatedAt).not.toBe(beforeScenarioUpdatedAt);
    expect(state.project.updatedAt).not.toBe(beforeProjectUpdatedAt);
    expect(state.activeScenarioId).toBe(scenarioId);
    expect(scenario?.overrides).toEqual(
      productionVolumeProject.scenarios.find((s) => s.id === scenarioId)?.overrides
    );
  });
});

describe("vdt-store deleteScenario", () => {
  const scenarioId = "scenario_reduce_unplanned_downtime";

  beforeEach(() => {
    localStorageMock.clear();
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      activeScenarioId: scenarioId
    });
  });

  it("removes a non-active scenario without changing activeScenarioId", () => {
    useVdtStudioStore.getState().createScenario();
    const stateAfterCreate = useVdtStudioStore.getState();
    const secondId = stateAfterCreate.activeScenarioId;
    const firstId = scenarioId;

    useVdtStudioStore.getState().setActiveScenarioId(firstId);
    useVdtStudioStore.getState().deleteScenario(secondId);

    const state = useVdtStudioStore.getState();
    expect(state.activeScenarioId).toBe(firstId);
    expect(state.project.scenarios).toHaveLength(1);
    expect(state.project.scenarios.find((s) => s.id === secondId)).toBeUndefined();
  });

  it("reassigns activeScenarioId when deleting active scenario at index 0", () => {
    useVdtStudioStore.getState().createScenario();
    const secondId = useVdtStudioStore.getState().activeScenarioId;

    useVdtStudioStore.getState().setActiveScenarioId(scenarioId);
    useVdtStudioStore.getState().deleteScenario(scenarioId);

    const state = useVdtStudioStore.getState();
    expect(state.activeScenarioId).toBe(secondId);
    expect(state.project.scenarios).toHaveLength(1);
    expect(state.project.scenarios.find((s) => s.id === scenarioId)).toBeUndefined();
  });

  it("reassigns activeScenarioId when deleting active scenario at middle index", () => {
    useVdtStudioStore.getState().createScenario();
    const secondId = useVdtStudioStore.getState().activeScenarioId;
    useVdtStudioStore.getState().createScenario();
    const thirdId = useVdtStudioStore.getState().activeScenarioId;

    useVdtStudioStore.getState().setActiveScenarioId(secondId);
    useVdtStudioStore.getState().deleteScenario(secondId);

    const state = useVdtStudioStore.getState();
    expect(state.activeScenarioId).toBe(thirdId);
    expect(state.project.scenarios).toHaveLength(2);
    expect(state.project.scenarios.find((s) => s.id === secondId)).toBeUndefined();
  });

  it("reassigns activeScenarioId when deleting active scenario at last index", () => {
    useVdtStudioStore.getState().createScenario();
    const secondId = useVdtStudioStore.getState().activeScenarioId;

    useVdtStudioStore.getState().setActiveScenarioId(secondId);
    useVdtStudioStore.getState().deleteScenario(secondId);

    const state = useVdtStudioStore.getState();
    expect(state.activeScenarioId).toBe(scenarioId);
    expect(state.project.scenarios).toHaveLength(1);
    expect(state.project.scenarios.find((s) => s.id === secondId)).toBeUndefined();
  });

  it("no-ops when only one scenario remains", () => {
    const before = useVdtStudioStore.getState().project;

    useVdtStudioStore.getState().deleteScenario(scenarioId);

    expect(useVdtStudioStore.getState().project).toBe(before);
    expect(useVdtStudioStore.getState().activeScenarioId).toBe(scenarioId);
  });

  it("no-ops on unknown scenario id", () => {
    const before = useVdtStudioStore.getState().project;

    useVdtStudioStore.getState().deleteScenario("scenario_unknown");

    expect(useVdtStudioStore.getState().project).toBe(before);
    expect(useVdtStudioStore.getState().activeScenarioId).toBe(scenarioId);
  });
});

describe("vdt-store setMainScenario", () => {
  const scenarioId = "scenario_reduce_unplanned_downtime";

  beforeEach(() => {
    localStorageMock.clear();
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      activeScenarioId: scenarioId
    });
  });

  it("sets exactly one main scenario at a time", () => {
    useVdtStudioStore.getState().createScenario();
    const secondId = useVdtStudioStore.getState().activeScenarioId;

    useVdtStudioStore.getState().setMainScenario(secondId);

    const scenarios = useVdtStudioStore.getState().project.scenarios;
    expect(scenarios.find((scenario) => scenario.id === secondId)?.isMain).toBe(true);
    expect(scenarios.find((scenario) => scenario.id === scenarioId)?.isMain).toBe(false);
    expect(scenarios.filter((scenario) => scenario.isMain).length).toBe(1);
  });

  it("promotes another scenario when deleting the main scenario", () => {
    useVdtStudioStore.getState().createScenario();
    const secondId = useVdtStudioStore.getState().activeScenarioId;

    useVdtStudioStore.getState().deleteScenario(scenarioId);

    const scenarios = useVdtStudioStore.getState().project.scenarios;
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0]?.id).toBe(secondId);
    expect(scenarios[0]?.isMain).toBe(true);
  });
});

describe("vdt-store main scenario migration", () => {
  it("ensures exactly one main scenario on loadExample and selects it", () => {
    localStorageMock.clear();
    useVdtStudioStore.getState().loadExample("production_volume");

    const state = useVdtStudioStore.getState();
    const mainScenario = state.project.scenarios.find((scenario) => scenario.isMain === true);
    expect(state.project.scenarios.filter((scenario) => scenario.isMain).length).toBe(1);
    expect(mainScenario).toBeDefined();
    expect(state.activeScenarioId).toBe(mainScenario?.id);
  });

  it("ensures exactly one main scenario after persist merge hydration", async () => {
    localStorageMock.clear();
    const legacyProject = {
      ...cloneProject(productionVolumeProject),
      scenarios: productionVolumeProject.scenarios.map((scenario) => {
        const next = { ...scenario };
        delete next.isMain;
        return next;
      })
    };

    localStorageMock.setItem(
      "vdt-studio-state",
      JSON.stringify({
        state: {
          project: legacyProject,
          activeScenarioId: legacyProject.scenarios[0]?.id ?? "",
          brief: useVdtStudioStore.getState().brief,
          providerId: "mock",
          executionSettings: {
            ...DEFAULT_EXECUTION_SETTINGS,
            useMockProvider: true,
            gatewayPresetId: "mock"
          }
        },
        version: 2
      })
    );

    await useVdtStudioStore.persist.rehydrate();

    const state = useVdtStudioStore.getState();
    const mainScenario = state.project.scenarios.find((scenario) => scenario.isMain === true);
    expect(state.project.scenarios.filter((scenario) => scenario.isMain).length).toBe(1);
    expect(mainScenario).toBeDefined();
    expect(state.activeScenarioId).toBe(mainScenario?.id);
  });
});

describe("vdt-store cloneScenario", () => {
  const scenarioId = "scenario_reduce_unplanned_downtime";
  const originalName = "Reduce unplanned downtime";

  beforeEach(() => {
    localStorageMock.clear();
    useVdtStudioStore.setState({
      project: cloneProject(productionVolumeProject),
      activeScenarioId: scenarioId
    });
  });

  it("clones overrides and activates the new scenario", () => {
    const sourceOverrides = productionVolumeProject.scenarios.find((s) => s.id === scenarioId)?.overrides;

    useVdtStudioStore.getState().cloneScenario(scenarioId);

    const state = useVdtStudioStore.getState();
    const clone = state.project.scenarios.find((scenario) => scenario.id === state.activeScenarioId);

    expect(state.project.scenarios).toHaveLength(2);
    expect(clone?.name).toBe(`${originalName} copy`);
    expect(clone?.overrides).toEqual(sourceOverrides);
    expect(clone?.results).toBeUndefined();
    expect(clone?.baselineScenarioId).toBeUndefined();
    expect(clone?.isMain).toBeUndefined();
    expect(state.activeScenarioId).toBe(clone?.id);
    expect(state.project.updatedAt).not.toBe(productionVolumeProject.updatedAt);
  });

  it("dedupes clone names when a copy already exists", () => {
    useVdtStudioStore.getState().cloneScenario(scenarioId);
    useVdtStudioStore.getState().cloneScenario(scenarioId);

    const names = useVdtStudioStore.getState().project.scenarios.map((scenario) => scenario.name);
    expect(names).toContain(`${originalName} copy`);
    expect(names).toContain(`${originalName} copy (2)`);
  });

  it("no-ops on unknown scenario id", () => {
    const before = useVdtStudioStore.getState().project;

    useVdtStudioStore.getState().cloneScenario("scenario_unknown");

    expect(useVdtStudioStore.getState().project).toBe(before);
    expect(useVdtStudioStore.getState().activeScenarioId).toBe(scenarioId);
  });
});

describe("agent chat history VDT scoping", () => {
  function vdtSummaryEntry(vdtId: string) {
    return {
      vdt: {
        id: vdtId,
        projectId: "project_scope",
        name: `${vdtId} VDT`,
        rootKpi: "Root KPI",
        status: "draft" as const,
        createdAt: "2026-06-29T13:00:00.000Z",
        updatedAt: "2026-06-29T13:00:00.000Z"
      },
      head: {
        schemaVersion: "vdt_revision_head.v2" as const,
        projectId: "project_scope",
        vdtId,
        activeRevisionId: `revision_${vdtId}`,
        activeContentIdentity: {
          scheme: "legacy_graph_sha256" as const,
          hash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `sha256:${string}`
        },
        pendingRevisionId: null,
        commitGeneration: 1
      },
      revisionCount: 1
    };
  }

  function seedHistoryForVdt(vdtId: string, runId: string, title: string) {
    const workspace = useVdtStudioStore.getState().workspace;
    const existingSummary = workspace.projectSummaries.find((summary) => summary.project.id === "project_scope");
    const mergedVdts = [
      ...(existingSummary?.vdts.filter((entry) => entry.vdt.id !== vdtId) ?? []),
      vdtSummaryEntry(vdtId)
    ];
    useVdtStudioStore.setState({
      workspace: {
        ...workspace,
        activeProjectId: "project_scope",
        activeVdtId: vdtId,
        activePanel: "vdt",
        projectSummaries: [
          {
            project: {
              id: "project_scope",
              name: "Scope project",
              createdAt: "2026-06-29T13:00:00.000Z",
              updatedAt: "2026-06-29T13:00:00.000Z"
            },
            runtimeState: {
              schemaVersion: "project_runtime_state.v1",
              projectId: "project_scope",
              runtimeGeneration: "v1",
              generationVersion: 1,
              migrationState: "shadow_ready",
              writeState: "enabled",
              updatedAt: "2026-06-29T13:00:00.000Z"
            },
            counts: {
              vdts: mergedVdts.length,
              revisions: mergedVdts.length,
              conversations: 0,
              agentRuns: 0,
              mutationProposals: 0,
              comparisons: 0
            },
            vdts: mergedVdts
          }
        ]
      }
    });
    useVdtStudioStore.getState().applyAgentGraphPatch(runtimeSnapshotFixture({
      runId,
      request: {
        mode: "generate_vdt",
        input: { rootKpi: "Production Volume", industry: "Mining" },
        providerId: "mock",
        options: {
          autoApplyPatches: true,
          continueWithAssumptions: false,
          maxSteps: 40
        },
        workspace: { projectId: "project_scope", vdtId, projectName: "Scope project" }
      },
      chatMessages: [
        {
          id: `msg-${runId}`,
          runId,
          role: "user",
          kind: "instruction",
          text: title,
          createdAt: "2026-06-24T10:00:00.000Z"
        }
      ]
    }) as VdtAgentRunSnapshot);
  }

  it("stores vdtId on history entries and filters the active VDT view", () => {
    seedHistoryForVdt("vdt_a", "run-a", "Daily productivity");
    useVdtStudioStore.setState({ generateActivity: undefined });
    seedHistoryForVdt("vdt_b", "run-b", "Ore shipped by dump trucks");

    const state = useVdtStudioStore.getState();
    expect(state.agentChatHistory).toHaveLength(2);
    expect(filterAgentChatHistoryForVdt(state.agentChatHistory, "vdt_a")).toEqual([
      expect.objectContaining({ runId: "run-a", vdtId: "vdt_a", title: "Daily productivity" })
    ]);
    expect(filterAgentChatHistoryForVdt(state.agentChatHistory, "vdt_b")).toEqual([
      expect.objectContaining({ runId: "run-b", vdtId: "vdt_b", title: "Ore shipped by dump trucks" })
    ]);
    expect(filterAgentChatHistoryForVdt(state.agentChatHistory, undefined)).toEqual([]);
    expect(purgeAgentChatHistoryForVdt(state.agentChatHistory, "vdt_a")).toEqual([
      expect.objectContaining({ runId: "run-b", vdtId: "vdt_b" })
    ]);
  });

  it("deleteWorkspaceVdt removes only matching history and clears active chat state", async () => {
    const deleteMock = vi.spyOn(vdtStorageClient, "deleteStoredVdt").mockResolvedValue(undefined);
    seedHistoryForVdt("vdt_a", "run-a", "Daily productivity");
    seedHistoryForVdt("vdt_b", "run-b", "Ore shipped by dump trucks");

    const deletedOtherVdt = await useVdtStudioStore.getState().deleteWorkspaceVdt("vdt_a");
    expect(deletedOtherVdt).toBe(true);
    expect(deleteMock).toHaveBeenCalledWith("vdt_a");

    let state = useVdtStudioStore.getState();
    expect(state.agentChatHistory).toEqual([
      expect.objectContaining({ runId: "run-b", vdtId: "vdt_b" })
    ]);
    expect(state.generateActivity).toMatchObject({ runId: "run-b" });

    const deletedActiveVdt = await useVdtStudioStore.getState().deleteWorkspaceVdt("vdt_b");
    expect(deletedActiveVdt).toBe(true);
    state = useVdtStudioStore.getState();
    expect(state.agentChatHistory).toEqual([]);
    expect(state.generateActivity).toBeUndefined();
    expect(state.activeAgentRunId).toBeUndefined();
    expect(state.isGenerating).toBe(false);

    deleteMock.mockRestore();
  });

  it("openAgentChat rejects history entries bound to another VDT", () => {
    seedHistoryForVdt("vdt_a", "run-a", "Daily productivity");
    seedHistoryForVdt("vdt_b", "run-b", "Ore shipped by dump trucks");
    useVdtStudioStore.setState({
      workspace: {
        ...useVdtStudioStore.getState().workspace,
        activeVdtId: "vdt_b"
      },
      generateActivity: undefined
    });

    const openedOtherVdt = useVdtStudioStore.getState().openAgentChat("run-a");
    expect(openedOtherVdt).toBe(false);
    expect(useVdtStudioStore.getState().generateActivity).toBeUndefined();

    const openedActiveVdt = useVdtStudioStore.getState().openAgentChat("run-b");
    expect(openedActiveVdt).toBe(true);
    expect(useVdtStudioStore.getState().generateActivity).toMatchObject({ runId: "run-b" });
  });
});

describe("execution category selection", () => {
  beforeEach(() => {
    localStorageMock.clear();
    useVdtStudioStore.setState({
      executionSettings: { ...DEFAULT_EXECUTION_SETTINGS, selectedCliAgentId: "codex", cliModelSelection: { source: "custom", customModel: "cloud-choice" }, memoryModelMode: "selected_cli", memoryCliAgentId: "claude" },
      removedCliAgentIds: [], cliDetectionAgents: undefined, cliDetectionError: undefined, isRescanningClis: false,
      providerId: "openai_compatible", providerConfig: {}, cliModelByAgent: {}
    });
  });

  it("restores local server/model and CLI model choices through switches and hydration without altering memory", async () => {
    const store = useVdtStudioStore;
    store.getState().setExecutionCategory("local_models");
    store.getState().setLocalRunnerPreset("lm_studio_openai");
    store.getState().setExecutionSettingsField("localModel", "local-choice");
    store.getState().setExecutionCategory("cli_subscriptions");
    expect(store.getState().executionSettings).toMatchObject({ runnerProviderId: "cli_stub", localRunnerPresetId: "custom_cli_json", cliModelSelection: { customModel: "cloud-choice" } });
    store.getState().setExecutionCategory("byok");
    await store.persist.rehydrate();
    store.getState().setExecutionCategory("local_models");
    expect(store.getState().executionSettings).toMatchObject({ localRunnerPresetId: "lm_studio_openai", localModel: "local-choice", memoryModelMode: "selected_cli", memoryCliAgentId: "claude" });
    store.getState().setLocalRunnerPreset("vllm_openai");
    expect(store.getState().executionSettings.localModel).toBe("local-model");
  });

  it("does not activate a CLI when a pending scan finishes after switching to Local models", async () => {
    const store = useVdtStudioStore;
    store.getState().setExecutionCategory("cli_subscriptions");
    let finishScan!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finishScan = resolve; })));
    const scan = store.getState().rescanClis();
    store.getState().setExecutionCategory("local_models");
    finishScan({ ok: true, json: async () => ({ agents: [{ id: "cursor-agent", installed: true, executable: "/bin/agent", alias: "agent", version: "1", status: "ready" }] }) } as Response);
    await scan;
    expect(store.getState().executionSettings).toMatchObject({ runnerProviderId: "local_http_stub", localRunnerPresetId: "ollama_openai", memoryModelMode: "selected_cli", memoryCliAgentId: "claude" });
  });
});
