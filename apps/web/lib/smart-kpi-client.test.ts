import { afterEach, describe, expect, it, vi } from "vitest";
import { buildKpiSuggestionContext, createSmartKpiMeasuredFixture, kpiCanonicalJson, kpiSuggestionCacheKey, KPI_SUGGESTION_RECIPES } from "@vdt-studio/vdt-core";
import { IndexedDbApiKeyVault, encryptApiKey, type ApiKeyRecordStorage, type EncryptedApiKey } from "./api-key-vault";
import { apiKeyScope } from "./api-key-persistence";
import { applyGatewayPreset, applyLocalRunnerPreset, DEFAULT_EXECUTION_SETTINGS, type ExecutionSettings } from "./execution-mode-catalog";
import { createAppleNativeSmartSelection, createSmartKpiPreparedSelection, prepareSmartThroughHttp } from "./smart-kpi-client";
import { DesktopAiExecutionClient, resolveDesktopSmartExecution } from "./ai-execution-client";
import { cancelSmartKpiPreparation, prepareSmartKpiResponse } from "./smart-kpi-service";
import type { PublicAgentExecutionBindingSummary } from "./agent-client";
import type { AiProvider } from "@vdt-studio/ai-harness";
import { updateSmartKpiPreferences } from "./smart-kpi-settings";
import { configureLocalReasoning } from "./execution-category";

