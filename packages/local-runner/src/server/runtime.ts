import { probeCursorStatus, cursorLaunchTarget, isWindowsCursorPayload, WINDOWS_CURSOR_MODELS_TIMEOUT_MS, windowsCursorLaunchIssueMessage, resolveSmartHarnessIdentity, listHarnessDefinitions, updateHarnessProfiles, getHarnessDefinition } from "@vdt-studio/model-bridge/local-runtime";
import { createHash, randomUUID } from "node:crypto";
import { readLocalSmartReasoningCapabilities } from "./smart-suggestions";
import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { promisify } from "node:util";
import {
  isVdtSchemaId,
  FAST_LOCAL_REASONING,
  LocalHttpRouteError,
  parseLocalHttpSelection,
  type LocalHttpSelection,
  isHarnessReasoningValue,
  resolveLocalReasoning,
  type HarnessReasoningValue,
  schemaSupportsTask,
  type VdtAiTaskType
} from "@vdt-studio/model-bridge";
import {
  detectSubscriptionCli,
  detectSubscriptionClis,
  enrichSubscriptionCliDetections,
  isSubscriptionCliId,
  selectSmartCodexExecutable, readCodexSmartDefaultModel, codexSmartMetadataIdentity,
  type DetectionOptions,
  type SubscriptionCliId
} from "@vdt-studio/model-bridge/local-runtime";
import { KPI_SUGGESTION_LIMITS, validateGraph, validateKpiSuggestionTaskInput, type VdtGraph, type VdtProject, type VdtWarning } from "@vdt-studio/vdt-core";
import {
  appendAgenticVdtRunEvent,
  finalizeAgenticVdtRun,
  loadDefaultSkillLibrary,
  prepareAgenticVdtRun,
  type AgenticPromptPackage,
  type GenerateVdtInputLike,
  type VdtAgentRun
} from "@vdt-studio/vdt-agent";
import type { AuditEvent, BackendManifest, CompletionRequest, RunProgressPhase, RunSnapshot, RunStatus } from "../cli/types";
import {
  AGENT_DECISION_TIMEOUT_FLOOR_MS,
  AGENT_DECISION_TIMEOUT_MAX_MS
} from "../timeout-limits";
import {
  executeCompletion,
  EXECUTION_LIMITS,
  listBackendModels,
  type ExecutorOptions
} from "./executor";

export { AGENT_DECISION_TIMEOUT_FLOOR_MS, AGENT_DECISION_TIMEOUT_MAX_MS, EXECUTION_LIMITS };
import { ALL_VDT_TASK_TYPES, createManifestRegistry, publicManifest } from "./manifests";

export const LOCAL_RUNTIME_VERSION = "0.2.0";
const MAX_RETAINED_RUNS = 200;
const PROVIDER_AUTH_TIMEOUT_MS = 5 * 60_000;
const PROVIDER_AUTH_MAX_BUFFER_BYTES = 128 * 1024;
const TASK_TYPES = new Set<VdtAiTaskType>(ALL_VDT_TASK_TYPES);
const execFileAsync = promisify(execFile);

type ProviderAuthExecFile = (
  executable: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding
) => Promise<{ stdout: string; stderr: string }>;

export interface ProviderAuthOptions {
  execFile?: ProviderAuthExecFile;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface LocalRuntimeConfig {
  manifests?: readonly BackendManifest[];
  executor?: ExecutorOptions;
  detection?: DetectionOptions & { probeTimeoutMs?: number };
  providerAuth?: ProviderAuthOptions;
  auditSink?: (event: AuditEvent) => void;
  adapterVersion?: string;
}

interface ActiveRun extends RunSnapshot {
  controller: AbortController;
  settled: Promise<void>;
  resolveSettled: () => void;
}

const PROGRESS_LABELS: Record<RunProgressPhase, string> = {
  preparing_request: "Preparing request",
  starting_backend: "Starting backend",
  waiting_for_provider: "Waiting for CLI/provider",
  validating_schema: "Validating schema",
  repairing_output: "Repairing/normalizing output",
  building_project: "Building project",
  complete: "Complete",
  error: "Error",
  cancelled: "Cancelled"
};

export interface LocalRuntimeContext {
  config: LocalRuntimeConfig;
  manifests: ReadonlyMap<string, BackendManifest>;
  runs: Map<string, ActiveRun>;
  authInProgress: Set<string>;
  auditSink: (event: AuditEvent) => void;
  adapterVersion: string;
  smartLanes: Map<string, { activeRequestId?: string; quarantines: Set<string> }>;
}

export interface RuntimeResult {
  statusCode: number;
  payload?: unknown;
}

export class LocalRuntimeError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string) {
    super(message);
    this.name = "LocalRuntimeError";
  }
}

function setRunProgress(run: ActiveRun, phase: RunProgressPhase, status: RunStatus = run.status): void {
  run.progress = {
    phase,
    label: PROGRESS_LABELS[phase],
    updatedAt: new Date().toISOString()
  };
  run.status = status;
}

export function createLocalRuntimeContext(config: LocalRuntimeConfig = {}): LocalRuntimeContext {
  return {
    config,
    manifests: createManifestRegistry(config.manifests, config.executor?.env),
    runs: new Map(),
    smartLanes: new Map(),
    authInProgress: new Set(),
    auditSink: config.auditSink ?? ((event) => process.stdout.write(`${JSON.stringify({ event: "vdt_runner_audit", ...event })}\n`)),
    adapterVersion: config.adapterVersion ?? LOCAL_RUNTIME_VERSION
  };
}

export function listRuntimeBackends(context: LocalRuntimeContext): RuntimeResult {
  return { statusCode: 200, payload: { ok: true, backends: [...context.manifests.values()].map(publicManifest) } };
}

export async function runtimeHarnessSettings(payload: { action?: unknown; profile?: unknown; removeId?: unknown }, context: LocalRuntimeContext): Promise<RuntimeResult> {
  const action = payload.action ?? "list";
  if (action === "save") await updateHarnessProfiles({ profile: payload.profile }, context.config.executor?.env);
  else if (action === "remove") {
    if (typeof payload.removeId !== "string" || !payload.removeId.startsWith("custom-")) throw new LocalRuntimeError(400, "INVALID_HARNESS_PROFILE", "A custom system ID is required.");
    await updateHarnessProfiles({ removeId: payload.removeId as `custom-${string}` }, context.config.executor?.env);
  } else if (action !== "list") throw new LocalRuntimeError(400, "INVALID_HARNESS_PROFILE", "Unknown harness settings action.");
  context.manifests = createManifestRegistry(context.config.manifests, context.config.executor?.env);
  const harnesses = listHarnessDefinitions(context.config.executor?.env);
  return { statusCode: 200, payload: { ok: true, harnesses, profiles: harnesses.filter(h => h.custom) } };
}

