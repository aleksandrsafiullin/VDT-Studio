import { awaitProviderSettlement, readBoundedText } from "@vdt-studio/ai-harness/browser";
import { buildKpiSuggestionTaskInput, kpiCanonicalJson, kpiContentHash, materializeKpiSuggestion, validateKpiSuggestionModelOutput,
  type KpiSuggestionExecutionIdentity } from "@vdt-studio/vdt-core";
import { apiKeyScope } from "./api-key-persistence";
import { IndexedDbApiKeyVault, type ApiKeyVault } from "./api-key-vault";
import { resolveExecutionSettings } from "./execution-mode-resolver";
import { resolveVdtAppMode, type VdtAppMode } from "./app-mode";
import { createAiExecutionClient, resolveDesktopSmartExecution, type AiExecutionClient } from "./ai-execution-client";
import type { ExecutionSettings } from "./execution-mode-catalog";
import { FAST_LOCAL_REASONING, resolveLocalReasoning } from "@vdt-studio/model-bridge/reasoning";
import type { SmartHarnessHostIdentity } from "./smart-kpi-host-identity";
import type { SmartKpiSchedulerOptions } from "./smart-kpi-scheduler";
import { resolveSmartKpiSettings } from "./smart-kpi-settings";
import { taskExecutionAssertion } from "./task-execution-expectation";
import { SMART_KPI_FAILURE_REASONS } from "./smart-kpi-errors";
import type { PublicAgentExecutionBindingSummary } from "./agent-client";
import { prepareAppleNativeAgentBinding } from "./apple-native-client";
import { APPLE_SMART_FOREGROUND_TIMEOUT_MS, OLLAMA_SMART_FOREGROUND_TIMEOUT_MS, SMART_METADATA_RESPONSE_GRACE_MS, SMART_RUNNER_METADATA_TIMEOUT_MS, SMART_WEB_METADATA_TIMEOUT_MS, SMART_WEB_ROUTE_GRACE_MS } from "./smart-kpi-metadata";

const error = (code: string) => Object.assign(new Error(code === "CLEANUP_UNCONFIRMED" ? "Preparation transport cleanup is unconfirmed."
  : code === "STALE_SKILL" ? "The selected modelling skill changed. Refresh Suggested KPI to use the current Context selection."
  : code === "REASONING_UNSUPPORTED" ? "The selected model does not support this Suggested KPI reasoning setting. Choose another model or explicitly select Provider default in Execution mode."
  : code === "CREDENTIAL_IDENTITY_UNVERIFIED" ? "This host cannot verify changes to the selected CLI credential source. Recheck the CLI sign-in or choose another connection."
  : SMART_KPI_FAILURE_REASONS[code] ?? "Smart preparation could not complete."), { code });
export interface SmartKpiClientOptions {
  vault?: ApiKeyVault; fetch?: typeof fetch; appMode?: VdtAppMode; executionClient?: Pick<AiExecutionClient, "complete">;
  pairingToken?: string; now?: () => number; signal?: AbortSignal;
  /** A stable descriptor admitted by the selected host/runner, never a model. */
  cliBinding?: SmartHarnessHostIdentity;
}
export interface SmartKpiPreparedSelection {
  execution: KpiSuggestionExecutionIdentity;
  ollamaForegroundMs?: number;
  modelResolution: "exact" | "host_default_alias";
  prepare: SmartKpiSchedulerOptions["prepare"];
  /** Action-time settings/host admission check; never a model request. */
  revalidate(settings: ExecutionSettings): Promise<boolean>;
}

/** Resolve once per selected settings/credential change, before hover. Secrets
 * stay in this closure and the existing vault; scheduler/cache see only identity. */