const empty = { status: "empty", rationale: "No reviewed immediate decomposition.", limitations: [], groups: [] };
const ready = { status: "ready", rationale: "Productive time and rate are measurable operating inputs.", limitations: [], groups: [{ id: "context", title: "Operating inputs", selectionMode: "all", requiredKeys: ["hours", "rate"], formula: "hours * rate", recipeId: null, limitations: [], children: [
  { key: "hours", conceptKey: "productive_time", name: "Productive time", unit: "h/month", description: null, existingNodeId: null },
  { key: "rate", conceptKey: "production_rate", name: "Production rate", unit: "t/h", description: null, existingNodeId: null }
] }] };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const context = (personalisation?: { userInstructions: string }) => buildKpiSuggestionContext(createSmartKpiMeasuredFixture(), { workspaceId: "client_qa", vdtId: null, targetNodeId: "measured_output", period: { key: "2026-10", grain: "month" }, ...(personalisation ? { personalisation } : {}) });
const apiSettings = (): ExecutionSettings => ({ ...applyGatewayPreset({ ...DEFAULT_EXECUTION_SETTINGS, executionMode: "byok" }, "openai-default"), apiKey: "synthetic-a", model: "selected", timeoutSec: 2 });
const cliSettings = (): ExecutionSettings => ({ ...applyLocalRunnerPreset({ ...DEFAULT_EXECUTION_SETTINGS, executionMode: "local_cli", selectedCliAgentId: "codex" }, "custom_cli_json"), cliModelSelection: { source: "custom", customModel: "selected" }, timeoutSec: 2 });
const binding = { backendId: "codex_subscription" as const, requestModel: "selected", modelId: "selected", modelResolution: "exact" as const, bindingVersion: "stable-cli-v1", credentialEpoch: "stable-host-epoch" };
function records() {
  const map = new Map<string, EncryptedApiKey>();
  const signature = (v: EncryptedApiKey | undefined) => v ? [v.identityEpoch, Buffer.from(v.iv).toString("hex"), Buffer.from(v.ciphertext).toString("hex")].join(":") : "absent";
  const storage: ApiKeyRecordStorage = { read: async scope => structuredClone(map.get(scope)), compareAndSet: async (scope, expected, next) => {
    if (signature(map.get(scope)) !== signature(expected)) return false;
    if (next) map.set(scope, structuredClone(next)); else map.delete(scope); return true;
  } };
  return { map, storage, vault: new IndexedDbApiKeyVault("smart-qa", storage) };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("stable credential and selection identities", () => {
  it.each(["INCOMPLETE_OUTPUT", "PROVIDER_AUTH", "PROVIDER_QUOTA", "UNIT_MISMATCH"])("preserves actionable %s without returning upstream secrets", async code => {
    await expect(prepareSmartThroughHttp(async () => json({ ok: false, error: { code, message: "upstream-secret" } }, 422), { timeoutMs: 1000 }, new AbortController().signal))
      .rejects.toMatchObject({ code });
    const result = await prepareSmartThroughHttp(async () => json({ ok: false, error: { code, message: "upstream-secret" } }, 422), { timeoutMs: 1000 }, new AbortController().signal).catch(error => error);
    if (!(result instanceof Error)) throw new Error("Expected a classified Smart failure.");
    expect(result.message).not.toContain("upstream-secret");
    expect(result.message).not.toBe("Smart preparation could not complete.");
  });
  it.each(["REASONING_UNSUPPORTED", "CREDENTIAL_IDENTITY_UNVERIFIED"])("preserves actionable %s admission errors through HTTP and native metadata", async code => {
    await expect(createSmartKpiPreparedSelection(cliSettings(), { appMode: "development_web", fetch: async () => json({ ok: false, error: { code } }, 503) })).rejects.toMatchObject({ code });
    await expect(resolveDesktopSmartExecution({ backendId: "vibe_subscription", timeoutMs: 1000 }, { invoke: async () => ({ ok: false, error: { code } }) })).rejects.toMatchObject({ code });
    const native = resolveDesktopSmartExecution({ backendId: "vibe_subscription", timeoutMs: 1000 }, { invoke: async () => { throw `${code}: private provider diagnostic`; } });
    await expect(native).rejects.toMatchObject({ code, message: "Selected native Smart metadata is unavailable." });
  });
  it("uses native metadata IPC for initial admission and revalidation without relative HTTP", async () => {
    const invoke = vi.fn(async (command: string) => { expect(command).toBe("ai_smart_execution"); return { ok: true, identity: binding }; });
    vi.stubGlobal("__TAURI__", { core: { invoke } }); const fetch = vi.fn();
    const selected = await createSmartKpiPreparedSelection(cliSettings(), { appMode: "desktop", fetch });
    expect(selected.execution.modelId).toBe("selected"); expect(await selected.revalidate(cliSettings())).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(2); expect(fetch).not.toHaveBeenCalled();
  });
  it("native metadata waits terminal cleanup after cancel and rejects a late successful identity", async () => {
    const controller = new AbortController(); let close!: (value: unknown) => void, settled = false;
    const invoke = vi.fn(async (command: string) => command === "ai_cancel" ? undefined : new Promise(resolve => { close = resolve; }));
    const pending = resolveDesktopSmartExecution({ backendId: "codex_subscription", model: "selected", timeoutMs: 2000 }, { signal: controller.signal, invoke }).finally(() => { settled = true; }); void pending.catch(() => {});
    controller.abort(); await Promise.resolve(); expect(settled).toBe(false); expect(invoke).toHaveBeenCalledWith("ai_cancel", expect.anything());
    close({ ok: true, identity: binding }); await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });
  it("native metadata preserves unknown cleanup and bounds a noncooperative invocation", async () => {
    vi.useFakeTimers(); const pending = resolveDesktopSmartExecution({ backendId: "codex_subscription", timeoutMs: 20 }, { invoke: async () => new Promise(() => {}) }); void pending.catch(() => {});
    await vi.advanceTimersByTimeAsync(2521); await expect(pending).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" });
  });
  it("reuses passive reload/rehydration and rotates replacement/removal/restoration epochs", async () => {
    const { storage, vault } = records(); await vault.write("scope", "synthetic-a");
    const first = await vault.identity("scope", "synthetic-a"), reopened = new IndexedDbApiKeyVault("smart-qa", storage);
    await expect(reopened.read("scope")).resolves.toBe("synthetic-a"); await reopened.write("scope", "synthetic-a");
    await expect(reopened.identity("scope", "synthetic-a")).resolves.toBe(first);
    await reopened.write("scope", "synthetic-b"); expect(await reopened.identity("scope", "synthetic-b")).not.toBe(first);
    await reopened.remove("scope"); await expect(reopened.identity("scope", "synthetic-a")).rejects.toThrow();
    await reopened.write("scope", "synthetic-a"); expect(await reopened.identity("scope", "synthetic-a")).not.toBe(first);
  });
  it("CAS migration cannot resurrect a credential deleted while metadata admission waited", async () => {
    const { storage, map } = records(), legacy = await encryptApiKey("scope", "synthetic-a"); delete legacy.identityEpoch; map.set("scope", legacy);
    let release!: () => void, waiting = false;
    const guarded: ApiKeyRecordStorage = { read: storage.read, compareAndSet: async (scope, previous, next) => {
      if (previous && !previous.identityEpoch && next?.identityEpoch) { waiting = true; await new Promise<void>(resolve => { release = resolve; }); }
      return storage.compareAndSet(scope, previous, next);
    } };
    const vault = new IndexedDbApiKeyVault("smart-qa", guarded), pending = vault.identity("scope", "synthetic-a"); void pending.catch(() => {});
    await vi.waitFor(() => expect(waiting).toBe(true)); await vault.remove("scope"); release();
    await expect(pending).rejects.toThrow("not ready"); expect(map.has("scope")).toBe(false);
  });
  it("prepared callback uses selected destination/model and cache identity survives re-admission", async () => {
    const { vault, storage } = records(), settings = apiSettings(), scope = apiKeyScope(settings)!; await vault.write(scope, settings.apiKey!);
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => json({ ok: true, result: ready }));
    const selected = await createSmartKpiPreparedSelection(settings, { vault, fetch, appMode: "development_web" });
    const reopened = await createSmartKpiPreparedSelection(settings, { vault: new IndexedDbApiKeyVault("smart-qa", storage), fetch, appMode: "development_web" });
    const ctx = await context({ userInstructions: "Use Russian labels.\n\nUse fiscal periods." });
    expect(kpiSuggestionCacheKey(ctx, KPI_SUGGESTION_RECIPES.version, selected.execution)).toBe(kpiSuggestionCacheKey(ctx, KPI_SUGGESTION_RECIPES.version, reopened.execution));
    expect(kpiCanonicalJson(selected.execution)).not.toContain(settings.apiKey);
    const proposal = await selected.prepare({ context: ctx, execution: selected.execution, signal: new AbortController().signal });
    expect(proposal).toMatchObject({ origin: { kind: "model", execution: selected.execution }, groups: [{ children: [{ name: "Productive time" }, { name: "Production rate" }] }] });
    const payload = JSON.parse(String(fetch.mock.calls[0]![1]?.body)); expect(payload.providerConfig).toMatchObject({ model: "selected", apiKey: "synthetic-a", baseUrl: "https://api.openai.com/v1", timeoutMs: 2000 });
    expect(payload.expectedExecution).toEqual({ mode: "api_keys", profileVersion: 1, providerId: "openai_compatible", modelId: "selected", modelRevision: null });
    expect(payload.input.context.personalisation).toEqual(ctx.personalisation);
    await expect(selected.prepare({ context: ctx, execution: { ...selected.execution, credentialEpoch: "changed" }, signal: new AbortController().signal })).rejects.toMatchObject({ code: "STALE_EXECUTION" });
    const changed = await createSmartKpiPreparedSelection({ ...settings, model: "different" }, { vault, fetch }); expect(changed.execution.modelId).toBe("different");
    await vault.write(scope, "synthetic-b"); const replaced = await createSmartKpiPreparedSelection({ ...settings, apiKey: "synthetic-b" }, { vault, fetch }); expect(replaced.execution.credentialEpoch).not.toBe(selected.execution.credentialEpoch);
  });
  it("keeps Apple Smart cache entries separate when the host binding changes on the same OS and locale", async () => {
    const oldBinding: PublicAgentExecutionBindingSummary = {
      appleIdentity: { osBuild: "26A434", locale: "en-US" },
      admission: { mode: "local", providerId: "apple_foundation_models", profileVersion: 1,
        modelId: "SystemLanguageModel.default", modelRevision: null },
      bindingId: "apple_native_old", executionProfile: "model_agent", engineId: "model_agent",
      engineAdapterId: "apple-native-guided-v1", backendId: "apple_foundation_models", modelId: "SystemLanguageModel.default"
    };
    const newBinding = { ...oldBinding, bindingId: "apple_native_new" };
    const fetch = vi.fn(async () => json({ ok: true, binding: newBinding }));
    const settings = DEFAULT_EXECUTION_SETTINGS;
    const oldSelection = await createAppleNativeSmartSelection(oldBinding, () => true, { fetch });
    const newSelection = await createAppleNativeSmartSelection(newBinding, () => true, { fetch });
    const reopened = await createAppleNativeSmartSelection(newBinding, () => true, { fetch });
    const ctx = await context();
    const cacheKey = ({ execution }: typeof oldSelection) => kpiSuggestionCacheKey(ctx, KPI_SUGGESTION_RECIPES.version, execution);
    expect(cacheKey(newSelection)).not.toBe(cacheKey(oldSelection));
    expect(cacheKey(reopened)).toBe(cacheKey(newSelection));
    await expect(oldSelection.revalidate(settings)).resolves.toBe(false);
    await expect(newSelection.revalidate(settings)).resolves.toBe(true);
    await expect(newSelection.prepare({ context: ctx, execution: oldSelection.execution, signal: new AbortController().signal }))
      .rejects.toMatchObject({ code: "STALE_EXECUTION" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("keeps explicit Apple Smart pending past 15s and waits for exact cancellation cleanup", async () => {
    const admission = { mode: "local", providerId: "apple_foundation_models", profileVersion: 1,
      modelId: "SystemLanguageModel.default", modelRevision: null } as const;
    const binding: PublicAgentExecutionBindingSummary = {
      admission, appleIdentity: { osBuild: "fixture", locale: "en-US" }, bindingId: "apple_native_fixture",
      executionProfile: "model_agent", engineId: "model_agent", engineAdapterId: "apple-native-guided-v1",
      backendId: admission.providerId, modelId: admission.modelId
    };
    let acknowledge!: () => void, requestId = "", announce!: () => void;
    const started = new Promise<void>(resolve => { announce = resolve; });
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (url === "/api/ai/suggestions") {
        expect(body).toMatchObject({ providerId: binding.backendId, providerConfig: { bindingId: binding.bindingId },
          expectedExecution: admission, timeoutMs: 30_000 });
        requestId = body.requestId;
        announce();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }
      expect(url).toBe("/api/ai/suggestions/cancel");
      expect(body).toEqual({ requestId });
      return new Promise<Response>(resolve => {
        acknowledge = () => resolve(json({ requestId, cleanupConfirmed: true }));
      });
    });
    const selected = await createAppleNativeSmartSelection(binding, () => true, { fetch });
    const ctx = await context();
    vi.useFakeTimers();
    const controller = new AbortController();
    let settled = false;
    const pending = selected.prepare({ context: ctx, execution: selected.execution, signal: controller.signal })
      .finally(() => { settled = true; });
    void pending.catch(() => {});
    await started;
    await vi.advanceTimersByTimeAsync(15_001);
    expect(fetch).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    acknowledge();
    await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });

  it("pins the separate Smart model/reasoning, invalidates stale selections and leaves chat untouched", async () => {
    const { vault } = records(), chat = apiSettings(); await vault.write(apiKeyScope(chat)!, chat.apiKey!);
    const model = { ...chat, smartKpiBySource: updateSmartKpiPreferences(chat, { model: "fast-smart" }) };
    const settings = { ...model, smartKpiBySource: updateSmartKpiPreferences(model, { reasoning: "low" }) };
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => json({ ok: true, result: ready }));
    const selected = await createSmartKpiPreparedSelection(settings, { vault, fetch });
    const changed = { ...settings, smartKpiBySource: updateSmartKpiPreferences(settings, { reasoning: "high" }) };
    const other = await createSmartKpiPreparedSelection(changed, { vault, fetch });
    expect(other.execution.modelId).toBe("fast-smart");
    expect(other.execution.bindingVersion).not.toBe(selected.execution.bindingVersion);
    await expect(selected.revalidate(changed)).resolves.toBe(false);
    await selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal });
    const body = JSON.parse(String(fetch.mock.calls[0]![1]?.body));
    expect(body.providerConfig).toMatchObject({ model: "fast-smart", modelReasoning: "low" });
    expect(settings.model).toBe("selected");
  });
  it("distinguishes default Off from an explicitly saved Provider default in payload and cache identity", async () => {
    const { vault } = records(), settings = apiSettings(); await vault.write(apiKeyScope(settings)!, settings.apiKey!);
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => json({ ok: true, result: empty }));
    const off = await createSmartKpiPreparedSelection(settings, { vault, fetch });
    const provider = await createSmartKpiPreparedSelection({ ...settings, smartKpiBySource: updateSmartKpiPreferences(settings, { reasoning: null }) }, { vault, fetch });
    expect(provider.execution.bindingVersion).not.toBe(off.execution.bindingVersion);
    for (const selected of [off, provider]) await selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal });
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body)).providerConfig.modelReasoning).toBe(false);
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body)).providerConfig).not.toHaveProperty("modelReasoning");
  });
  it("passes the Smart model to CLI metadata and honors an explicit Off", async () => {
    const chat = cliSettings(), settings = { ...chat, smartKpiBySource: updateSmartKpiPreferences(chat, { model: "fast-cli" }) };
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => json({ ok: true, identity: { ...binding, requestModel: "fast-cli", modelId: "fast-cli" } }));
    const selected = await createSmartKpiPreparedSelection(settings, { fetch, appMode: "development_web" });
    expect(selected.execution.modelId).toBe("fast-cli");
    const initialPayload = JSON.parse(String(fetch.mock.calls[0]![1]?.body));
    expect(initialPayload).toMatchObject({ backendId: "codex_subscription", model: "fast-cli" });
    expect(initialPayload).not.toHaveProperty("modelReasoning");
    const off = { ...settings, smartKpiBySource: updateSmartKpiPreferences(settings, { reasoning: false }) };
    await createSmartKpiPreparedSelection(off, { fetch, appMode: "development_web" });
    expect(JSON.parse(String(fetch.mock.calls[1]![1]?.body))).toMatchObject({ model: "fast-cli", modelReasoning: false });
    expect(settings.cliModelSelection?.customModel).toBe("selected");
  });
  it.each([[false, 90, 15_000], [true, 90, 60_000], [true, 2, 2_000]] as const)(
    "limits Ollama foreground=%s with a user timeout of %s seconds to %s ms", async (foreground, timeoutSec, budget) => {
      const settings = { ...applyLocalRunnerPreset(DEFAULT_EXECUTION_SETTINGS, "ollama_openai"), localModel: "selected", timeoutSec };
      const sent: Record<string, unknown>[] = [];
      const selected = await createSmartKpiPreparedSelection(settings, { appMode: "development_web", fetch: async (url, init) => {
        if (url === "/api/ai/suggestions/execution") return json({ ok: true, identity: { ...binding, backendId: "ollama", reasoningValues: [false] } });
        sent.push(JSON.parse(String(init?.body)));
        return json({ ok: true, result: empty });
      } });
      await selected.prepare({ foreground, context: await context(), execution: selected.execution, signal: new AbortController().signal });
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ providerId: "local_runner", timeoutMs: budget, providerConfig: { backendId: "ollama", timeoutMs: budget } });
      expect(sent[0]?.foreground).toBe(foreground || undefined);
    });
  it("lets an explicit desktop Ollama request finish past 15 seconds while keeping a 60 second limit", async () => {
    const ctx = await context();
    vi.useFakeTimers();
    const invoke = vi.fn(async (command: string, payload?: Record<string, unknown>) => {
      expect(command).toBe("ai_complete");
      expect(payload?.request).toMatchObject({ backendId: "ollama", timeoutMs: 60_000, taskType: "suggest_incoming_kpis" });
      await new Promise(resolve => setTimeout(resolve, 32_000));
      return { ok: true, output: empty, run: { status: "succeeded" } };
    });
    const settings = { ...applyLocalRunnerPreset(DEFAULT_EXECUTION_SETTINGS, "ollama_openai"), localModel: "selected", timeoutSec: 90 };
    const selected = await createSmartKpiPreparedSelection(settings, { appMode: "desktop", executionClient: new DesktopAiExecutionClient(vi.fn(), invoke) });
    const pending = selected.prepare({ foreground: true, context: ctx, execution: selected.execution, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(32_001);
    await expect(pending).resolves.toMatchObject({ status: "empty" });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("pins Smart Fast independently and detects a change to the model's effective level", async () => {
    const settings = configureLocalReasoning(DEFAULT_EXECUTION_SETTINGS, {
      ...applyLocalRunnerPreset(DEFAULT_EXECUTION_SETTINGS, "ollama_openai"), localModel: "selected", timeoutSec: 2
    });
    let levels = ["high", "low"];
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async (url) => {
      if (url === "/api/ai/suggestions/execution") return json({ ok: true, identity: { ...binding, backendId: "ollama", reasoningValues: levels } });
      return json({ ok: true, result: empty });
    });
    const selected = await createSmartKpiPreparedSelection(settings, { fetch, appMode: "development_web" });
    await selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({ modelReasoning: "vdt-fast" });
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body)).providerConfig.modelReasoning).toBe("low");
    levels = ["high"];
    await expect(selected.revalidate(settings)).resolves.toBe(false);
  });
  it("never provisions credentials, changes backend, or uses an ephemeral identity fallback", async () => {
    const fetch = vi.fn();
    await expect(createSmartKpiPreparedSelection(apiSettings(), { vault: { read: async () => undefined, write: async () => {}, remove: async () => {} }, fetch })).rejects.toMatchObject({ code: "SUGGESTIONS_UNAVAILABLE" });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValue(Response.json({ ok: false }, { status: 503 }));
    await expect(createSmartKpiPreparedSelection({ ...cliSettings(), selectedCliAgentId: "claude" }, { fetch })).rejects.toMatchObject({ code: "SUGGESTIONS_UNAVAILABLE" });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[0]).toBe("/api/ai/suggestions/execution");
  });
  it.each(["codex", "cursor-agent", "claude", "copilot", "opencode", "hermes", "kiro", "custom-fixture"] as const)("admits the selected %s harness without switching providers", async id => {
    const backendId = id === "cursor-agent" ? "cursor_subscription" : `${id}_subscription`;
    const selected = await createSmartKpiPreparedSelection({ ...cliSettings(), selectedCliAgentId: id }, { cliBinding: { ...binding, backendId } });
    expect(selected.execution).toMatchObject({ mode: "cli", backendId });
  });
  it("preserves a genuine empty rationale and limitations from the selected API model", async () => {
    const { vault } = records(), settings = { ...apiSettings(), model: "gpt-6-luna" };
    await vault.write(apiKeyScope(settings)!, settings.apiKey!);
    const result = { ...empty, rationale: "Не хватает определения показателя для обоснованных дочерних KPI.", limitations: ["Уточните, включает ли показатель ожидание обслуживания."] };
    const fetch = vi.fn<(url: unknown, init?: RequestInit) => Promise<Response>>(async () => json({ ok: true, result }));
    const selected = await createSmartKpiPreparedSelection(settings, { vault, fetch, appMode: "development_web" });
    await expect(selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal }))
      .resolves.toEqual({ status: "empty", reason: result.rationale, limitations: result.limitations });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body)).providerConfig.model).toBe("gpt-6-luna");
  });
  it("does not relabel provider failures or rejected groups as an empty result", async () => {
    const { vault } = records(), settings = apiSettings(); await vault.write(apiKeyScope(settings)!, settings.apiKey!);
    for (const payload of [{ ok: false, error: { code: "INVALID_PROPOSAL" } }, { ok: true, result: { ...ready, groups: [] } },
      { ok: true, result: { ...empty, limitations: ["x".repeat(301)] } }]) {
      const fetch = vi.fn(async () => json(payload));
      const selected = await createSmartKpiPreparedSelection(settings, { vault, fetch, appMode: "development_web" });
      await expect(selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal })).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it("native complete stays pending after cancel until the same owned invocation returns", async () => {
    const controller = new AbortController(); let close!: (value: unknown) => void, settled = false;
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "ai_cancel") return undefined;
      expect(command).toBe("ai_complete"); expect(args?.request).toMatchObject({ taskType: "suggest_incoming_kpis", schemaId: "suggest-incoming-kpis-v1", model: "selected", timeoutMs: 2000 });
      return new Promise(resolve => { close = resolve; });
    });
    const fetch = vi.fn(), client = new DesktopAiExecutionClient(fetch, invoke);
    const selected = await createSmartKpiPreparedSelection(cliSettings(), { appMode: "desktop", executionClient: client, cliBinding: binding, fetch });
    const pending = selected.prepare({ context: await context(), execution: selected.execution, signal: controller.signal }).finally(() => { settled = true; }); void pending.catch(() => {});
    await vi.waitFor(() => expect(close).toBeTypeOf("function")); controller.abort(); await Promise.resolve();
    expect(invoke).toHaveBeenCalledWith("ai_cancel", expect.anything()); expect(settled).toBe(false); expect(fetch).not.toHaveBeenCalled();
    close({ ok: false, error: { code: "CANCELLED" }, run: { status: "cancelled" } }); await expect(pending).rejects.toMatchObject({ code: "CANCELLED" });
  });
  it("preserves native cleanup unknown and returns validated one-call native proposals", async () => {
    for (const unknown of [false, true]) {
      const invoke = vi.fn(async () => unknown ? { ok: false, error: { code: "CLEANUP_UNCONFIRMED" } } : { ok: true, output: ready, run: { status: "succeeded" } });
      const selected = await createSmartKpiPreparedSelection(cliSettings(), { appMode: "desktop", cliBinding: binding, executionClient: new DesktopAiExecutionClient(vi.fn(), invoke) });
      const pending = selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal });
      if (unknown) await expect(pending).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" }); else await expect(pending).resolves.toMatchObject({ origin: { execution: { mode: "cli", modelId: "selected" } } });
      expect(invoke).toHaveBeenCalledTimes(1);
    }
  });
  it("preserves genuine empty details through the same native completion path", async () => {
    const result = { ...empty, limitations: ["The existing measurements already cover all supported immediate contributors."] };
    const invoke = vi.fn(async () => ({ ok: true, output: result, run: { status: "succeeded" } }));
    const selected = await createSmartKpiPreparedSelection(cliSettings(), { appMode: "desktop", cliBinding: binding, executionClient: new DesktopAiExecutionClient(vi.fn(), invoke) });
    await expect(selected.prepare({ context: await context(), execution: selected.execution, signal: new AbortController().signal }))
      .resolves.toEqual({ status: "empty", reason: result.rationale, limitations: result.limitations });
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("never publishes native success arriving after deadline while terminal cleanup is awaited", async () => {
    const ctx = await context(); vi.useFakeTimers(); let close!: (value: unknown) => void;
    const invoke = vi.fn(async (command: string) => command === "ai_cancel" ? undefined : new Promise(resolve => { close = resolve; }));
    const selected = await createSmartKpiPreparedSelection({ ...cliSettings(), timeoutSec: 0.02 }, { appMode: "desktop", cliBinding: binding, executionClient: new DesktopAiExecutionClient(vi.fn(), invoke) });
    const pending = selected.prepare({ context: ctx, execution: selected.execution, signal: new AbortController().signal }); void pending.catch(() => {});
    await vi.advanceTimersByTimeAsync(25); expect(invoke).toHaveBeenCalledWith("ai_cancel", expect.anything());
    close({ ok: true, output: ready, run: { status: "succeeded" } }); await expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
  });
});