export async function detectRuntimeSubscriptionClis(
  context: LocalRuntimeContext,
  agentId?: string,
  excludeCursor = false
): Promise<RuntimeResult> {
  context.manifests = createManifestRegistry(context.config.manifests, context.config.executor?.env);
  if (agentId !== undefined && !isSubscriptionCliId(agentId)) {
    throw new LocalRuntimeError(400, "UNKNOWN_CLI_AGENT", `Unknown CLI agent: ${agentId}`);
  }

  const detectionOptions = context.config.detection ?? {};
  const detected = agentId
    ? excludeCursor && agentId === "cursor-agent" ? [] : [await detectSubscriptionCli(agentId as SubscriptionCliId, detectionOptions)]
    : await detectSubscriptionClis(detectionOptions, excludeCursor);
  const enrichmentOptions = detectionOptions.probeTimeoutMs === undefined
    ? {}
    : { probeTimeoutMs: detectionOptions.probeTimeoutMs };
  const agents = await enrichSubscriptionCliDetections(detected, enrichmentOptions);
  const modelsByAgent: Partial<Record<SubscriptionCliId, string[]>> = {};

  await Promise.all(
    agents.map(async (agent) => {
      if (!agent.installed || !agent.executable || agent.status !== "ready") {
        modelsByAgent[agent.id] = [];
        return;
      }
      const manifest = context.manifests.get(agent.backendId);
      if (!manifest) {
        modelsByAgent[agent.id] = [];
        return;
      }
      const controller = new AbortController();
      const modelTimeout = agent.id === "cursor-agent" && isWindowsCursorPayload(agent.executable) ? WINDOWS_CURSOR_MODELS_TIMEOUT_MS : 15_000;
      const timer = setTimeout(() => controller.abort(), modelTimeout);
      try {
        modelsByAgent[agent.id] = [
          ...await listBackendModels(manifest, controller.signal, {
            ...(context.config.executor ?? {}),
            resolveExecutable: async () => agent.executable!
          })
        ];
      } catch {
        modelsByAgent[agent.id] = [];
      } finally {
        clearTimeout(timer);
      }
    })
  );

  return { statusCode: 200, payload: { ok: true, agents, modelsByAgent, harnesses: listHarnessDefinitions(context.config.executor?.env) } };
}

async function verifyRuntimeProviderAuth(context: LocalRuntimeContext, agentId: SubscriptionCliId): Promise<unknown> {
  const verified = await detectRuntimeSubscriptionClis(context, agentId);
  const verifiedPayload = isRecord(verified.payload) ? verified.payload : undefined;
  const agents = Array.isArray(verifiedPayload?.agents) ? verifiedPayload.agents : [];
  return agents.find((candidate) => isRecord(candidate) && candidate.id === agentId);
}

