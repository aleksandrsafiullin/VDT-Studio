import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentRunStore, createDefaultToolRegistry, resolveResearchProviderFromEnv, type AgentToolContext
} from "@vdt-studio/vdt-agent-runtime";
import { OpenAiSessionBindingRegistrar } from "./byok-bindings";
import { AgentExecutionBindingRegistry } from "./execution-bindings";
import { bindRunResearch, resolveAgentResearchStatusFromEnv } from "./session-research";

const hash = `sha256:${"a".repeat(64)}`;
const query = { query: "public product data", purpose: "standards" };
const unavailable = { providerConfigured: false, providerId: "noop" };
const direct = { providerConfigured: true, providerId: "openai_web" };

function fixture(label: string, grant = true, env: Record<string, string> = {}) {
  const registry = new AgentExecutionBindingRegistry();
  const admissions = new OpenAiSessionBindingRegistrar(registry);
  const summary = admissions.admit({ apiKey: "test-key-" + label, model: "test-model-" + label }, hash, grant);
  const binding = registry.resolve(summary.bindingId);
  expect(admissions.consume(summary.bindingId)).toBe(true);
  const store = new AgentRunStore();
  const run = store.createRun({
    mode: "generate_vdt", input: { rootKpi: "Value" }, workspace: { projectId: "project-" + label },
    executionBindingId: summary.bindingId, providerId: "model_agent", options: { researchMode: "on" }
  });
  const { runId } = run;
  const context: AgentToolContext = {
    runId, store, emit: event => store.appendEvent(runId, event), getRun: () => store.getSnapshot(runId),
    updateRun: patch => store.updateRun(runId, patch), signal: run.abortController.signal
  };
  const host = createDefaultToolRegistry({ researchProvider: resolveResearchProviderFromEnv(env) });
  const scope = bindRunResearch(host, runId, binding, env);
  const search = (selected = context) => scope.tools.run("research.search_web", query, selected);
  return { context, runId, store, scope, search, host };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("research authorization within one consumed binding", () => {
  it("keeps two active projects, the host and a third non-opted-in run independent", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ output: [
      { type: "web_search_call", status: "completed" },
      { type: "message", content: [{ type: "output_text", text: "Public facts", annotations: [
        { type: "url_citation", title: "Example", url: "https://example.com/data" }
      ] }] }
    ] }));
    vi.stubGlobal("fetch", fetcher);
    const a = fixture("a"), b = fixture("b"), c = fixture("c", false);
    expect(a.scope.status()).toEqual(direct);
    expect(b.scope.status()).toEqual(direct);
    expect(c.scope.status()).toEqual(unavailable);
    expect(resolveAgentResearchStatusFromEnv({})).toEqual(unavailable);
    expect((await a.host.run("research.search_web", query, a.context)).error?.code).toBe("RESEARCH_PROVIDER_NOT_CONFIGURED");
    expect((await c.search()).error?.code).toBe("RESEARCH_PROVIDER_NOT_CONFIGURED");
    expect((await a.search(b.context)).error?.code).toBe("RESEARCH_DISABLED_BY_USER");
    expect(fetcher).not.toHaveBeenCalled();
    for (const entry of [a, b, a]) expect((await entry.search()).ok).toBe(true);
    expect(fetcher.mock.calls.map(([, init]) => [
      new Headers(init?.headers).get("authorization"), JSON.parse(String(init?.body)).model
    ])).toEqual([["Bearer test-key-a", "test-model-a"], ["Bearer test-key-b", "test-model-b"], ["Bearer test-key-a", "test-model-a"]]);
    for (const entry of [a, b, c]) expect(JSON.stringify(entry.context.getRun())).not.toContain("test-key-");
  });

  it("honors explicit host disable, configured provider precedence and expiry without any implicit replacement", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ results: [] }));
    vi.stubGlobal("fetch", fetcher);
    const scoped = fixture("a");
    const disabled = fixture("b", true, { VDT_RESEARCH_PROVIDER: "noop" });
    const host = fixture("c", true, { TAVILY_API_KEY: "test-host-only" });
    expect(disabled.scope.status()).toEqual(unavailable);
    expect((await disabled.search()).error?.code).toBe("RESEARCH_PROVIDER_NOT_CONFIGURED");
    expect(host.scope.status()).toEqual({ providerConfigured: true, providerId: "tavily" });
    await host.search();
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer test-host-only");
    vi.advanceTimersByTime(3_600_000);
    expect(scoped.scope.status()).toEqual(unavailable);
    expect((await scoped.search()).error?.code).toBe("RESEARCH_PROVIDER_NOT_CONFIGURED");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("aborts only the current run's pending search and enforces the new Off mode at dispatch", async () => {
    const fetcher = vi.fn<typeof fetch>((_, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
    }));
    vi.stubGlobal("fetch", fetcher);
    const a = fixture("a"), b = fixture("b");
    const first = a.search(), second = b.search();
    a.store.updateRun(a.runId, { request: { ...a.store.getState(a.runId).request, options: { researchMode: "off" } } });
    a.scope.stopSearch();
    expect((await first).error?.code).toBe("RESEARCH_PROVIDER_ABORTED");
    expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
    expect((await a.search()).error?.code).toBe("RESEARCH_DISABLED_BY_USER");
    expect(fetcher).toHaveBeenCalledTimes(2);
    b.scope.stopSearch();
    expect((await second).error?.code).toBe("RESEARCH_PROVIDER_ABORTED");
  });
});
