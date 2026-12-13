"use client";

import type { ReasoningEffort } from "@vdt-studio/model-bridge";
import { recordSupportError } from "./support-error-events";
import { createStartTicket, expectedStartRunId, validStartHash, validStartId, type AgentStartTicket } from "./agent-start-ticket";

import type {
  AgentRunEventV2,
  AgentUserMessage,
  VdtAgentEvent,
  VdtAgentPublicStartRequest,
  VdtAgentRunSnapshot
} from "@vdt-studio/vdt-agent-runtime";

export type {
  AgentAnswerPayload,
  AgentChatMessage,
  AgentUserMessage,
  ManualProjectChange,
  PublicAgentStatus,
  ResearchMode,
  RetryableAgentError,
  VdtAgentEvent,
  VdtAgentQuestion,
  VdtAgentPublicStartRequest,
  VdtAgentRunSnapshot,
  VdtAgentStartRequest
} from "@vdt-studio/vdt-agent-runtime";

export interface StartAgentRunResponse {
  ok: true;
  runId: string;
  snapshot: VdtAgentRunSnapshot;
}

export interface PublicAgentExecutionBindingSummary {
  adaptiveReasoning?: import("@/app/api/agent/runs/adaptive-reasoning").AdaptiveReasoningPolicy | undefined;
  appleIdentity?: import("./apple-first-launch").AppleBindingIdentity | undefined;
  admission?: NonNullable<VdtAgentPublicStartRequest["expectedExecution"]> | undefined;
  modelReasoning?: boolean | string | number | undefined;
  bindingId: string;
  executionProfile: "model_agent" | "external_cli_agent";
  engineId: string;
  engineAdapterId: string;
  backendId: string;
  modelId: string;
  reasoningEffort?: ReasoningEffort | undefined;
}

export interface AgentExecutionBindingSelection {
  schemaVersion: 1;
  ok: true;
  defaultBindingId: string | null;
  bindings: PublicAgentExecutionBindingSummary[];
}

export interface AgentEventHandlers {
  onEvent?: (event: VdtAgentEvent) => void;
  onCanonicalEvent?: (event: AgentRunEventV2) => void;
  onSupervisorUpdate?: () => void;
  onError?: (error: Event) => void;
  onOpen?: () => void;
}

interface AgentMessageExecutionOptions {
  expectedExecutionMode?: NonNullable<VdtAgentPublicStartRequest["expectedExecution"]>["mode"] | undefined;
}

export interface AgentClient {
  getExecutionBindings(options?: { includePackagedCursor?: boolean; signal?: AbortSignal }): Promise<AgentExecutionBindingSelection>;
  startRun(request: VdtAgentPublicStartRequest, onDispatch?: (ticket: AgentStartTicket) => void): Promise<StartAgentRunResponse>;
  recoverStart(ticket: AgentStartTicket): Promise<StartAgentRunResponse | undefined>;
  getRun(runId: string): Promise<VdtAgentRunSnapshot>;
  subscribe(runId: string, handlers: AgentEventHandlers): () => void;
  sendMessage(runId: string, message: AgentUserMessage, options?: AgentMessageExecutionOptions): Promise<VdtAgentRunSnapshot>;
  cancel(runId: string, options?: { awaitTerminal?: boolean }): Promise<void>;
}

export class AgentStartUnconfirmed extends Error {
  constructor() { super("The previous start could not be confirmed. Check saved changes before sending again."); }
}

/** Both IDs can agree and still belong to another window. Only the receipt
 * created before dispatch identifies the request this caller may control. */
export async function verifyStartReceipt(ticket: AgentStartTicket | undefined, result: StartAgentRunResponse) {
  if (!ticket || !validStartId(ticket.id) || !validStartHash(ticket.hash)) throw new AgentStartUnconfirmed();
  const expected = await expectedStartRunId(ticket.id);
  if (result?.ok !== true || result.runId !== expected || result.snapshot?.runId !== expected) throw new AgentStartUnconfirmed();
}

export type StoredStartScope = { projectId: string; vdtId: string; conversationId?: string | undefined };
export type StoredStart = { runId: string; conversationId: string; status: string; createdAt: string };
export type StoredStartSelection = StoredStartScope & Pick<StoredStart, "runId" | "conversationId">;

export function checkStoredStart(query: StoredStartSelection): Promise<{ readOnly: true } | { snapshot: VdtAgentRunSnapshot }>;
export function checkStoredStart(query: StoredStartScope): Promise<{ starts: StoredStart[] }>;
export async function checkStoredStart(query: StoredStartScope | StoredStartSelection) {
  const response = await fetch("/api/agent/runs/recovery", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(12_000),
    headers: { "content-type": "application/json" }, body: JSON.stringify(query)
  });
  return readJsonResponse<{ starts: StoredStart[] } | { readOnly: true } | { snapshot: VdtAgentRunSnapshot }>(
    response, "Could not verify the saved request."
  );
}

class AgentRequestRejected extends Error {}

