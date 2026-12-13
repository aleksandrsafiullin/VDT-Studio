import { isHarnessReasoningValue, LocalHttpRouteError } from "@vdt-studio/model-bridge";
import { randomUUID } from "node:crypto";
import { getSpeechRuntime } from "../speech/runtime";
import {
  LocalRuntimeError,
  cancelRuntimeRequest,
  checkRuntimeBackendReadiness,
  completeRuntime,
  createLocalRuntimeContext,
  detectRuntimeSubscriptionClis,
  getRuntimeRun,
  listRuntimeModels,
  openRuntimeProviderAuth,
  listRuntimeBackends,
  parseCompletionPayload,
  parseRuntimeBackendTestSelection,
  readRuntimeLocalHttpSelection,
  resolveSmartRuntimeExecution,
  runtimeHarnessSettings,
  type LocalRuntimeConfig,
  type LocalRuntimeContext,
  type RuntimeResult
} from "../server/runtime";
import {
  SIDECAR_PROTOCOL_VERSION,
  SidecarFrameDecoder,
  SidecarProtocolError,
  SidecarRequestTracker,
  serializeSidecarMessage,
  type JsonObject,
  type JsonValue,
  type SidecarCancelMessage,
  type SidecarMessage,
  type SidecarRequestMessage
} from "./protocol";

export interface SidecarRuntimeOptions {
  readonly runtimeConfig?: LocalRuntimeConfig;
  readonly stdin?: NodeJS.ReadStream;
  readonly stdout?: NodeJS.WriteStream;
  readonly stderr?: NodeJS.WriteStream;
  readonly nonce?: string;
}
const smartAdmissions = new WeakMap<LocalRuntimeContext, Map<string, AbortController>>();

export async function handleSidecarRequest(
  message: SidecarRequestMessage,
  context: LocalRuntimeContext
): Promise<{ readonly ok: true; readonly payload?: JsonValue } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }> {
  try {
    const result = await routeSidecarRequest(message, context);
    return runtimeResultToSidecarResult(result);
  } catch (error) {
    return { ok: false, error: normalizeSidecarRuntimeError(error) };
  }
}

export function handleSidecarCancel(message: SidecarCancelMessage, context: LocalRuntimeContext): void {
  const admission = smartAdmissions.get(context)?.get(message.requestId);
  if (admission) { admission.abort(); return; }
  cancelRuntimeRequest(message.requestId, context);
}

export function runLocalRuntimeSidecar(options: SidecarRuntimeOptions = {}): void {
  const stdin = options.stdin ?? process.stdin;
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const runtimeConfig = {
    ...(options.runtimeConfig ?? {}),
    auditSink: options.runtimeConfig?.auditSink ?? ((event) => {
      stderr.write(`${JSON.stringify({ event: "vdt_sidecar_audit", audit: event })}\n`);
    })
  };
  const context = createLocalRuntimeContext(runtimeConfig);
  const tracker = new SidecarRequestTracker();
  const decoder = new SidecarFrameDecoder({ requestTracker: tracker, direction: "host-to-sidecar" });
  const nonce = options.nonce ?? randomUUID();
  let ready = false;

  function write(message: SidecarMessage): void {
    stdout.write(serializeSidecarMessage(message));
  }

  function fail(error: unknown): void {
    const normalized = error instanceof SidecarProtocolError
      ? { code: error.code, message: error.message }
      : normalizeSidecarRuntimeError(error);
    stderr.write(`${JSON.stringify({ event: "vdt_sidecar_error", error: normalized })}\n`);
    process.exitCode = 1;
  }

  write({ protocolVersion: SIDECAR_PROTOCOL_VERSION, type: "hello", nonce });

  // A resident decoder holds its own pipes. Release it when the real host
  // disconnects even if a client never sent close_session.
  if (stdin === process.stdin) {
    const disconnect = () => { void getSpeechRuntime().shutdownCapture(); };
    stdin.once("end", disconnect);
    stdin.once("close", disconnect);
  }

  stdin.on("data", (chunk) => {
    let messages: SidecarMessage[];
    try {
      messages = decoder.push(chunk);
    } catch (error) {
      fail(error);
      return;
    }

    for (const message of messages) {
      if (!ready) {
        if (message.type !== "ready" || message.nonce !== nonce) {
          fail(new SidecarProtocolError("INVALID_MESSAGE", "Sidecar host did not complete the expected handshake."));
          continue;
        }
        ready = true;
        write({ protocolVersion: SIDECAR_PROTOCOL_VERSION, type: "event", event: "runtime_ready", payload: {} });
        continue;
      }

      if (message.type === "cancel") {
        try {
          handleSidecarCancel(message, context);
        } catch (error) {
          fail(error);
        }
        continue;
      }

      if (message.type !== "request") continue;

      void handleSidecarRequest(message, context)
        .then((result) => {
          tracker.completeRequest(message.requestId);
          write(result.ok
            ? {
              protocolVersion: SIDECAR_PROTOCOL_VERSION,
              type: "response",
              requestId: message.requestId,
              ok: true,
              ...(result.payload === undefined ? {} : { payload: result.payload })
            }
            : {
              protocolVersion: SIDECAR_PROTOCOL_VERSION,
              type: "response",
              requestId: message.requestId,
              ok: false,
              error: result.error
            });
        })
        .catch((error) => fail(error));
    }
  });
}