describe("browser-to-host terminal cancellation", () => {
  it("reconciles cancel-before-registration by the same requestId and awaits late owned termination", async () => {
    const controller = new AbortController(); let register!: () => void, cancelNotFound = 0, providerCalls = 0;
    const { buildKpiSuggestionTaskInput } = await import("@vdt-studio/vdt-core");
    const body = { input: buildKpiSuggestionTaskInput(await context()), providerId: "local_runner", providerConfig: { backendId: "codex_subscription" }, timeoutMs: 2000 };
    const fetch = vi.fn(async (url: unknown, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body));
      if (String(url).endsWith("/cancel")) {
        try { return json({ ok: true, ...await cancelSmartKpiPreparation(payload.requestId) }); }
        catch { cancelNotFound++; return json({ ok: false, error: { code: "RUN_NOT_FOUND" } }, 404); }
      }
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("HTTP closed", "AbortError")));
        register = () => { void prepareSmartKpiResponse(payload, new AbortController().signal, "http://localhost:3000", { provider: async () => ({ completeStructured: async (params: { signal: AbortSignal }) => {
          providerCalls++; return new Promise((_resolve, fail) => params.signal.addEventListener("abort", () => fail(Object.assign(new Error("closed"), { code: "CANCELLED" }))));
        } }) as unknown as AiProvider }).then(result => resolve(json({ ok: true, result })), failure => resolve(json({ ok: false, error: { code: failure.code } }, 409))); };
      });
    });
    let settled = false; const pending = prepareSmartThroughHttp(fetch, body, controller.signal).finally(() => { settled = true; }); void pending.catch(() => {});
    await vi.waitFor(() => expect(register).toBeTypeOf("function")); controller.abort(); await vi.waitFor(() => expect(cancelNotFound).toBeGreaterThan(0)); expect(settled).toBe(false);
    register(); await expect(pending).rejects.toMatchObject({ code: "CANCELLED" }); expect(providerCalls).toBe(1);
  });
  it("never interprets repeated404 without registration as positive cleanup proof", async () => {
    vi.useFakeTimers(); const controller = new AbortController();
    const fetch = vi.fn(async (url: unknown, init?: RequestInit) => String(url).endsWith("/cancel") ? json({ ok: false, error: { code: "RUN_NOT_FOUND" } }, 404)
      : new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("HTTP closed", "AbortError")))));
    const pending = prepareSmartThroughHttp(fetch, { timeoutMs: 5000 }, controller.signal); void pending.catch(() => {}); controller.abort();
    await vi.advanceTimersByTimeAsync(2600); await expect(pending).rejects.toMatchObject({ code: "CLEANUP_UNCONFIRMED" });
  });
});
