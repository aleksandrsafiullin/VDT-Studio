import { afterEach, expect, it, vi } from "vitest";
import { openAiSessionBindings } from "./byok-bindings";
import { GET as status } from "../research/status/route";

const base = "http://localhost:3000/api/agent";
const post = (path: string, body: unknown) => new Request(base + path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("keeps OpenAI search status private to its run and applies Off to a live queued instruction", async () => {
  for (const name of ["VDT_RESEARCH_PROVIDER", "BRAVE_SEARCH_API_KEY", "BRAVE_API_KEY", "TAVILY_API_KEY"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("VDT_APP_MODE", "hosted_web"); // In-memory store for this isolated fixture.
  const { agentExecutionBindingRegistry, agentRuntime } = await import("./runtime");
  const { currentModelAgentToolCatalogHash, resetActiveSupervisorRunsForTests, cancelStructuredModelAgentRun } = await import("./supervisor-runtime");
  const { POST: start } = await import("./route");
  const { POST: message } = await import("./[runId]/messages/route");
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false");
  const fetcher = vi.fn<typeof fetch>((_, init) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  }));
  vi.stubGlobal("fetch", fetcher);
  const offer = openAiSessionBindings(agentExecutionBindingRegistry).admit({
    model: "test-direct-model", apiKey: "test-scoped-key"
  }, currentModelAgentToolCatalogHash(), true);
  const response = await start(post("/runs", {
    mode: "review_project", outcome: "answer", input: { prompt: "Explain this KPI.", rootKpi: "Value" },
    executionBindingId: offer.bindingId, options: { researchMode: "on" },
    expectedExecution: { mode: "api_keys", profileVersion: 1, providerId: offer.backendId, modelId: offer.modelId, modelRevision: null }
  }));
  const started = await response.json();
  expect(response.status, JSON.stringify(started.error)).toBe(200);
  const runId: string = started.runId;
  const getStatus = async (id?: string) => {
    const result = await status(new Request(base + "/research/status" + (id ? "?runId=" + id : "")));
    expect(result.headers.get("cache-control")).toBe("no-store");
    return result.json();
  };
  try {
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    expect(await getStatus(runId)).toEqual({ providerConfigured: true, providerId: "openai_web" });
    expect(await getStatus("another-run")).toEqual({ providerConfigured: false, providerId: "noop" });
    expect(await getStatus()).toEqual({ providerConfigured: false, providerId: "noop" });
    const instruction = await message(post("/runs/" + runId + "/messages", {
      type: "user_instruction", text: "Use only my inputs.", researchMode: "off"
    }), { params: Promise.resolve({ runId }) });
    expect(instruction.status).toBe(200);
    expect(agentRuntime.store.getState(runId).request.options?.researchMode).toBe("off");
    expect(await instruction.text()).not.toContain("test-scoped-key");
  } finally {
    await cancelStructuredModelAgentRun(runId, true);
    resetActiveSupervisorRunsForTests();
  }
  expect(await getStatus(runId)).toEqual({ providerConfigured: false, providerId: "noop" });
});