export async function listRuntimeModels(backendId: string, context: LocalRuntimeContext): Promise<RuntimeResult> {
  const manifest = context.manifests.get(backendId);
  if (!manifest) throw new LocalRuntimeError(404, "UNKNOWN_BACKEND", "Unknown backendId.");
  const controller = new AbortController();
  const modelTimeout = process.platform === "win32" && backendId === "cursor_subscription"
    ? WINDOWS_CURSOR_MODELS_TIMEOUT_MS : 15_000;
  const timeout = setTimeout(() => controller.abort(), modelTimeout);
  timeout.unref?.();
  try {
    const models = await listBackendModels(manifest, controller.signal, context.config.executor);
    return { statusCode: 200, payload: { ok: true, backendId, models } };
  } catch (error) {
    if (isSoftModelListFailure(error)) {
      return { statusCode: 200, payload: { ok: true, backendId, models: [] } };
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function testRuntimeBackend(backendId: string, context: LocalRuntimeContext, model?: string, localHttpSelection?: LocalHttpSelection, modelReasoning?: HarnessReasoningValue): Promise<RuntimeResult> {
  return completeRuntime({
    requestId: randomUUID(),
    backendId,
    taskType: "generate_tree",
    schemaId: "connection-test-v1",
    input: { probe: true },
    ...(model === undefined ? {} : { model }),
    ...(modelReasoning === undefined ? {} : { modelReasoning }),
    ...(localHttpSelection === undefined ? {} : { localHttpSelection }),
    timeoutMs: 30_000
  }, context);
}

/** Settings checks CLI/session readiness; the standalone runner retains its full schema probe. */
export async function checkRuntimeBackendReadiness(backendId: string, context: LocalRuntimeContext, model?: string, localHttpSelection?: LocalHttpSelection, modelReasoning?: HarnessReasoningValue): Promise<RuntimeResult> {
  const manifest = context.manifests.get(backendId);
  if (!manifest) throw new LocalRuntimeError(404, "UNKNOWN_BACKEND", "Unknown backendId.");
  if (manifest.kind !== "subscription_cli") return testRuntimeBackend(backendId, context, model, localHttpSelection, modelReasoning);
  if (modelReasoning !== undefined) throw new LocalRuntimeError(422, "REASONING_UNSUPPORTED", "Subscription readiness does not execute with model reasoning.");
  if (context.config.executor?.requireVerifiedLocalHttp || localHttpSelection !== undefined) throw new LocalRuntimeError(422, "LOCAL_TARGET_REJECTED", "Subscription diagnostics cannot use a verified local model selection.");

  const agentId = subscriptionAgentIdForBackend(backendId);
  if (!agentId) {
    throw new LocalRuntimeError(400, "UNSUPPORTED_BACKEND", "This subscription backend has no reviewed readiness probe.");
  }
  if (context.authInProgress.has(backendId)) {
    throw new LocalRuntimeError(409, "AUTH_ALREADY_IN_PROGRESS", `${manifest.label} sign-in is still in progress. Finish signing in before testing.`);
  }

  const options = context.config.detection ?? {};
  const detection = await detectSubscriptionCli(agentId, options);
  if (!detection.installed) {
    throw new LocalRuntimeError(404, "BACKEND_NOT_INSTALLED", `${manifest.label} is not installed. Install the provider CLI, then rescan.`);
  }
  const [agent] = await enrichSubscriptionCliDetections([detection], {
    probeTimeoutMs: options.probeTimeoutMs ?? 10_000
  });
  if (agent?.installed && agent.status === "ready") {
    return { statusCode: 200, payload: { ok: true, backendId, status: "ready" } };
  }

  const status = agent?.status;
  const code = status === "authentication_required" ? "AUTH_REQUIRED"
    : status === "rate_limited" ? "RATE_LIMITED"
      : status === "unsupported_version" ? "UNSUPPORTED_VERSION"
        : status === "unavailable" ? "POLICY_DISABLED"
          : "READINESS_NOT_VERIFIED";
  const message = agent?.authSummary ?? `${manifest.label} access could not be verified. Rescan and try again.`;
  throw new LocalRuntimeError(status === "authentication_required" ? 401 : 502, code, message);
}

export async function completeRuntime(request: CompletionRequest, context: LocalRuntimeContext, callerSignal?: AbortSignal): Promise<RuntimeResult> {
  callerSignal?.throwIfAborted();
  // Freeze the current saved definition in this request's manifest; subsequent
  // profile edits can affect new work without retargeting an active process.
  if (request.backendId.startsWith("custom-")) {
    const next = new Map(context.manifests);
    const saved = createManifestRegistry(context.config.manifests, context.config.executor?.env).get(request.backendId);
    if (saved) next.set(request.backendId, saved); else next.delete(request.backendId);
    context.manifests = next;
  }
  if (context.runs.has(request.requestId)) throw new LocalRuntimeError(409, "DUPLICATE_REQUEST_ID", "requestId already exists.");
  if (context.runs.size >= MAX_RETAINED_RUNS) {
    const completedId = [...context.runs].find(([, run]) => run.status !== "running")?.[0];
    if (!completedId) throw new LocalRuntimeError(503, "RUN_CAPACITY_REACHED", "Local runner is at its active run limit.");
    context.runs.delete(completedId);
  }
  const manifest = context.manifests.get(request.backendId);
  if (!manifest) throw new LocalRuntimeError(404, "UNKNOWN_BACKEND", "Unknown backendId.");
  assertManifestSupportsContract(manifest, request);
  let smartLane: { activeRequestId?: string; quarantines: Set<string> } | undefined, smartWorkspaceId: string | undefined;
  const executionKey = JSON.stringify([request.backendId, request.model ?? null]);
  if (request.taskType === "suggest_incoming_kpis") {
    let input;
    try { input = validateKpiSuggestionTaskInput(request.input && typeof request.input === "object" && "data" in request.input ? (request.input as { data: unknown }).data : request.input); }
    catch { throw new LocalRuntimeError(400, "INVALID_SMART_INPUT", "Invalid compact Smart context."); }
    smartWorkspaceId = input.context.workspaceId;
    context.smartLanes ??= new Map();
    smartLane = context.smartLanes.get(input.context.workspaceId);
    if (smartLane?.activeRequestId) throw new LocalRuntimeError(409, "PREPARATION_IN_PROGRESS", "Workspace preparation is still active.");
    if (smartLane?.quarantines.has(executionKey)) throw new LocalRuntimeError(409, "CLEANUP_UNCONFIRMED", "Workspace execution remains quarantined.");
    if (smartLane && smartLane.quarantines.size >= 32) throw new LocalRuntimeError(503, "PREPARATION_CAPACITY", "Smart execution quarantine capacity reached.");
    if (!smartLane) {
      if (context.smartLanes.size >= 64) throw new LocalRuntimeError(503, "PREPARATION_CAPACITY", "Smart workspace lane capacity reached.");
      smartLane = { quarantines: new Set() }; context.smartLanes.set(input.context.workspaceId, smartLane);
    }
    smartLane.activeRequestId = request.requestId;
  }
  const createdAt = new Date().toISOString();
  const controller = new AbortController();
  let resolveSettled = () => {};
  const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
  const run: ActiveRun = {
    requestId: request.requestId,
    backendId: request.backendId,
    taskType: request.taskType,
    schemaId: request.schemaId,
    status: "running",
    createdAt,
    startedAt: createdAt,
    progress: { phase: "starting_backend", label: PROGRESS_LABELS.starting_backend, updatedAt: createdAt },
    controller, settled, resolveSettled
  };
  context.runs.set(request.requestId, run);
  const callerAbort = () => controller.abort();
  callerSignal?.addEventListener("abort", callerAbort, { once: true });
  if (callerSignal?.aborted) callerAbort();
  const started = Date.now();
  let executionRequest = request;
  try {
    setRunProgress(run, "preparing_request");
    const preparedAgent = await prepareRuntimeAgentRun(request);
    if (preparedAgent) {
      executionRequest = preparedAgent.request;
      run.agentRun = preparedAgent.agentRun;
    }
    setRunProgress(run, "waiting_for_provider");
    const result = await executeCompletion(manifest, executionRequest, controller.signal, context.config.executor);
    run.status = "succeeded";
    run.output = result.output;
    if (run.agentRun) {
      run.agentRun = finalizeRuntimeAgentRun(run.agentRun, request, result.output);
    }
    run.outputBytes = result.outputBytes;
    run.schemaValid = result.schemaValid;
    if (result.repaired === true) run.repaired = true;
    if (result.repairAttempted === true) run.repairAttempted = true;
    if (result.repairSucceeded === true) run.repairSucceeded = true;
    run.finishedAt = new Date().toISOString();
    run.latencyMs = Date.now() - started;
    setRunProgress(run, "complete", "succeeded");
    context.auditSink({
      requestId: run.requestId, backendId: run.backendId, adapterVersion: context.adapterVersion,
      taskType: run.taskType, startedAt: run.startedAt!, latencyMs: run.latencyMs,
      outputBytes: result.outputBytes, schemaValid: result.schemaValid,
      ...(result.repaired === true ? { repaired: true } : {}),
      ...(result.repairAttempted === true ? { repairAttempted: true } : {}),
      ...(result.repairSucceeded === true ? { repairSucceeded: true } : {}),
      ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
      ...(result.executableVersion === undefined ? {} : { executableVersion: result.executableVersion })
    });
    return { statusCode: 200, payload: { ok: true, run: publicRun(run), output: result.output } };
  } catch (error) {
    const normalized = publicRuntimeError(error);
    run.status = normalized.code === "CANCELLED" ? "cancelled" : "failed";
    run.error = normalized;
    run.outputBytes = 0;
    run.schemaValid = false;
    if (hasRepairAttempt(error)) {
      run.repairAttempted = true;
      run.repairSucceeded = false;
    }
    if (run.agentRun) {
      run.agentRun = appendAgenticVdtRunEvent(
        run.agentRun,
        {
          type: "error",
          title: normalized.code === "CANCELLED" ? "Provider execution cancelled" : "Provider execution failed",
          message: normalized.message,
          metadata: { code: normalized.code }
        },
        { phase: "reporting", status: normalized.code === "CANCELLED" ? "cancelled" : "failed" }
      );
    }
    run.finishedAt = new Date().toISOString();
    run.latencyMs = Date.now() - started;
    setRunProgress(run, normalized.code === "CANCELLED" ? "cancelled" : "error", run.status);
    context.auditSink({
      requestId: run.requestId, backendId: run.backendId, adapterVersion: context.adapterVersion,
      taskType: run.taskType, startedAt: run.startedAt!, latencyMs: run.latencyMs,
      outputBytes: 0, schemaValid: false,
      ...(hasRepairAttempt(error) ? { repairAttempted: true, repairSucceeded: false } : {}),
      errorCode: normalized.code
    });
    return { statusCode: error instanceof LocalHttpRouteError ? error.statusCode : normalized.code === "CANCELLED" ? 409 : 502, payload: { ok: false, run: publicRun(run), error: normalized } };
  } finally {
    callerSignal?.removeEventListener("abort", callerAbort);
    if (smartLane) {
      if (run.error?.code === "CLEANUP_UNCONFIRMED") smartLane.quarantines.add(executionKey);
      if (smartLane.activeRequestId === request.requestId) delete smartLane.activeRequestId;
      if (!smartLane.quarantines.size && smartWorkspaceId) context.smartLanes.delete(smartWorkspaceId);
    }
    run.resolveSettled();
  }
}

function assertManifestSupportsContract(manifest: BackendManifest, request: CompletionRequest): void {
  if (!isVdtSchemaId(request.schemaId) || !schemaSupportsTask(request.schemaId, request.taskType)) {
    throw new LocalRuntimeError(
      400,
      "UNSUPPORTED_CONTRACT",
      `Backend ${manifest.id} received invalid task/schema contract ${request.taskType}/${request.schemaId}.`
    );
  }

  if (!manifest.taskTypes.includes(request.taskType) || !manifest.schemaIds.includes(request.schemaId)) {
    throw new LocalRuntimeError(
      400,
      "UNSUPPORTED_CONTRACT",
      `Backend ${manifest.id} does not advertise ${request.taskType}/${request.schemaId}. Refresh or restart the VDT local runtime so it can load the current task/schema registry.`
    );
  }
}

interface PreparedRuntimeAgentRun {
  request: CompletionRequest;
  agentRun: VdtAgentRun;
}

async function prepareRuntimeAgentRun(request: CompletionRequest): Promise<PreparedRuntimeAgentRun | undefined> {
  if (request.schemaId === "connection-test-v1") return undefined;
  if (request.taskType !== "generate_tree" && request.taskType !== "deepen_node") return undefined;

  const agentRequest = request.taskType === "generate_tree"
    ? generateInputFromCompletionInput(request.input)
    : deepenInputFromCompletionInput(request.input);
  if (!agentRequest) return undefined;

  const library = await loadDefaultSkillLibrary();
  const prepared = prepareAgenticVdtRun(agentRequest, library);
  const agentRun = appendAgenticVdtRunEvent(
    prepared.run,
    {
      type: "model_call_started",
      title: request.taskType === "generate_tree" ? "Model call started" : "Deepen model call started",
      message:
        request.taskType === "generate_tree"
          ? `Generating graph from ${prepared.skillExcerpts.length} selected skill${prepared.skillExcerpts.length === 1 ? "" : "s"}.`
          : `Generating deepen patch from ${prepared.skillExcerpts.length} selected skill${prepared.skillExcerpts.length === 1 ? "" : "s"}.`,
      metadata: {
        taskType: request.taskType,
        selectedSkillIds: prepared.prompt.decompositionPlan.selectedSkillIds
      }
    },
    { phase: "generating_graph" }
  );

  return {
    request: request.taskType === "generate_tree" || request.taskType === "deepen_node"
      ? { ...request, input: enrichAgenticCompletionInput(request.input, prepared.prompt) }
      : request,
    agentRun
  };
}

function finalizeRuntimeAgentRun(agentRun: VdtAgentRun, request: CompletionRequest, output: unknown): VdtAgentRun {
  const resultProjectId = outputProjectId(output) ?? request.requestId;
  if (request.taskType === "generate_tree") {
    const validation = graphValidationSummaryFromGenerateOutput(output);
    return finalizeAgenticVdtRun(agentRun, {
      resultProjectId,
      finalReport: runtimeFinalReport(
        agentRun,
        "Generated a candidate VDT graph through the local runtime.",
        validation.message
      ),
      validationSummary: validation.message,
      draftGraph: output
    });
  }

  const withPatch = appendAgenticVdtRunEvent(
    agentRun,
    {
      type: "graph_patch",
      title: "Graph patch returned",
      message: "Deepen operation returned a candidate change set payload.",
      metadata: { targetNodeId: isRecord(output) ? output.targetNodeId : undefined }
    },
    { phase: "validating_graph" }
  );
  const withCompleted = appendAgenticVdtRunEvent(
    withPatch,
    {
      type: "model_call_completed",
      title: "Deepen model call completed",
      message: validationSummaryFromOutput(output),
      metadata: { targetNodeId: isRecord(output) ? output.targetNodeId : undefined }
    },
    { phase: "reporting" }
  );
  const validationSummary = validationSummaryFromOutput(output);
  const withReport = appendAgenticVdtRunEvent(
    withCompleted,
    {
      type: "final_report",
      title: "Deepen report prepared",
      message: "Prepared deepen run report after provider schema validation.",
      metadata: { targetNodeId: isRecord(output) ? output.targetNodeId : undefined }
    },
    { phase: "reporting", status: "succeeded" }
  );
  return {
    ...withReport,
    resultProjectId,
    finalReport: runtimeFinalReport(
      withReport,
      "Generated a candidate deepen patch through the local runtime.",
      validationSummary
    ),
    draftGraph: output
  };
}

function unwrapTaskInput(input: unknown): unknown {
  if (isRecord(input) && "data" in input) return input.data;
  return input;
}

function generateInputFromCompletionInput(input: unknown): GenerateVdtInputLike | undefined {
  const data = unwrapTaskInput(input);
  if (!isRecord(data)) return undefined;
  const rootKpi = boundedString(data.rootKpi) ?? boundedString(data.projectTitle) ?? boundedString(data.prompt);
  if (!rootKpi) return undefined;
  const request: GenerateVdtInputLike = { rootKpi };
  const industry = boundedString(data.industry);
  const businessContext = boundedString(data.businessContext);
  const unit = boundedString(data.unit);
  const timePeriod = boundedString(data.timePeriod);
  const goal = boundedString(data.goal);
  const levelOfDetail = boundedString(data.levelOfDetail);
  if (industry) request.industry = industry;
  if (businessContext) request.businessContext = businessContext;
  if (unit) request.unit = unit;
  if (timePeriod) request.timePeriod = timePeriod;
  if (goal) request.goal = goal;
  if (levelOfDetail) request.levelOfDetail = levelOfDetail;
  return request;
}

function deepenInputFromCompletionInput(input: unknown): GenerateVdtInputLike | undefined {
  const data = unwrapTaskInput(input);
  if (!isRecord(data)) return undefined;
  const project = projectFromDeepenInput(data);
  const targetNodeId = boundedString(data.targetNodeId) ?? boundedString(data.nodeId);
  const targetName = targetNameFromDeepenInput(data);
  const rootKpi = targetName ?? targetNodeId;
  if (!rootKpi) return undefined;
  const context = isRecord(data.context) ? data.context : undefined;
  const request: GenerateVdtInputLike = { rootKpi };
  const industry = boundedString(data.industry) ?? boundedString(project?.industry);
  const businessContext = boundedString(data.businessContext) ?? boundedString(project?.businessContext) ?? boundedString(project?.description);
  const goal = boundedString(context?.goal);
  const targetUnit = targetUnitFromDeepenInput(data);
  if (industry) request.industry = industry;
  if (businessContext) request.businessContext = businessContext;
  if (targetUnit) request.unit = targetUnit;
  if (goal) request.goal = goal;
  return request;
}

function targetNameFromDeepenInput(data: Record<string, unknown>): string | undefined {
  const targetNodeId = boundedString(data.targetNodeId) ?? boundedString(data.nodeId);
  const excerpt = isRecord(data.excerpt) ? data.excerpt : undefined;
  const project = projectFromDeepenInput(data);
  const graph = isRecord(project?.graph) ? project.graph : undefined;
  const nodes = Array.isArray(excerpt?.nodes)
    ? excerpt.nodes
    : Array.isArray(graph?.nodes)
      ? graph.nodes
      : [];
  const target = nodes.find((node): node is Record<string, unknown> => isRecord(node) && node.id === targetNodeId);
  return boundedString(target?.name);
}

function targetUnitFromDeepenInput(data: Record<string, unknown>): string | undefined {
  const targetNodeId = boundedString(data.targetNodeId) ?? boundedString(data.nodeId);
  const excerpt = isRecord(data.excerpt) ? data.excerpt : undefined;
  const project = projectFromDeepenInput(data);
  const graph = isRecord(project?.graph) ? project.graph : undefined;
  const nodes = Array.isArray(excerpt?.nodes)
    ? excerpt.nodes
    : Array.isArray(graph?.nodes)
      ? graph.nodes
      : [];
  const target = nodes.find((node): node is Record<string, unknown> => isRecord(node) && node.id === targetNodeId);
  return boundedString(target?.unit, 80);
}

function projectFromDeepenInput(data: Record<string, unknown>): Partial<VdtProject> | undefined {
  const project = data.project;
  return isRecord(project) ? project as Partial<VdtProject> : undefined;
}

function enrichAgenticCompletionInput(input: unknown, prompt: AgenticPromptPackage): unknown {
  const context = {
    selectedSkillIds: prompt.decompositionPlan.selectedSkillIds,
    decompositionPlan: prompt.decompositionPlan
  };
  if (isRecord(input)) {
    const hasAgenticPrompt = typeof input.userPrompt === "string" && input.userPrompt.includes("Agentic VDT preparation");
    return {
      ...input,
      agenticContext: context,
      ...(typeof input.systemPrompt === "string" && !hasAgenticPrompt
        ? { systemPrompt: `${input.systemPrompt}\n\n${prompt.systemPromptAddition}` }
        : {}),
      ...(typeof input.userPrompt === "string" && !hasAgenticPrompt
        ? { userPrompt: `${input.userPrompt}\n\n${prompt.userPromptAddition}` }
        : {})
    };
  }
  return {
    data: input,
    systemPrompt: prompt.systemPromptAddition,
    userPrompt: prompt.userPromptAddition,
    agenticContext: context
  };
}

function boundedString(value: unknown, maxLength = 2_000): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : undefined;
}

function outputProjectId(output: unknown): string | undefined {
  if (!isRecord(output)) return undefined;
  return boundedString(output.projectId) ?? boundedString(output.rootNodeId) ?? boundedString(output.projectTitle);
}

function validationSummaryFromOutput(output: unknown): string {
  if (!isRecord(output)) return "Provider output passed registered schema validation.";
  const nodes = Array.isArray(output.nodes) ? output.nodes.length : undefined;
  const edges = Array.isArray(output.edges) ? output.edges.length : undefined;
  if (nodes !== undefined && edges !== undefined) {
    return `Provider output passed registered schema validation: ${nodes} nodes, ${edges} edges.`;
  }
  return "Provider output passed registered schema validation.";
}

function graphValidationSummaryFromGenerateOutput(output: unknown): { valid: boolean; message: string } {
  if (!isRecord(output) || typeof output.rootNodeId !== "string" || !Array.isArray(output.nodes) || !Array.isArray(output.edges)) {
    return { valid: false, message: "Graph validation failed: provider output was not a graph-shaped generate_tree payload." };
  }

  const validation = validateGraph(
    {
      nodes: output.nodes,
      edges: output.edges
    } as VdtGraph,
    output.rootNodeId
  );
  if (validation.valid && validation.warnings.length === 0) {
    return {
      valid: true,
      message: `Graph validation passed: ${output.nodes.length} nodes, ${output.edges.length} decomposition edges.`
    };
  }

  const issues = [...validation.errors, ...validation.warnings].map((issue: VdtWarning) => issue.message).slice(0, 6);
  return {
    valid: false,
    message: `Graph validation failed: ${issues.join("; ")}`
  };
}

function runtimeFinalReport(agentRun: VdtAgentRun, headline: string, validationSummary: string): string {
  return [
    headline,
    `Selected skills: ${agentRun.selectedSkills.map((skill) => skill.id).join(", ") || "none"}.`,
    `Validation result: ${validationSummary}`
  ].join("\n");
}

function hasRepairAttempt(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { repairAttempted?: unknown }).repairAttempted === true;
}

function isSoftModelListFailure(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return code === "BACKEND_NOT_INSTALLED" || code === "AUTH_REQUIRED" || code === "CANCELLED";
}

export function cancelRuntimeRequest(requestId: string, context: LocalRuntimeContext): RuntimeResult {
  const run = context.runs.get(requestId);
  if (!run) throw new LocalRuntimeError(404, "RUN_NOT_FOUND", "Run was not found.");
  if (run.status !== "running") throw new LocalRuntimeError(409, "RUN_NOT_ACTIVE", "Run is not active.");
  run.controller.abort();
  setRunProgress(run, "cancelled");
  return { statusCode: 202, payload: { ok: true, requestId, status: "cancelling" } };
}

/** Smart HTTP cancellation acknowledges executor close/cleanup, not merely the
 * abort signal. Ordinary agent/IPC cancellation retains its existing contract. */
export async function cancelRuntimeRequestWithAcknowledgement(requestId: string, context: LocalRuntimeContext): Promise<RuntimeResult> {
  const run = context.runs.get(requestId);
  if (!run) throw new LocalRuntimeError(404, "RUN_NOT_FOUND", "Run was not found.");
  if (run.taskType !== "suggest_incoming_kpis") return cancelRuntimeRequest(requestId, context);
  if (run.status === "running") { run.controller.abort(); setRunProgress(run, "cancelled"); }
  await run.settled;
  if (run.error?.code === "CLEANUP_UNCONFIRMED") return { statusCode: 409, payload: { ok: false, requestId, error: run.error, cleanupConfirmed: false } };
  return { statusCode: 200, payload: { ok: true, requestId, status: run.status, cleanupConfirmed: true } };
}

export async function resolveSmartRuntimeExecution(model: string | undefined, context: LocalRuntimeContext, caller: AbortSignal, timeoutMs = 5_000, backendId = "codex_subscription", modelReasoning?: HarnessReasoningValue, localHttpSelection?: LocalHttpSelection): Promise<RuntimeResult> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new LocalRuntimeError(400, "INVALID_TIMEOUT", "Invalid metadata deadline.");
  const controller = new AbortController(), abort = () => controller.abort(); caller.addEventListener("abort", abort, { once: true }); if (caller.aborted) abort();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; abort(); }, Math.min(timeoutMs, 5_000));
  try {
    const env = context.config.executor?.env ?? process.env;
    if (["ollama", "lm_studio", "vllm"].includes(backendId)) {
      const manifest = context.manifests.get(backendId);
      if (!manifest?.localHttp || manifest.kind !== "local_http") throw new LocalRuntimeError(404, "UNKNOWN_BACKEND", "The selected host does not expose this local model backend.");
      const capabilities = await readLocalSmartReasoningCapabilities(manifest, model ?? "", controller.signal, context.config.executor, localHttpSelection,
        "suggest_incoming_kpis", modelReasoning === FAST_LOCAL_REASONING);
      const reasoningValues = capabilities?.values ?? [];
      const effective = resolveLocalReasoning(capabilities, modelReasoning);
      if (!effective.supported) throw new LocalRuntimeError(422, "REASONING_UNSUPPORTED", "The selected local model does not advertise this reasoning setting.");
      const bindingVersion = `sha256:${createHash("sha256").update(JSON.stringify([
        "smart-local-metadata.v1", backendId, manifest.localHttp.baseUrl, model, modelReasoning ?? null,
        ...(effective.value !== modelReasoning ? [effective.value ?? null] : []),
        ...(localHttpSelection ? [localHttpSelection.profileVersion, localHttpSelection.modelRevision] : [])
      ])).digest("hex")}`;
      return { statusCode: 200, payload: { ok: true, identity: { backendId, modelId: model, requestModel: model, modelResolution: "exact", bindingVersion, credentialEpoch: "manifest-no-credential.v1", processingBoundary: localHttpSelection ? "on_device" : "unverified", reasoningValues } } };
    }
    if (context.config.executor?.requireVerifiedLocalHttp || localHttpSelection !== undefined) throw new LocalRuntimeError(422, "LOCAL_TARGET_REJECTED", "This backend cannot use a verified local model selection.");
    const identity = await resolveSmartHarnessIdentity(backendId, model, controller.signal, env, modelReasoning);
    controller.signal.throwIfAborted();
    return { statusCode: 200, payload: { ok: true, identity } };
  } catch (error) {
    if ((error as { code?: string })?.code === "CLEANUP_UNCONFIRMED") throw error;
    if (controller.signal.aborted) throw new LocalRuntimeError(timedOut ? 504 : 409, timedOut ? "TIMEOUT" : "CANCELLED", "Smart metadata admission did not complete within its active request.");
    throw error;
  } finally { clearTimeout(timer); caller.removeEventListener("abort", abort); }
}