async function routeSidecarRequest(message: SidecarRequestMessage, context: LocalRuntimeContext): Promise<RuntimeResult> {
  if (message.method === "harness_settings") return runtimeHarnessSettings(message.payload, context);
  if (message.method === "speech") return { statusCode: 200, payload: await getSpeechRuntime().request(message.payload) };
  if (message.method === "list_backends") return listRuntimeBackends(context);
  if (message.method === "detect_clis") {
    const { agentId, excludeCursor } = message.payload;
    if (Object.keys(message.payload).some(key => key !== "agentId" && key !== "excludeCursor")
      || (agentId !== undefined && typeof agentId !== "string")
      || (excludeCursor !== undefined && typeof excludeCursor !== "boolean")) {
      throw new LocalRuntimeError(400, "INVALID_CLI_DETECTION", "Invalid CLI detection request.");
    }
    return detectRuntimeSubscriptionClis(context, agentId, excludeCursor);
  }
  if (message.method === "test_backend") {
    const { backendId: _backendId, ...payload } = message.payload;
    const { model, localHttpSelection, modelReasoning } = parseRuntimeBackendTestSelection(payload);
    return checkRuntimeBackendReadiness(requireBackendId(message.payload), context, model, localHttpSelection, modelReasoning);
  }
  if (message.method === "complete") {
    return completeRuntime(parseCompletionPayload({ ...message.payload, requestId: message.requestId }, "sidecar"), context);
  }
  if (message.method === "smart_execution") {
    const { backendId, model, modelReasoning, timeoutMs = 5000 } = message.payload;
    if (typeof backendId !== "string" || Object.keys(message.payload).some(k => !["backendId", "model", "modelReasoning", "timeoutMs", "localHttpSelection"].includes(k))
      || modelReasoning !== undefined && !isHarnessReasoningValue(modelReasoning) || model !== undefined && typeof model !== "string" || !Number.isSafeInteger(timeoutMs) || Number(timeoutMs) <= 0 || Number(timeoutMs) > 5000) throw new LocalRuntimeError(400, "INVALID_SMART_METADATA", "Invalid Smart metadata request.");
    let entries = smartAdmissions.get(context); if (!entries) { entries = new Map(); smartAdmissions.set(context, entries); }
    if (entries.size >= 16 || entries.has(message.requestId)) throw new LocalRuntimeError(409, "PREPARATION_CAPACITY", "Smart metadata admission is already active or full.");
    const controller = new AbortController(); entries.set(message.requestId, controller);
    try { return await resolveSmartRuntimeExecution(model as string | undefined, context, controller.signal, Number(timeoutMs), backendId as string, isHarnessReasoningValue(modelReasoning) ? modelReasoning : undefined, readRuntimeLocalHttpSelection(message.payload.localHttpSelection)); }
    finally { entries.delete(message.requestId); }
  }
  if (message.method === "get_run") {
    const runRequestId = typeof message.payload.runRequestId === "string" ? message.payload.runRequestId : "";
    if (!runRequestId) throw new LocalRuntimeError(400, "INVALID_REQUEST_ID", "runRequestId is required.");
    return getRuntimeRun(runRequestId, context);
  }
  if (message.method === "list_models") {
    return listRuntimeModels(requireBackendId(message.payload), context);
  }
  if (message.method === "open_provider_auth") {
    return await openRuntimeProviderAuth(requireBackendId(message.payload), context);
  }
  return { statusCode: 200, payload: { ok: true, appMode: "desktop" } };
}

function runtimeResultToSidecarResult(
  result: RuntimeResult
): { readonly ok: true; readonly payload?: JsonValue } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } } {
  const payload = toJsonValue(result.payload);
  if (result.statusCode >= 400) {
    const error = asPayloadError(payload) ?? { code: "RUNTIME_FAILED", message: "Runtime request failed." };
    return { ok: false, error };
  }
  return payload === undefined ? { ok: true } : { ok: true, payload };
}

function asPayloadError(value: JsonValue | undefined): { readonly code: string; readonly message: string } | undefined {
  if (!isJsonObject(value)) return undefined;
  const error = value.error;
  if (!isJsonObject(error) || typeof error.code !== "string" || typeof error.message !== "string") return undefined;
  return { code: error.code, message: error.message };
}

function requireBackendId(payload: JsonObject): string {
  const backendId = payload.backendId;
  if (typeof backendId !== "string" || backendId.length === 0) {
    throw new LocalRuntimeError(400, "INVALID_BACKEND_ID", "backendId is required.");
  }
  return backendId;
}

function normalizeSidecarRuntimeError(error: unknown): { readonly code: string; readonly message: string } {
  if (error instanceof LocalRuntimeError || error instanceof LocalHttpRouteError) return { code: error.code, message: error.message };
  if (error instanceof SidecarProtocolError) return { code: error.code, message: error.message };
  if (error && typeof error === "object" && "code" in error && error.code === "CLEANUP_UNCONFIRMED") return { code: "CLEANUP_UNCONFIRMED", message: "Owned Smart execution cleanup could not be confirmed." };
  return { code: "SIDECAR_RUNTIME_ERROR", message: error instanceof Error ? error.message : "Sidecar runtime failed safely." };
}

function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map((entry) => toJsonValue(entry) ?? null);
  if (typeof value === "object") {
    const result: Record<string, JsonValue> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      const jsonValue = toJsonValue(nestedValue);
      if (jsonValue !== undefined) result[key] = jsonValue;
    }
    return result;
  }
  return null;
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