export function createAgentClient(fetcher: typeof fetch = fetch): AgentClient {
  async function recoverStart(ticket: AgentStartTicket) {
    const response = await fetcher("/api/agent/runs", {
      cache: "no-store", signal: AbortSignal.timeout(12_000),
      headers: { "x-vdt-start-id": ticket.id, "x-vdt-start-hash": ticket.hash }
    });
    if (response.status === 404 && (await response.clone().json())?.error?.code === "START_NOT_FOUND") return;
    const result = await readJsonResponse<StartAgentRunResponse>(response, "The submitted request could not be checked.");
    await verifyStartReceipt(ticket, result);
    return result;
  }
  return {
    recoverStart,
    async getExecutionBindings(options) {
      const response = await fetcher("/api/agent/runs", {
        cache: "no-store",
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.includePackagedCursor === false ? { headers: { "x-vdt-skip-packaged-cursor-discovery": "1" } } : {})
      });
      return readJsonResponse<AgentExecutionBindingSelection>(
        response,
        "Agent execution bindings could not be loaded."
      );
    },
    async startRun(request, onDispatch) {
      const body = JSON.stringify(request);
      const ticket = await createStartTicket(body);
      onDispatch?.(ticket);
      let response: Response | undefined;
      try {
        response = await fetcher("/api/agent/runs", {
          method: "POST", signal: AbortSignal.timeout(60_000),
          headers: { "content-type": "application/json", "x-vdt-start-id": ticket.id }, body
        });
        const result = await readJsonResponse<StartAgentRunResponse>(response, "Agent run could not be started.");
        await verifyStartReceipt(ticket, result);
        return result;
      } catch (error) {
        if (error instanceof AgentRequestRejected || (response && !response.ok && response.status < 500)) throw error;
        // Reconcile only. A second admission could spend a one-use offer or
        // perform a second edit even when the caller has already pressed Stop.
        const accepted = await recoverStart(ticket).catch(() => { throw new AgentStartUnconfirmed(); });
        if (accepted) return accepted;
        throw error;
      }
    },
    async getRun(runId) {
      const response = await fetcher(`/api/agent/runs/${encodeURIComponent(runId)}`);
      const payload = await readJsonResponse<{ ok: true; snapshot: VdtAgentRunSnapshot }>(
        response,
        "Agent run could not be loaded."
      );
      return payload.snapshot;
    },
    subscribe(runId, handlers) {
      const source = new EventSource(`/api/agent/runs/${encodeURIComponent(runId)}/events`);
      source.addEventListener("open", () => handlers.onOpen?.());
      source.addEventListener("agent_event", (event) => {
        const update = JSON.parse((event as MessageEvent).data) as VdtAgentEvent | AgentRunEventV2;
        if (!("schemaVersion" in update)) {
          handlers.onEvent?.(update);
          return;
        }
        // The durable final event precedes finish persistence and the public
        // chat projection. RUN_SUCCEEDED follows both.
        if (update.schemaVersion === 2) {
          handlers.onCanonicalEvent?.(update);
          if (update.type !== "final" && update.type !== "checkpoint") handlers.onSupervisorUpdate?.();
        }
      });
      source.addEventListener("error", (event) => handlers.onError?.(event));
      return () => source.close();
    },
    async sendMessage(runId, message, options) {
      const response = await fetcher(`/api/agent/runs/${encodeURIComponent(runId)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...message, expectedExecutionMode: options?.expectedExecutionMode })
      });
      const payload = await readJsonResponse<{ ok: true; snapshot: VdtAgentRunSnapshot }>(
        response,
        "Agent message could not be sent."
      );
      return payload.snapshot;
    },
    async cancel(runId, options) {
      const response = await fetcher(`/api/agent/runs/${encodeURIComponent(runId)}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: options?.awaitTerminal ? JSON.stringify({ awaitTerminal: true }) : "{}"
      });
      const receipt = await readJsonResponse<{ ok: true; terminalCleanupConfirmed?: boolean }>(response, "Agent run could not be cancelled.");
      if (options?.awaitTerminal && receipt.terminalCleanupConfirmed !== true) throw new Error("Agent cleanup is not confirmed. Finish the current run and retry.");
    }
  };
}

async function readJsonResponse<T>(response: Response, fallbackMessage: string): Promise<T> {
  const raw = await response.text();
  let payload: T & { ok?: boolean; error?: { code?: unknown; message?: unknown } | string };
  try {
    payload = (raw ? JSON.parse(raw) : {}) as T & { error?: { code?: unknown; message?: unknown } | string };
  } catch {
    throw new Error(`${fallbackMessage} Server returned non-JSON response.`);
  }
  if (!response.ok) {
    recordSupportError(typeof payload.error === "object" && payload.error !== null ? payload.error.code : undefined);
    const error = typeof payload.error === "string" ? payload.error : payload.error?.message;
    if (payload.ok === false && typeof error === "string") throw new AgentRequestRejected(error);
    throw new Error(typeof error === "string" ? error : fallbackMessage);
  }
  return payload;
}