/** Privileged host reconciliation hook; absent from model tools and wire input. */
export function confirmSmartRuntimeCleanup(input: { workspaceId: string; backendId: string; model?: string; terminalCleanupConfirmedByHost: true }, context: LocalRuntimeContext): void {
  if (input.terminalCleanupConfirmedByHost !== true) return;
  const lane = context.smartLanes.get(input.workspaceId);
  lane?.quarantines.delete(JSON.stringify([input.backendId, input.model ?? null]));
  if (lane && !lane.activeRequestId && !lane.quarantines.size) context.smartLanes.delete(input.workspaceId);
}

export function getRuntimeRun(requestId: string, context: LocalRuntimeContext): RuntimeResult {
  const run = context.runs.get(requestId);
  if (!run) throw new LocalRuntimeError(404, "RUN_NOT_FOUND", "Run was not found.");
  return { statusCode: 200, payload: { ok: true, run: publicRun(run) } };
}

export async function openRuntimeProviderAuth(backendId: string, context: LocalRuntimeContext): Promise<RuntimeResult> {
  const manifest = context.manifests.get(backendId);
  if (!manifest) throw new LocalRuntimeError(404, "UNKNOWN_BACKEND", "Unknown backendId.");
  if (manifest.kind !== "subscription_cli" && manifest.kind !== "custom_cli") {
    throw new LocalRuntimeError(400, "AUTH_ACTION_UNAVAILABLE", "Provider authentication is only available for subscription backends.");
  }
  if (manifest.cli?.authArgs?.length) {
    if (context.authInProgress.has(backendId)) {
      throw new LocalRuntimeError(409, "AUTH_ALREADY_IN_PROGRESS", `${manifest.label} sign-in is already in progress.`);
    }

    const agentId = subscriptionAgentIdForBackend(backendId);
    if (!agentId) {
      throw new LocalRuntimeError(501, "AUTH_ACTION_UNAVAILABLE", "Provider authentication is not available for this backend.");
    }
    context.authInProgress.add(backendId);
    try {
      const detection = await detectSubscriptionCli(agentId, context.config.detection ?? {});
      if (!detection.installed || !detection.executable) {
        throw new LocalRuntimeError(404, "BACKEND_NOT_INSTALLED", `${manifest.label} is not installed.`);
      }

      if (detection.cursorLaunchIssue) {
        throw new LocalRuntimeError(409, "CURSOR_LAUNCH_UNAVAILABLE", windowsCursorLaunchIssueMessage(detection.cursorLaunchIssue));
      }
      const execImpl = context.config.providerAuth?.execFile ?? execFileAsync;
      const authEnvironment = context.config.providerAuth?.env ?? process.env;
      const target = agentId === "cursor-agent"
        ? cursorLaunchTarget(detection.executable, manifest.cli.authArgs, authEnvironment)
        : { executable: detection.executable, args: [...manifest.cli.authArgs], env: authEnvironment, bundled: false };
      await execImpl(target.executable, target.args, {
        encoding: "utf8",
        timeout: context.config.providerAuth?.timeoutMs ?? PROVIDER_AUTH_TIMEOUT_MS,
        maxBuffer: PROVIDER_AUTH_MAX_BUFFER_BYTES,
        windowsHide: true,
        shell: false,
        env: target.env
      });

      const verifiedAgent = target.bundled
        ? await probeCursorStatus(detection.executable, {})
        : await verifyRuntimeProviderAuth(context, agentId);
      if (!isRecord(verifiedAgent) || verifiedAgent.status !== "ready") {
        throw new LocalRuntimeError(
          401,
          "AUTH_NOT_VERIFIED",
          `${manifest.label} sign-in finished, but the CLI still cannot run authenticated requests.`
        );
      }

      return {
        statusCode: 200,
        payload: {
          ok: true,
          backendId,
          action: "authenticated",
          label: `${manifest.label} authenticated.`
        }
      };
    } catch (error) {
      if (error instanceof LocalRuntimeError) throw error;
      const execError = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
      if (execError.killed || execError.code === "ETIMEDOUT" || execError.signal === "SIGTERM") {
        throw new LocalRuntimeError(408, "AUTH_TIMEOUT", `${manifest.label} sign-in timed out before browser confirmation.`);
      }
      throw new LocalRuntimeError(
        401,
        "AUTH_LOGIN_FAILED",
        `${manifest.label} sign-in did not complete. Try again or run the provider CLI login command in a terminal.`
      );
    } finally {
      context.authInProgress.delete(backendId);
    }
  }
  const action = providerAuthAction(backendId);
  if (!action) {
    throw new LocalRuntimeError(501, "AUTH_ACTION_UNAVAILABLE", "Provider authentication is not available for this backend.");
  }
  return { statusCode: 200, payload: { ok: true, backendId, ...action } };
}

