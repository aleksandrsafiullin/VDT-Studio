import { afterEach, describe, expect, it, vi } from "vitest";
import { buildKpiSuggestionContext, buildKpiSuggestionTaskInput } from "@vdt-studio/vdt-core";
import { createSmartKpiMeasuredFixture } from "@vdt-studio/vdt-core";
import { prepareSmartKpiResponse } from "./smart-kpi-service";
import { ProviderHttpError, type AiProvider } from "@vdt-studio/ai-harness";
import { createLocalRuntimeContext } from "@vdt-studio/local-runner/server-runtime";
import { POST as suggestions } from "../app/api/ai/suggestions/route";
import { POST as generic } from "../app/api/ai/run-task/route";
import { POST as development } from "../app/api/ai/dev-runtime/route";
import { POST as cancellation } from "../app/api/ai/suggestions/cancel/route";
import { POST as execution } from "../app/api/ai/suggestions/execution/route";
import * as pinnedProvider from "./pinned-provider-fetch";
import * as providerSecurity from "./provider-target-security";
import { readAiRouteBody, SMART_HTTP_BODY_BYTES } from "./ai-route-body";

const empty = { status: "empty", rationale: "No suitable immediate children.", limitations: [], groups: [] };
async function input() { return buildKpiSuggestionTaskInput(await buildKpiSuggestionContext(createSmartKpiMeasuredFixture(), { workspaceId: `qa_${crypto.randomUUID()}`, vdtId: null, targetNodeId: "measured_output", period: { key: "2026-10", grain: "month" } })); }
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Smart preparation service authority and deadlines", () => {
  it("allows a 32 s explicit Ollama preparation through the managed HTTP route in one call", async () => {
    vi.stubEnv("VDT_APP_MODE", "development_web");
    const data = await input();
    vi.useFakeTimers();
    let announce!: () => void;
    const started = new Promise<void>(resolve => { announce = resolve; });
    const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      announce();
      await new Promise(resolve => setTimeout(resolve, 32_000));
      init?.signal?.throwIfAborted();
      return Response.json({ done: true, done_reason: "stop", message: { content: JSON.stringify(empty) } });
    });
    vi.stubGlobal("__vdtStudioDevelopmentRuntime", createLocalRuntimeContext({ executor: { fetch }, auditSink: () => {} }));
    const response = suggestions(new Request("http://localhost:3000/api/ai/suggestions", {
      method: "POST", headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body: JSON.stringify({ input: data, providerId: "local_runner", foreground: true, timeoutMs: 60_000,
        providerConfig: { backendId: "ollama", model: "selected", timeoutMs: 60_000 } })
    }));
    await Promise.race([started, response]);
    await vi.advanceTimersByTimeAsync(32_000);
    expect(await (await response).json()).toEqual({ ok: true, result: empty });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["desktop", "ollama", true, 90_000, undefined, false, 60_000],
    ["development_web", "ollama", true, 60_000, 2_000, false, 2_000],
    ["development_web", "ollama", true, 3_000, 60_000, false, 3_000],
    ["development_web", "ollama", true, undefined, undefined, false, 15_000],
    ["development_web", "ollama", undefined, 60_000, 60_000, false, 15_000],
    ["desktop", "ollama", false, 60_000, undefined, false, 15_000],
    ["hosted_web", "ollama", true, 60_000, undefined, false, 15_000],
    ["development_web", "ollama", true, 60_000, undefined, true, 15_000],
    ["development_web", "lm_studio", true, 60_000, undefined, false, 15_000],
    ["development_web", "vllm", true, 60_000, undefined, false, 15_000],
    ["development_web", "codex_subscription", true, 60_000, undefined, false, 30_000]
  ] as const)("bounds %s %s foreground=%s timeout=%s config=%s paired=%s at %s ms", async (mode, backendId, foreground, timeoutMs, configTimeout, paired, expected) => {
    vi.stubEnv("VDT_APP_MODE", mode);
    let applied: number | undefined;
    await prepareSmartKpiResponse({ input: await input(), providerId: "local_runner",
      ...(foreground === undefined ? {} : { foreground }), ...(timeoutMs === undefined ? {} : { timeoutMs }),
      providerConfig: { backendId, timeoutMs: configTimeout, ...(paired ? { pairingToken: "fixture" } : {}) }
    }, new AbortController().signal, "http://localhost:3000", { provider: async request => {
      applied = request.timeoutMs;
      return { completeStructured: async () => empty } as unknown as AiProvider;
    } });
    expect(applied).toBe(expected);
  });
  it("rejects malformed foreground or nested deadlines before provider dispatch", async () => {
    vi.stubEnv("VDT_APP_MODE", "development_web");
    const provider = vi.fn();
    for (const [foreground, timeoutMs, code] of [["true", 60_000, "INVALID_PROPOSAL"], [true, "2000", "INVALID_TIMEOUT"], [true, 0, "INVALID_TIMEOUT"]] as const) {
      await expect(prepareSmartKpiResponse({ input: await input(), providerId: "local_runner", foreground: foreground as boolean,
        timeoutMs: 60_000, providerConfig: { backendId: "ollama", timeoutMs } }, new AbortController().signal,
        "http://localhost:3000", { provider })).rejects.toMatchObject({ code });
    }
    expect(provider).not.toHaveBeenCalled();
  });
  it.each([[401, undefined, "PROVIDER_AUTH"], [429, "insufficient_quota", "PROVIDER_QUOTA"], [429, "rate_limit_exceeded", "PROVIDER_RATE_LIMIT"], [404, "model_not_found", "PROVIDER_MODEL_UNAVAILABLE"], [400, "invalid_json_schema", "PROVIDER_REQUEST_REJECTED"]] as const)("classifies provider HTTP %s/%s without exposing upstream data", async (status, upstreamCode, code) => {
    const provider = { completeStructured: async () => { throw new ProviderHttpError("Selected provider", status, upstreamCode); } } as unknown as AiProvider;
    await expect(prepareSmartKpiResponse({ input: await input(), providerId: "openai_compatible" }, new AbortController().signal, "http://localhost:3000", { provider: async () => provider }))
      .rejects.toMatchObject({ code, message: "The selected provider rejected Smart preparation." });
  });
  it("never obtains missing selected credentials or model from ambient defaults", async () => {
    vi.stubEnv("OPENAI_API_KEY", "ambient-never-used");
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    for (const providerConfig of [{ model: "selected", baseUrl: "https://selected.example" }, { apiKey: "explicit", baseUrl: "https://selected.example" }]) {
      await expect(prepareSmartKpiResponse({ providerId: "openai_compatible", input: await input(), providerConfig }, new AbortController().signal, "http://localhost:3000/api/ai/suggestions")).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it("uses the lower raw user deadline and one call rather than the agent timeout floor", async () => {
    const data = await input(), completeStructured = vi.fn(async (params: { signal: AbortSignal }) => new Promise((_resolve, reject) => params.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const started = Date.now();
    await expect(prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig: { backendId: "codex_subscription", timeoutMs: 15 }, timeoutMs: 15 }, new AbortController().signal,
      "http://localhost:3000", { provider: async () => ({ completeStructured }) as unknown as AiProvider })).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(Date.now() - started).toBeLessThan(500); expect(completeStructured).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["apple_foundation_models", undefined, 80_000, 30_000],
    ["apple_foundation_models", undefined, 18_000, 18_000],
    ["openai_compatible", undefined, 80_000, 15_000],
    ["local_runner", { backendId: "codex_subscription" }, 80_000, 30_000]
  ] as const)("caps %s Smart preparation at its own deadline", async (providerId, providerConfig, timeoutMs, duration) => {
    const data = await input();
    vi.useFakeTimers();
    let native!: AbortSignal, finish!: (value: unknown) => void, announce!: () => void;
    const started = new Promise<void>(resolve => { announce = resolve; });
    const completeStructured = vi.fn(async ({ signal }: { signal: AbortSignal }) => new Promise(resolve => {
      native = signal;
      finish = resolve;
      announce();
    }));
    const pending = prepareSmartKpiResponse({ input: data, providerId, timeoutMs,
      ...(providerConfig ? { providerConfig } : {}) }, new AbortController().signal, "http://localhost:3000", { provider: async request => {
      expect(request.timeoutMs).toBe(duration);
      return { completeStructured } as unknown as AiProvider;
    } });
    void pending.catch(() => {});
    await started;
    await vi.advanceTimersByTimeAsync(duration - 1);
    expect(native.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.aborted).toBe(true);
    finish(empty);
    await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(completeStructured).toHaveBeenCalledTimes(1);
  });
  it("waits owned cancellation and preserves unconfirmed cleanup classification", async () => {
    const controller = new AbortController(); let acknowledge!: (error: Error) => void;
    const provider = { completeStructured: async () => new Promise((_resolve, reject) => { acknowledge = reject; }) } as unknown as AiProvider;
    let settled = false;
    const pending = prepareSmartKpiResponse({ input: await input(), providerId: "local_runner", providerConfig: { backendId: "codex_subscription" } }, controller.signal, "http://localhost:3000", { provider: async () => provider }).finally(() => { settled = true; }); void pending.catch(() => {});
    await vi.waitFor(() => expect(acknowledge).toBeTypeOf("function")); controller.abort(); await Promise.resolve(); expect(settled).toBe(false);
    acknowledge(Object.assign(new Error("closure unknown"), { code: "CLEANUP_UNCONFIRMED" })); await expect(pending).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" });
  });
  it("prepares the registered DTO with a deterministic provider without a project/agent loop", async () => {
    const completeStructured = vi.fn(async (_params: unknown): Promise<unknown> => empty);
    await expect(prepareSmartKpiResponse({ input: await input(), providerId: "openai_compatible" }, new AbortController().signal, "http://localhost:3000", { provider: async () => ({ completeStructured }) as unknown as AiProvider })).resolves.toEqual(empty);
    expect(completeStructured).toHaveBeenCalledTimes(1);
  });
  it("rejects otherwise-valid late success after waiting for terminal completion", async () => {
    const data = await input(); vi.useFakeTimers(); let finish!: (value: unknown) => void, announce = () => {};
    const started = new Promise<void>(resolve => { announce = resolve; });
    const pending = prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig: { backendId: "codex_subscription" }, timeoutMs: 20 }, new AbortController().signal,
      "http://localhost:3000", { provider: async () => ({ completeStructured: async () => new Promise(resolve => { finish = resolve; announce(); }) }) as unknown as AiProvider }); void pending.catch(() => {});
    await started;
    await vi.advanceTimersByTimeAsync(25); finish(empty); await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
  });
  it("owns one host workspace lane across callers and retains unknown cleanup across reload-equivalent requests", async () => {
    const data = await input(), providerConfig = { backendId: "codex_subscription", model: "selected" }; let finish!: (result: unknown) => void;
    const first = prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig }, new AbortController().signal, "http://localhost:3000", { provider: async () => ({ completeStructured: async () => new Promise(resolve => { finish = resolve; }) }) as unknown as AiProvider });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await expect(prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig }, new AbortController().signal, "http://localhost:3000")).rejects.toMatchObject({ code: "PREPARATION_IN_PROGRESS" });
    const busy = await suggestions(new Request("http://localhost:3000/api/ai/suggestions", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: data, providerId: "local_runner", providerConfig: { ...providerConfig, model: "new-selection" } })
    }));
    expect(busy.status).toBe(409);
    await expect(busy.json()).resolves.toMatchObject({ error: { code: "PREPARATION_IN_PROGRESS" } });
    finish(empty); await first;
    await expect(prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig }, new AbortController().signal, "http://localhost:3000", { provider: async () => ({ completeStructured: async () => { throw Object.assign(new Error("unknown owned closure"), { code: "CLEANUP_UNCONFIRMED" }); } }) as unknown as AiProvider })).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" });
    const never = vi.fn();
    await expect(prepareSmartKpiResponse({ input: data, providerId: "local_runner", providerConfig }, new AbortController().signal, "http://localhost:3000", { provider: never })).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" }); expect(never).not.toHaveBeenCalled();
  });
});