export async function createSmartKpiPreparedSelection(settings: ExecutionSettings, options: SmartKpiClientOptions = {}): Promise<SmartKpiPreparedSelection> {
  options.signal?.throwIfAborted();
  const smartSettings = resolveSmartKpiSettings(settings);
  const resolved = resolveExecutionSettings(smartSettings), config = { ...resolved.providerConfig }, fetcher = options.fetch ?? globalThis.fetch;
  const local = resolved.providerId === "local_runner", backendId = local ? String(config.backendId ?? "") : resolved.providerId;
  const cli = backendId.endsWith("_subscription"), mode = options.appMode ?? resolveVdtAppMode();
  if (resolved.providerId === "mock" || resolved.providerId === "apple_foundation_models" || local && !cli && !["ollama", "lm_studio", "vllm"].includes(backendId)) throw error("SUGGESTIONS_UNAVAILABLE");
  const ownedOllama = local && backendId === "ollama" && !options.pairingToken && (mode === "desktop" || mode === "development_web");
  const requestedTimeout = (settings.timeoutSec ?? (ownedOllama ? OLLAMA_SMART_FOREGROUND_TIMEOUT_MS / 1000 : cli ? 30 : 15)) * 1000;
  if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout <= 0) throw error("INVALID_TIMEOUT");
  const timeoutMs = Math.min(requestedTimeout, cli ? 30_000 : 15_000);
  const ollamaForegroundMs = Math.min(requestedTimeout, OLLAMA_SMART_FOREGROUND_TIMEOUT_MS);
  config.timeoutMs = timeoutMs;
  let identity: KpiSuggestionExecutionIdentity, resolution: SmartKpiPreparedSelection["modelResolution"] = "exact", revalidateCredential = async () => {};
  if (local) {
    const runner = new URL(String(config.runnerUrl));
    if (!["http:", "https:"].includes(runner.protocol) || runner.username || runner.password || runner.search || runner.hash || !["localhost", "127.0.0.1", "[::1]"].includes(runner.hostname) || runner.pathname !== "/") throw error("SUGGESTIONS_UNAVAILABLE");
    if (options.pairingToken) config.pairingToken = options.pairingToken;
    if (cli || config.modelReasoning === FAST_LOCAL_REASONING) {
      let binding = cli ? options.cliBinding : undefined;
      if (!binding) {
        if (mode === "desktop" && !options.pairingToken) {
          binding = await resolveDesktopSmartExecution({ backendId, timeoutMs: Math.min(timeoutMs, 5000), ...(config.model ? { model: String(config.model) } : {}), ...(config.modelReasoning !== undefined ? { modelReasoning: config.modelReasoning as boolean | string | number } : {}) }, options.signal ? { signal: options.signal } : {});
        } else {
          const metadataLimit = options.pairingToken ? SMART_RUNNER_METADATA_TIMEOUT_MS : SMART_WEB_METADATA_TIMEOUT_MS;
          const admissionMs = Math.min(timeoutMs, metadataLimit);
          const grace = mode === "development_web" && !options.pairingToken ? SMART_WEB_ROUTE_GRACE_MS : SMART_METADATA_RESPONSE_GRACE_MS;
          const deadline = AbortSignal.timeout(admissionMs + grace);
          const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
          const destination = options.pairingToken ? `${String(config.runnerUrl).replace(/\/$/, "")}/v1/smart-execution` : "/api/ai/suggestions/execution";
          try {
            const response = await awaitProviderSettlement(fetcher(destination, {
              method: "POST", redirect: "error",
              headers: { "content-type": "application/json", ...(options.pairingToken ? { authorization: `Bearer ${options.pairingToken}` } : {}) },
              body: JSON.stringify({ backendId, timeoutMs: admissionMs, ...(config.model ? { model: config.model } : {}),
                ...(config.modelReasoning !== undefined ? { modelReasoning: config.modelReasoning } : {}) }),
              signal
            }), signal);
            const payload = JSON.parse(await readBoundedText(response, 8 * 1024, "Smart identity", signal, true));
            if (!response.ok || !payload.ok) throw error(
              ["CLEANUP_UNCONFIRMED", "REASONING_UNSUPPORTED", "CREDENTIAL_IDENTITY_UNVERIFIED", "METADATA_TIMEOUT"].includes(payload.error?.code)
                ? payload.error.code : "SUGGESTIONS_UNAVAILABLE"
            );
            binding = payload.identity;
          } catch (failure) {
            options.signal?.throwIfAborted();
            if (deadline.aborted && (failure as { code?: string })?.code !== "CLEANUP_UNCONFIRMED") throw error("METADATA_TIMEOUT");
            throw failure;
          }
        }
      }
      if (!binding || binding.backendId !== backendId || !binding.modelId || !binding.requestModel || !binding.bindingVersion || !binding.credentialEpoch
        || !["exact", "host_default_alias"].includes(binding.modelResolution)
        || !cli && (binding.modelId !== config.model || binding.requestModel !== config.model || binding.modelResolution !== "exact")
        || smartSettings.cliModelSelection?.source === "custom" && binding.requestModel !== smartSettings.cliModelSelection.customModel) throw error("STALE_EXECUTION");
      config.model = binding.requestModel; resolution = binding.modelResolution;
      if (!cli) {
        const effective = resolveLocalReasoning({ values: binding.reasoningValues ?? [] }, FAST_LOCAL_REASONING).value;
        if (effective === undefined) delete config.modelReasoning;
        else config.modelReasoning = effective;
      }
      identity = { mode: cli ? "cli" : "local_model", backendId, modelId: binding.modelId, bindingVersion: await kpiContentHash([binding.bindingVersion, "smart-reasoning.v1", config.modelReasoning ?? null]), credentialEpoch: binding.credentialEpoch };
    } else {
      if (!config.model || typeof config.model !== "string") throw error("SUGGESTIONS_UNAVAILABLE");
      identity = { mode: "local_model", backendId, modelId: config.model,
        bindingVersion: await kpiContentHash(["smart-manifest-local-http.v1", backendId, config.runnerUrl ?? "managed", config.model, config.modelReasoning ?? null]), credentialEpoch: "manifest-no-credential.v1" };
    }
  } else {
    const scope = apiKeyScope(settings), key = settings.apiKey, vault = options.vault ?? new IndexedDbApiKeyVault();
    if (!scope || !key || !vault.identity || !config.model) throw error("SUGGESTIONS_UNAVAILABLE");
    const credentialEpoch = await vault.identity(scope, key);
    revalidateCredential = async () => { try { if (await vault.identity!(scope, key) !== credentialEpoch) throw error("STALE_EXECUTION"); } catch { throw error("STALE_EXECUTION"); } };
    identity = { mode: "api", backendId, modelId: String(config.model), credentialEpoch,
      bindingVersion: await kpiContentHash(["smart-api-protocol.v1", scope, config.apiVersion ?? null, config.anthropicVersion ?? null, config.modelReasoning ?? null]) };
  }
  const execution = Object.freeze(identity), key = kpiCanonicalJson(execution);
  const readmitOptions = { ...options }; delete readmitOptions.cliBinding; delete readmitOptions.signal;
  return { execution, ...(ownedOllama ? { ollamaForegroundMs } : {}), modelResolution: resolution, revalidate: async current => {
    try { return kpiCanonicalJson((await createSmartKpiPreparedSelection(current, readmitOptions)).execution) === key; }
    catch { return false; }
  }, prepare: async ({ context, execution: expected, signal, foreground }) => {
    if (kpiCanonicalJson(expected) !== key) throw error("STALE_EXECUTION");
    signal.throwIfAborted(); await revalidateCredential(); signal.throwIfAborted(); const input = buildKpiSuggestionTaskInput(context);
    const explicit = ownedOllama && foreground === true;
    const budget = explicit ? ollamaForegroundMs : timeoutMs;
    const providerConfig = { ...config, timeoutMs: budget };
    let output: unknown;
    if (local && mode === "desktop") {
      // IPC complete remains pending until the same sidecar execution returns;
      // cancellation cannot release the slot on the ai_cancel write alone.
      const client = options.executionClient ?? createAiExecutionClient("desktop", fetcher);
      const result = await client.complete({ taskType: "suggest_incoming_kpis", input, providerId: "local_runner", providerConfig }, { signal, ...(explicit ? { smartForeground: true } : {}) });
      if (result.kind !== "suggestions") throw error("INVALID_RESPONSE"); output = result.result;
    } else output = await prepareSmartThroughHttp(fetcher, { input, providerId: resolved.providerId, providerConfig, timeoutMs: budget, ...(explicit ? { foreground: true } : {}) }, signal,
      mode === "development_web" && cli && !options.pairingToken ? SMART_WEB_ROUTE_GRACE_MS : 0);
    signal.throwIfAborted(); const validated = validateKpiSuggestionModelOutput(output);
    if (validated.status === "empty") return { status: "empty", reason: validated.rationale, limitations: validated.limitations };
    return materializeKpiSuggestion(output, context, { requestId: crypto.randomUUID(), proposalId: crypto.randomUUID(), now: new Date((options.now ?? Date.now)()).toISOString(), execution });
  } };
}