function subscriptionAgentIdForBackend(backendId: string): SubscriptionCliId | undefined { return getHarnessDefinition(backendId)?.id; }

export function parseCompletionPayload(value: unknown, transport: "http" | "sidecar" = "http"): CompletionRequest {
  if (!isRecord(value)) throw new LocalRuntimeError(400, "INVALID_BODY", "Completion body must be an object.");
  for (const forbidden of ["command", "args", "providerConfig", "schema", "systemPrompt", "userPrompt", "cwd", "env", "extraArgs"]) {
    if (forbidden in value) throw new LocalRuntimeError(400, "FORBIDDEN_FIELD", `Completion body must not include ${forbidden}.`);
  }
  const allowed = new Set(["requestId", "backendId", "taskType", "schemaId", "input", "model", "modelReasoning", "timeoutMs", "localHttpSelection"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new LocalRuntimeError(400, "UNKNOWN_FIELD", `Unknown completion field: ${key}.`);
  }
  const requestId = typeof value.requestId === "string" ? value.requestId : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new LocalRuntimeError(400, "INVALID_REQUEST_ID", "requestId must be a UUID.");
  }
  const backendId = typeof value.backendId === "string" ? value.backendId : "";
  const taskType = typeof value.taskType === "string" && TASK_TYPES.has(value.taskType as VdtAiTaskType)
    ? value.taskType as VdtAiTaskType
    : undefined;
  const schemaId = typeof value.schemaId === "string" && isVdtSchemaId(value.schemaId) ? value.schemaId : undefined;
  if (!backendId) throw new LocalRuntimeError(400, "INVALID_BACKEND_ID", "backendId is required.");
  if (!taskType) throw new LocalRuntimeError(400, "INVALID_TASK_TYPE", "taskType is not approved.");
  if (!schemaId || !schemaSupportsTask(schemaId, taskType)) {
    throw new LocalRuntimeError(400, "INVALID_SCHEMA_ID", "schemaId is not approved for this task.");
  }
  let timeoutMs = value.timeoutMs;
  if (timeoutMs !== undefined && (typeof timeoutMs !== "number" || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > EXECUTION_LIMITS.timeoutMs)) {
    throw new LocalRuntimeError(400, "INVALID_TIMEOUT", `timeoutMs must be at most ${EXECUTION_LIMITS.timeoutMs}.`);
  }
  // Neither paired HTTP nor the generic dev-runtime endpoint can opt into the
  // longer budget. Web Prepare/Retry passes through the dedicated Smart service.
  if (transport !== "sidecar" && taskType === "suggest_incoming_kpis" && backendId === "ollama" && timeoutMs !== undefined) {
    timeoutMs = Math.min(timeoutMs, KPI_SUGGESTION_LIMITS.apiTimeoutMs);
  }
  if (value.model !== undefined && (typeof value.model !== "string" || value.model.length > 160 || value.model.includes("\0"))) {
    throw new LocalRuntimeError(400, "INVALID_MODEL", "model must be a bounded string.");
  }
  if (value.modelReasoning !== undefined && !isHarnessReasoningValue(value.modelReasoning)) throw new LocalRuntimeError(400, "INVALID_REASONING", "modelReasoning must be a bounded provider reasoning value.");
  const localHttpSelection = readRuntimeLocalHttpSelection(value.localHttpSelection);
  return {
    requestId,
    backendId,
    taskType,
    schemaId,
    input: value.input,
    ...(localHttpSelection && { localHttpSelection }),
    ...(typeof value.model === "string" ? { model: value.model } : {}),
    ...(isHarnessReasoningValue(value.modelReasoning) ? { modelReasoning: value.modelReasoning } : {}),
    ...(typeof timeoutMs === "number" ? { timeoutMs } : {})
  };
}