describe("all Smart HTTP entries admit requests before trusted execution", () => {
  for (const [name, route] of [["suggestions", suggestions], ["run-task", generic], ["dev-runtime", development], ["suggestions/cancel", cancellation], ["suggestions/execution", execution]] as const) {
    it(`${name} accepts direct same-port local Host reconstruction but ignores forwarded authority`, async () => {
      vi.stubEnv("VDT_APP_MODE", "development_web");
      const url = `http://localhost:3192/api/ai/${name}`;
      const headers = { "content-type": "application/json", host: "127.0.0.1:3192", origin: "http://127.0.0.1:3192", "sec-fetch-site": "same-origin" };
      // An empty DTO must reach its own validator; none of these requests can
      // start inference, cancellation or an executable.
      const admitted = await route(new Request(url, { method: "POST", headers, body: "{}" }));
      expect(admitted.status).not.toBe(403);
      for (const overrides of [
        { origin: "https://hostile.example" },
        { "sec-fetch-site": "cross-site" },
        { host: "127.0.0.1:3193", origin: "http://127.0.0.1:3193" },
        { host: "evil.example:3192" },
        { host: "localhost:3192", "x-forwarded-host": "127.0.0.1:3192", forwarded: "host=127.0.0.1:3192" },
        { origin: "https://127.0.0.1:3192", "x-forwarded-proto": "https" }
      ]) expect((await route(new Request(url, { method: "POST", headers: { ...headers, ...overrides }, body: "{}" }))).status).toBe(403);
    });
    it(`${name} rejects hostile Origin and text/plain before parsing`, async () => {
      vi.stubEnv("VDT_APP_MODE", "development_web");
      for (const headers of [{ "content-type": "application/json", origin: "https://hostile.example" }, { "content-type": "text/plain", origin: "http://localhost:3000" }]) {
        const response = await route(new Request(`http://localhost:3000/api/ai/${name}`, { method: "POST", headers, body: "{}" }));
        expect(response.status).toBe(headers.origin === "https://hostile.example" ? 403 : 415);
      }
    });
    it(`${name} rejects oversized chunked bodies without materializing them all`, async () => {
      vi.stubEnv("VDT_APP_MODE", "development_web"); let cancelled = false;
      const stream = new ReadableStream({ start(c) { c.enqueue(new Uint8Array(513 * 1024)); }, cancel() { cancelled = true; } });
      const request = new Request(`http://localhost:3000/api/ai/${name}`, { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: stream, duplex: "half" } as RequestInit);
      expect((await route(request)).status).toBe(413); expect(cancelled).toBe(true);
    });
  }
  it("rejects a forged Local mode before reaching model capabilities or inference", async () => {
    const target = vi.spyOn(providerSecurity, "resolveProviderTarget");
    const invoke = vi.spyOn(pinnedProvider, "fetchPinnedProvider");
    const data = await input();
    const expectedExecution = { mode: "local", profileVersion: 1, providerId: "openai_compatible", modelId: "gpt-5-mini", modelRevision: null };
    for (const [route, task] of [[suggestions, {}], [generic, { taskType: "suggest_incoming_kpis" }]] as const) {
      const result = await route(new Request("http://localhost:3000/api/ai/test", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...task, input: data, expectedExecution, providerId: "openai_compatible",
          providerConfig: { baseUrl: "https://api.openai.com/v1", model: "gpt-5-mini", apiKey: "test-key", modelReasoning: "low" } })
      }));
      expect(result.status).toBe(route === suggestions ? 422 : 400);
    }
    expect(target).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("unknown cancellation IDs never acknowledge cleanup or reveal other preparation metadata", async () => {
    const response = await cancellation(new Request("http://localhost:3000/api/ai/suggestions/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId: crypto.randomUUID() }) }));
    expect(response.status).toBe(404); const payload = await response.json(); expect(payload.cleanupConfirmed).not.toBe(true); expect(payload).toMatchObject({ error: { code: "RUN_NOT_FOUND" } });
    expect(Object.keys(payload)).toEqual(["ok", "error"]);
  });
  it("generic/development entries additionally enforce the compact Smart body limit", async () => {
    vi.stubEnv("VDT_APP_MODE", "development_web");
    for (const [route, body] of [[generic, { taskType: "suggest_incoming_kpis", input: { padding: "x".repeat(SMART_HTTP_BODY_BYTES + 1) } }], [development, { operation: "complete", request: { taskType: "suggest_incoming_kpis", input: { padding: "x".repeat(SMART_HTTP_BODY_BYTES + 1) } } }]] as const) {
      expect((await route(new Request("http://localhost:3000/api/ai/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))).status).toBe(413);
    }
  });
  it("bounds a stalled request body independently of execution and cancels the reader", async () => {
    vi.useFakeTimers(); let cancelled = false;
    const request = new Request("http://localhost:3000/api/ai/suggestions", { method: "POST", headers: { "content-type": "application/json" }, body: new ReadableStream({ cancel() { cancelled = true; } }), duplex: "half" } as RequestInit);
    const pending = readAiRouteBody(request); void pending.catch(() => {}); await vi.advanceTimersByTimeAsync(2001);
    await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" }); expect(cancelled).toBe(true);
  });
});