/** Apple is selected independently by the caller. This uses the same
 * authenticated host and cancellation receipts as other HTTP preparations. */
export async function createAppleNativeSmartSelection(
  selected: PublicAgentExecutionBindingSummary,
  isCurrentSelection: (settings: ExecutionSettings) => boolean,
  options: Pick<SmartKpiClientOptions, "fetch" | "now"> = {}
): Promise<SmartKpiPreparedSelection> {
  const { appleIdentity, admission } = selected;
  if (!appleIdentity || admission?.mode !== "local" || admission.providerId !== "apple_foundation_models"
    || selected.backendId !== admission.providerId || selected.modelId !== admission.modelId) throw error("STALE_EXECUTION");
  const fetcher = options.fetch ?? globalThis.fetch;
  const execution = Object.freeze({
    mode: "local_model" as const, backendId: admission.providerId, modelId: admission.modelId,
    // The host binding covers the exact model, revision, profile, locale and tool catalog.
    bindingVersion: await kpiContentHash(["apple-native-v2", selected.bindingId]),
    credentialEpoch: "apple-no-credential.v1"
  });
  const key = kpiCanonicalJson(execution);
  const expectedExecution = {
    mode: admission.mode, profileVersion: admission.profileVersion, providerId: admission.providerId,
    modelId: admission.modelId, modelRevision: admission.modelRevision
  };
  return {
    execution, modelResolution: "exact",
    async revalidate(settings) {
      if (!isCurrentSelection(settings)) return false;
      try {
        const current = await prepareAppleNativeAgentBinding(appleIdentity.locale, AbortSignal.timeout(10_000), fetcher);
        return current.bindingId === selected.bindingId && isCurrentSelection(settings);
      } catch { return false; }
    },
    async prepare({ context, execution: expected, signal }) {
      if (kpiCanonicalJson(expected) !== key) throw error("STALE_EXECUTION");
      const output = await prepareSmartThroughHttp(fetcher, {
        input: buildKpiSuggestionTaskInput(context), providerId: selected.backendId,
        providerConfig: { bindingId: selected.bindingId }, timeoutMs: APPLE_SMART_FOREGROUND_TIMEOUT_MS, expectedExecution
      }, signal, 500);
      const validated = validateKpiSuggestionModelOutput(output);
      if (validated.status === "empty") return { status: "empty", reason: validated.rationale, limitations: validated.limitations };
      return materializeKpiSuggestion(validated, context, {
        requestId: crypto.randomUUID(), proposalId: crypto.randomUUID(), now: new Date((options.now ?? Date.now)()).toISOString(), execution
      });
    }
  };
}