export function readRuntimeLocalHttpSelection(value: unknown): LocalHttpSelection | undefined {
  if (value === undefined) return undefined;
  const selection = parseLocalHttpSelection(value);
  if (!selection) throw new LocalRuntimeError(400, "INVALID_LOCAL_SELECTION", "A local HTTP selection must reference an exact host profile version and model revision.");
  return selection;
}

export function parseRuntimeBackendTestSelection(value: unknown): { model?: string; localHttpSelection?: LocalHttpSelection; modelReasoning?: HarnessReasoningValue } {
  if (value === undefined) return {};
  if (!isRecord(value) || Object.keys(value).some(key => !["model", "modelReasoning", "localHttpSelection"].includes(key))) {
    throw new LocalRuntimeError(400, "UNKNOWN_FIELD", "A diagnostic accepts only the model, reasoning and local HTTP selection.");
  }
  const { model, modelReasoning } = value;
  if (model !== undefined && (typeof model !== "string" || !model || model.length > 160 || model.includes("\0"))) {
    throw new LocalRuntimeError(400, "INVALID_MODEL", "An explicit bounded model ID is required.");
  }
  const localHttpSelection = readRuntimeLocalHttpSelection(value.localHttpSelection);
  if (modelReasoning !== undefined && !isHarnessReasoningValue(modelReasoning))
    throw new LocalRuntimeError(400, "INVALID_REASONING", "modelReasoning must be a bounded provider reasoning value.");
  return { ...(model !== undefined && { model }), ...(modelReasoning !== undefined && { modelReasoning }), ...(localHttpSelection && { localHttpSelection }) };
}

