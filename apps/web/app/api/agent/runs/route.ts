import { createHash } from "node:crypto";
import { validStartHash, validStartId } from "@/lib/agent-start-ticket";
import { isAdaptiveReasoningOffer } from "./adaptive-reasoning";
import { AppleTransportError } from "@vdt-studio/local-runner/apple-foundation-models";
import { CLAUDE_CHECKPOINT_AUTH_EXPIRED, errorCodeOf } from "@vdt-studio/model-bridge/node";
import { isCurrentHarnessSession } from "./harness-session-bindings";
import {
  agentStartRequestSchema,
  requiresDerivedRootForRun,
  type VdtAgentPublicStartRequest
} from "@vdt-studio/vdt-agent-runtime";
import { LocalSkillRepository, SkillLibraryError, VdtStorageError } from "@vdt-studio/storage";
import { readMaxTokens } from "@/lib/ai-route-provider";
import {
  resolveTrustedStorageWriteMode,
  storageWriteErrorResponse
} from "../../vdt/storage-write-adapter";
import {
  agentRuntime,
  agentExecutionBindingRegistry,
  createAgentDecisionProvider,
  ensureServerManagedExecutionBindings,
  externalAgentEngineForBinding,
  admitsCliSession,
  confirmAgentSubscription,
  isCurrentPackagedCursorBinding,
  refreshPackagedCursorConnection,
  isLegacyAgentCompatibilityEnabled,
  jsonError,
  readAgentProviderConfig,
  resolveAgentStartRequest
} from "./runtime";
import {
  AgentExecutionBindingError,
  DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID,
  executionBindingSummary,
  isExternalCliExecutionBinding,
  isStructuredModelExecutionBinding
} from "./execution-bindings";
import { openAgentRunPersistenceDatabase } from "./persistence";
import { bindStartConversation, presentConversation } from "./conversation-context";
import { compactPublicAgentSnapshot } from "./public-snapshot";
import { readDataOwner, requireLocalFileRequest } from "../../data/request-context";
import { listDatasetFiles } from "../../data/store";
import { pinAvailableSkill, resolveVdtSkill } from "@vdt-studio/vdt-agent";
import { preliminarySkillContext, requireStoredVdtScope } from "../../skills/service";
import { bindUserInstructions } from "./personalisation";
import { isOpenAiSessionBinding, openAiSessionBindings } from "./byok-bindings";
import {
  PublicSupervisorRunError,
  compactSupervisorAwareSnapshot,
  externalCliDisplayName,
  startExternalCliAgentRun,
  startStructuredModelAgentRun
} from "./supervisor-runtime";

// Only live admissions occupy memory. The durable run and its private
// request hash are the authority for replays, including after a restart.
const admitting = new Map<string, Promise<Response>>();
const startRunId = (id: string) => "start_" + createHash("sha256").update("vdt-agent-start-v1:" + id).digest("hex").slice(0, 32);