export async function prepareSmartThroughHttp(fetcher: typeof fetch, body: Record<string, unknown>, caller: AbortSignal, responseGraceMs = 0): Promise<unknown> {
  caller.throwIfAborted(); const requestId = crypto.randomUUID(), controller = new AbortController();
  const assertion = body.expectedExecution === undefined ? taskExecutionAssertion(body.providerId, body.providerConfig) : {};
  const duration = Number(body.timeoutMs) + responseGraceMs, endGrace = 2_500;
  let terminal = false, timedOut = false, cancellation: Promise<void> | undefined;
  const reconcile = async () => {
    const end = Date.now() + endGrace;
    while (Date.now() < end) {
      try {
        const signal = AbortSignal.timeout(Math.max(1, end - Date.now()));
        const response = await awaitProviderSettlement(fetcher("/api/ai/suggestions/cancel", { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ requestId }), signal }), signal);
        const payload = JSON.parse(await readBoundedText(response, 8 * 1024, "Smart cancel", signal, true));
        if (payload.requestId === requestId && payload.cleanupConfirmed === true) { terminal = true; controller.abort(); return; }
        if (payload.cleanupConfirmed === false || payload.error?.code === "CLEANUP_UNCONFIRMED") throw error("CLEANUP_UNCONFIRMED");
        if (terminal) return;
        if (response.status !== 404) throw error("CLEANUP_UNCONFIRMED");
      } catch (failure) { if ((failure as { code?: string })?.code === "CLEANUP_UNCONFIRMED") throw failure; }
      if (terminal) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (!terminal) throw error("CLEANUP_UNCONFIRMED");
  };
  const cancel = () => { cancellation ??= reconcile().catch(failure => { controller.abort(); throw failure; }); void cancellation.catch(() => {}); };
  caller.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; cancel(); }, duration);
  const hard = setTimeout(() => controller.abort(), duration + endGrace + 1_250);
  try {
    const response = await awaitProviderSettlement(fetcher("/api/ai/suggestions", { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, ...assertion, requestId }), signal: controller.signal }), controller.signal);
    const payload = JSON.parse(await readBoundedText(response, 64 * 1024, "Smart preparation", controller.signal, true));
    if (payload.error?.code === "CLEANUP_UNCONFIRMED") throw error("CLEANUP_UNCONFIRMED");
    terminal = true; if (cancellation) await cancellation;
    if (caller.aborted || timedOut) throw error(timedOut ? "TIMEOUT" : "CANCELLED");
    if (!response.ok || !payload.ok) throw error(["STALE_SKILL", "SUGGESTIONS_UNAVAILABLE", "NOT_A_DECOMPOSITION", "TIMEOUT", "CREDENTIAL_IDENTITY_UNVERIFIED", ...Object.keys(SMART_KPI_FAILURE_REASONS)].includes(payload.error?.code) ? payload.error.code : "PREPARATION_FAILED");
    return validateKpiSuggestionModelOutput(payload.result);
  } catch (failure) {
    if ((failure as { code?: string })?.code === "CLEANUP_UNCONFIRMED") throw failure;
    if (!terminal) { cancel(); await cancellation; }
    if (caller.aborted || timedOut) throw error(timedOut ? "TIMEOUT" : "CANCELLED"); throw failure;
  } finally { clearTimeout(timer); clearTimeout(hard); caller.removeEventListener("abort", cancel); controller.abort(); }
}