function publicRun(run: ActiveRun): RunSnapshot {
  const { controller: _controller, settled: _settled, resolveSettled: _resolve, ...snapshot } = run;
  return snapshot;
}

function publicRuntimeError(error: unknown): { code: string; message: string } {
  if (error instanceof LocalHttpRouteError) return { code: error.code, message: error.message };
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "EXECUTION_FAILED";
  const messages: Record<string, string> = {
    CANCELLED: "Completion was cancelled.",
    TIMEOUT: "Backend execution timed out.",
    CLEANUP_UNCONFIRMED: "Backend cleanup could not be confirmed; Smart execution is quarantined.",
    OUTPUT_TOO_LARGE: "Backend output exceeded the configured limit.",
    OUTPUT_LINE_TOO_LARGE: "Backend output line exceeded the configured limit.",
    SCHEMA_INVALID: "Backend output failed schema validation.",
    SKILL_AUTHOR_CONTEXT_LIMIT: "The complete tree and skill guidance cannot fit the bounded local Skill Author context. Reduce the input or choose another model.",
    SKILL_AUTHOR_OUTPUT_LIMIT: "Skill Author exhausted its bounded output budget before completing an answer. Try again or choose a faster model.",
    BACKEND_NOT_INSTALLED: "Backend executable is not installed.",
    UNSAFE_CONFIGURATION: "Backend is not certified for isolated execution.",
    LOCAL_HTTP_FAILED: "Local model endpoint failed.",
    INVALID_PROVIDER_RESPONSE: "Local model returned an invalid response.",
    AUTH_REQUIRED: "Backend account authentication is required.",
    RATE_LIMITED: "Backend account allowance or request limit was reached.",
    REASONING_UNSUPPORTED: "This model cannot honor the selected reasoning setting. Choose a supported level or explicitly use Provider default.",
    CREDENTIAL_IDENTITY_UNVERIFIED: "This host cannot verify changes to the CLI credential source. Recheck CLI sign-in or choose another connection.",
    POLICY_DISABLED: "Backend access is disabled by the current plan or organization policy.",
    BACKEND_PARSE_FAILED: "Backend output could not be parsed as the required structured response.",
    BACKEND_EXIT_FAILED: "Backend process exited before producing a valid response."
  };
  return { code, message: messages[code] ?? "Backend execution failed." };
}