async function recoverStart(runId: string, hash: string): Promise<Response> {
  try {
    if (!agentRuntime.store.has(runId)) return jsonError("No accepted start was found.", 404, "START_NOT_FOUND");
    if (agentRuntime.store.getState(runId).startRequestHash !== hash) {
      return jsonError("This start ID belongs to a different request.", 409, "START_MISMATCH");
    }
    const snapshot = await compactSupervisorAwareSnapshot(agentRuntime.store.getSnapshot(runId));
    return Response.json({ ok: true, runId, snapshot: presentConversation(snapshot) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return jsonError("Could not check the submitted request.", 503, "START_LOOKUP_FAILED");
  }
}

export async function GET(request: Request) {
  const id = request.headers.get("x-vdt-start-id");
  if (id !== null) {
    const hash = request.headers.get("x-vdt-start-hash");
    if (!resolveTrustedStorageWriteMode() || !validStartId(id) || !validStartHash(hash)) {
      return jsonError("Invalid start receipt.", 400, "START_INVALID");
    }
    const runId = startRunId(id);
    await admitting.get(runId)?.catch(() => undefined);
    return recoverStart(runId, hash);
  }
  await ensureServerManagedExecutionBindings();
  if (request.headers.get("x-vdt-skip-packaged-cursor-discovery") !== "1") await refreshPackagedCursorConnection();
  const bindings = agentExecutionBindingRegistry.summaries()
    .filter(binding => isCurrentHarnessSession(binding.bindingId) && isCurrentPackagedCursorBinding(binding.bindingId))
    .filter((binding) => !isOpenAiSessionBinding(binding.bindingId))
    // Development can retain an older registry instance across hot reload.
    // Serialize the current public contract from its immutable definitions.
    .map((binding) => executionBindingSummary(agentExecutionBindingRegistry.resolve(binding.bindingId)));
  const defaultBindingId = bindings.some((binding) =>
    binding.bindingId === DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID
  )
    ? DEFAULT_MODEL_AGENT_EXECUTION_BINDING_ID
    : null;
  return Response.json({
    schemaVersion: 1,
    ok: true,
    defaultBindingId,
    bindings
  }, {
    headers: { "cache-control": "no-store" }
  });
}

export async function POST(request: Request) {
  if (!resolveTrustedStorageWriteMode()) {
    return storageWriteErrorResponse(new VdtStorageError(
      "HOSTED_REVISION_WRITES_DISABLED",
      "Agent runs with SQLite persistence are disabled outside an explicitly trusted local application mode."
    ));
  }

  const id = request.headers.get("x-vdt-start-id");
  if (id === null) return admitStart(request);
  if (!validStartId(id)) return jsonError("Invalid start ID.", 400, "START_INVALID");
  const runId = startRunId(id);
  const pending = admitting.get(runId);
  if (pending) {
    await pending.catch(() => undefined);
    return replayStart(request, id, runId);
  }
  if (admitting.size >= 128) return jsonError("Too many pending starts.", 503, "START_BUSY");
  const admission = admitStart(request, { id, runId });
  admitting.set(runId, admission);
  try { return await admission; }
  finally { admitting.delete(runId); }
}

function requestHash(id: string, body: string) {
  return createHash("sha256").update(id + "\n" + body).digest("hex");
}

async function replayStart(request: Request, id: string, runId: string) {
  return recoverStart(runId, requestHash(id, await request.text()));
}

async function admitStart(request: Request, receipt?: { id: string; runId: string }) {
  let raw: unknown, hash: string | undefined;
  try {
    const body = await request.text();
    raw = JSON.parse(body);
    if (receipt) hash = requestHash(receipt.id, body);
  } catch {
    return jsonError("Request body must be valid JSON.");
  }

  const parsed = agentStartRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return jsonError(issue ? formatZodIssue(issue) : "Invalid agent start request.");
  }

  if (receipt && hash && agentRuntime.store.has(receipt.runId)) return recoverStart(receipt.runId, hash);
  await ensureServerManagedExecutionBindings("executionBindingId" in parsed.data ? parsed.data.executionBindingId : "");
  if ("executionBindingId" in parsed.data && parsed.data.executionBindingId.startsWith("cursor_desktop_")) {
    await refreshPackagedCursorConnection();
  }

  if (!("executionBindingId" in parsed.data) && !isLegacyAgentCompatibilityEnabled()) {
    return jsonError(
      "The legacy per-decision provider loop is disabled; select a server-managed execution binding.",
      409,
      "AGENT_LEGACY_COMPATIBILITY_DISABLED"
    );
  }

  let resolved: ReturnType<typeof resolveAgentStartRequest>;
  try {
    resolved = resolveAgentStartRequest(parsed.data as VdtAgentPublicStartRequest);
    if (receipt && hash) agentRuntime.store.bindStart(resolved.request, receipt.runId, hash);
    if ((resolved.request.outcome || resolved.request.outcomeSelection) && (!resolved.binding
      || (!isStructuredModelExecutionBinding(resolved.binding) && !isExternalCliExecutionBinding(resolved.binding)))) {
      return jsonError(
        "Selecting a run outcome requires a Supervisor execution binding.",
        409,
        "AGENT_OUTCOME_REQUIRES_SUPERVISOR"
      );
    }
    const workspace = resolved.request.workspace;
    const file = resolved.request.input.fileRequest;
    if (file) {
      requireLocalFileRequest(request);
      if (!workspace?.vdtId || (!resolved.request.outcome && !resolved.request.outcomeSelection)
        || (file.intent === "ask" && resolved.request.outcome !== "answer")) {
        return jsonError("Choose a stored VDT and a supported chat mode for this source.", 409, "FILE_REQUEST_SCOPE");
      }
      const files = await listDatasetFiles(readDataOwner({ projectId: workspace.projectId, vdtId: workspace.vdtId })!);
      if (!files.some(source => source.datasetId === file.datasetId)) {
        return jsonError("The file is no longer attached to this VDT. Choose it again from project files.", 409, "FILE_SOURCE_DETACHED");
      }
      if (file.targetNodeId && !resolved.request.input.project?.graph.nodes.some(node => node.id === file.targetNodeId)) {
        return jsonError("The selected KPI is no longer in this VDT. Confirm the target again.", 409, "FILE_TARGET_CHANGED");
      }
    }
    const projectScope = workspace?.vdtId
      ? requireStoredVdtScope(workspace.projectId, workspace.vdtId).project
      : workspace ?? {};
    if (workspace?.vdtId) {
      const database = openAgentRunPersistenceDatabase(process.cwd());
      try {
        bindStartConversation(database, resolved.request);
      } finally {
        database.close();
      }
    }
    resolved.request.input.personalisation = bindUserInstructions(resolved.request.input.personalisation);
    if (resolved.binding && (isStructuredModelExecutionBinding(resolved.binding) || isExternalCliExecutionBinding(resolved.binding))
      && requiresDerivedRootForRun(resolved.request)) {
      const repository = new LocalSkillRepository();
      const selection = workspace?.vdtId ? repository.getSelection(workspace.projectId, workspace.vdtId) : null;
      resolved.request.skillResolution = { selectionRevision: selection?.revision ?? 0 };
      if (selection?.source === "user") {
        const pin = await pinAvailableSkill(selection.skillId, selection.source, selection.reason, selection.version, repository);
        if (pin.contentHash !== selection.contentHash) {
          throw new SkillLibraryError("SKILL_VERSION_CHANGED", "The selected skill content changed. Choose a skill again in Context.");
        }
        resolved.request.input.skillSelection = pin;
      }
    } else {
      const { input } = resolved.request;
      const { pin } = await resolveVdtSkill({
        ...(workspace?.vdtId ? { projectId: workspace.projectId, vdtId: workspace.vdtId } : {}),
        rootKpi: input.rootKpi ?? input.prompt ?? "Value driver tree",
        context: preliminarySkillContext(projectScope, {
          industry: input.industry?.trim() || input.project?.industry,
          businessContext: input.businessContext?.trim() || input.project?.businessContext
        })
      });
      resolved.request.input.skillSelection = pin;
    }
  } catch (error) {
    if (error instanceof AgentExecutionBindingError) {
      if (error.code === "BINDING_CAPABILITY_DENIED") {
        return jsonError(error.message, 409, "AGENT_EXECUTION_CAPABILITY_DENIED");
      }
      return jsonError(
        "The requested execution binding is unavailable.",
        409,
        "AGENT_EXECUTION_BINDING_UNAVAILABLE"
      );
    }
    return storageWriteErrorResponse(error, "The selected skill or workspace could not be loaded.");
  }

  if (resolved.binding && isStructuredModelExecutionBinding(resolved.binding)) {
    if (isOpenAiSessionBinding(resolved.binding.bindingId)
      && !openAiSessionBindings(agentExecutionBindingRegistry).consume(resolved.binding.bindingId)) {
      return jsonError("The API session offer has expired or has already started a run. Reconnect and start again.", 409, "AGENT_EXECUTION_BINDING_UNAVAILABLE");
    }
    try {
      if (isAdaptiveReasoningOffer(resolved.binding.bindingId)) {
        agentExecutionBindingRegistry.resolveAdaptiveStart(resolved.binding.bindingId, resolved.request.workspace,
          "expectedExecution" in parsed.data ? parsed.data.expectedExecution : undefined, true);
      }
      const snapshot = await startStructuredModelAgentRun({
        request: resolved.request,
        bindingDefinition: resolved.binding,
        requestUrl: request.url
      });
      return Response.json({ ok: true, runId: snapshot.runId, snapshot: presentConversation(snapshot) });
    } catch (error) {
      if (error instanceof AgentExecutionBindingError && error.code === "BINDING_CAPABILITY_DENIED") {
        return jsonError(error.message, 409, "AGENT_EXECUTION_CAPABILITY_DENIED");
      }
      if (error instanceof PublicSupervisorRunError) {
        return jsonError(error.message, error.status, error.code);
      }
      if (error instanceof AppleTransportError) return jsonError(error.message, 409, error.code);
      return storageWriteErrorResponse(
        error,
        "The bound Model Agent session could not be initialized."
      );
    }
  }

  if (resolved.binding && isExternalCliExecutionBinding(resolved.binding)) {
    const engine = externalAgentEngineForBinding(resolved.binding.bindingId);
    if (!engine) {
      return jsonError(
        "The requested external execution engine is not wired on this host.",
        409,
        "AGENT_EXTERNAL_ENGINE_NOT_WIRED"
      );
    }
    try {
      if (!await confirmAgentSubscription(resolved.binding)) {
        return jsonError("Your CLI login changed. Check the subscription in Settings before trying again.", 401, "AUTHENTICATION_REQUIRED");
      }
      const snapshot = await startExternalCliAgentRun({
        request: resolved.request,
        bindingDefinition: resolved.binding,
        engine,
        allowUnqualifiedExternalCanary: admitsCliSession(resolved.binding)
      });
      return Response.json({ ok: true, runId: snapshot.runId, snapshot: presentConversation(snapshot) });
    } catch (error) {
      if (resolved.binding.capability.backendId === "claude_subscription" && errorCodeOf(error) === CLAUDE_CHECKPOINT_AUTH_EXPIRED.code) {
        return jsonError(CLAUDE_CHECKPOINT_AUTH_EXPIRED.message, 401, "AUTHENTICATION_REQUIRED");
      }
      if (error instanceof PublicSupervisorRunError) {
        return jsonError(error.message, error.status, error.code);
      }
      return storageWriteErrorResponse(
        error,
        `The bound ${externalCliDisplayName(resolved.binding.capability.backendId)} session could not be initialized.`
      );
    }
  }

  let provider: ReturnType<typeof createAgentDecisionProvider>;
  let maxTokens: ReturnType<typeof readMaxTokens>;
  try {
    provider = createAgentDecisionProvider(
      resolved.request,
      request.url
    );
    maxTokens = readMaxTokens(readAgentProviderConfig(resolved.request));
  } catch (error) {
    return jsonError(
      error instanceof Error
        ? error.message
        : "Agent decision provider could not be initialized.",
      500,
      "AGENT_START_FAILED"
    );
  }

  try {
    const initialSnapshot = agentRuntime.startRunInBackground(resolved.request, {
      provider,
      maxTokens
    });
    if (resolved.executionSummary) {
      agentRuntime.store.updateRun(initialSnapshot.runId, {
        executionSummary: resolved.executionSummary
      });
    }
    const snapshot = compactPublicAgentSnapshot(
      agentRuntime.store.getSnapshot(initialSnapshot.runId)
    );
    return Response.json({ ok: true, runId: snapshot.runId, snapshot: presentConversation(snapshot) });
  } catch (error) {
    return storageWriteErrorResponse(
      error,
      "Agent persistence could not be initialized."
    );
  }
}

function formatZodIssue(issue: { path: readonly PropertyKey[]; message: string }): string {
  const path = issue.path.map(String).join(".");
  return path ? `${path}: ${issue.message}` : issue.message;
}