function providerAuthAction(backendId: string): { action: "instructions"; label: string; instructions: string; docsUrl: string } | undefined {
  if (backendId === "cursor_subscription") {
    return {
      action: "instructions",
      label: "Cursor Agent authentication",
      instructions: "Use Cursor's official Agent sign-in flow, then rescan this provider in VDT Studio Desktop.",
      docsUrl: "https://docs.cursor.com/agent"
    };
  }
  if (backendId === "codex_subscription") {
    return {
      action: "instructions",
      label: "Codex CLI authentication",
      instructions: "Use the official Codex CLI sign-in flow, then rescan this provider in VDT Studio Desktop.",
      docsUrl: "https://developers.openai.com/codex/cli"
    };
  }
  if (backendId === "claude_subscription") {
    return {
      action: "instructions",
      label: "Claude Code authentication",
      instructions: "Use Claude Code's official sign-in flow, then rescan this provider in VDT Studio Desktop.",
      docsUrl: "https://docs.anthropic.com/en/docs/claude-code"
    };
  }
  if (backendId === "copilot_subscription") {
    return {
      action: "instructions",
      label: "GitHub Copilot CLI authentication",
      instructions: "Use GitHub Copilot CLI's official sign-in flow, then rescan this provider in VDT Studio Desktop.",
      docsUrl: "https://docs.github.com/en/copilot"
    };
  }
  const harness = getHarnessDefinition(backendId);
  return harness ? { action: "instructions", label: `${harness.name} sign-in`, instructions: "Complete sign-in using this system’s official CLI setup, then rescan and test the connection.", docsUrl: harness.docsUrl } : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
