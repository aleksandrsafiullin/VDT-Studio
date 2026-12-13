import { isAdaptiveReasoningOffer } from "./adaptive-reasoning";
import { assertAnalyticalAdmission, hostExecutionAdmission } from "./execution-binding-admission";
import type { ChatStarterInput, ChatStarterOutput } from "@vdt-studio/vdt-core";
import { createHash } from "node:crypto";
import { recentClaudeCliCatalog } from "@/lib/claude-cli-catalog";
import { registerHarnessSessionBindings, isCurrentHarnessSession } from "./harness-session-bindings";
import { mkdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { getSubscriptionCliAdapter, isCheckpointReasoningEffort, isClaudeReasoningEffort, type ClaudeReasoningEffort, type ReasoningEffort, type SubscriptionCliModelOption } from "@vdt-studio/model-bridge";
import {
  AgentRunStore,
  AgentRunStateSupervisorPersistence,
  createDefaultToolRegistry,
  registerInputEditsTool,
  createVdtAgentRuntime,
  resolveResearchProviderFromEnv,
  type AgentDecisionProvider,
  type AgentExecutionEngine,
  type AgentExecutionSummaryV2,
  type AgentSupervisorPersistence,
  type ResearchProviderEnv,
  type ResearchProviderResolverOptions,
  type ToolRegistry,
  type VdtAgentPublicStartRequest,
  type VdtAgentStartRequest
} from "@vdt-studio/vdt-agent-runtime";
import {
  createStorageWriteActor,
  resolveTrustedStorageWriteMode,
  type StorageWriteEnvironment
} from "../../vdt/storage-write-adapter";
import {
  createLazySqliteAgentRunPersistence,
  openAgentRunPersistenceDatabase,
  resolveCliSessionForbiddenRoots
} from "./persistence";
import { readInterruptedRevision } from "./interrupted-revision";
import {
  createLazyProjectedSqliteAgentSupervisorPersistence,
  createLazySqliteAgentSupervisorPersistence
} from "./sqlite-supervisor-persistence";
import { createManagedAwareAiProvider } from "./managed-ai-provider";
import {
  AgentExecutionBindingError,
  AgentExecutionBindingRegistry,
  createDefaultModelAgentExecutionBinding,
  executionBindingSummary,
  isExternalCliExecutionBinding,
  isLegacyModelExecutionBinding,
  isStructuredModelExecutionBinding,
  type AgentExecutionBindingDefinition,
  type LegacyModelAgentExecutionBindingDefinition
} from "./execution-bindings";
import { TARGET_MODEL_AGENT_TOOLS, modelAgentToolCatalogHash, registerModelAgentSchemaTool } from "./model-agent-tool-catalog";
import { createCliQuickEdit } from "./cli-quick-edit";
import { WarmCliPool, isolatedCliReview, type CliWorkerProfile } from "./warm-cli-pool";
import { cliSessionModelBindingId, matchesCliSessionBinding } from "./cli-session-model-binding";
import { LocalModelAgentBindingRegistrar, localModelAgentBindingsEnabled } from "./local-model-bindings";
import { registerOutcomeAdmission } from "./outcome-admission";
import { registerWorkspaceOperationTools } from "./workspace-operation-tools";
import { registerEditorHandoffTools } from "./editor-handoff-tools";
import { retainedDatasetProvider } from "./dataset-provider";
import { createPackagedCursorBinding, packagedCursorActivations } from "./packaged-cursor-binding";
import { standardPackagedCursorProfile, type PackagedCursorAuthStatus } from "./packaged-cursor-profile";

const runtimeGlobal = globalThis as typeof globalThis & {
  __vdtBoundWorkbookReaders?: WeakMap<AgentRunStore, BoundWorkbookReader>;
  __vdtNamedWorkbookScopeReaders?: WeakMap<AgentRunStore, NamedWorkbookScopeReader>;
  __vdtScenarioRevisionReaders?: WeakMap<AgentRunStore, ScenarioRevisionReader>;
  __vdtInterruptedRevisionReaders?: WeakMap<AgentRunStore, InterruptedRevisionReader>;
  __vdtAgentRuntime?: ReturnType<typeof createVdtAgentRuntime>;
  __vdtAgentExecutionBindingRegistry?: AgentExecutionBindingRegistry;
  __vdtSqliteBackedAgentRunStores?: WeakSet<AgentRunStore>;
  __vdtAgentSupervisorReadAuthorities?: WeakMap<AgentRunStore, AgentSupervisorPersistence>;
  __vdtExternalAgentEngines?: Map<string, AgentExecutionEngine>;
  __vdtWarmCliPool?: WarmCliPool;
  __vdtActiveCliPlans?: Set<string>;
  __vdtWarmCliProfiles?: WeakMap<AgentExecutionEngine, CliWorkerProfile>;
  __vdtCursorSessionBindingProbe?: Promise<void>;
  __vdtPackagedCursorConnection?: PackagedCursorConnection;
  __vdtCliSessionRegistrationOutcomes?: Map<CliSessionRegistrarKey, CliSessionRegistrationOutcome>;
  __vdtCliSessionRegistrationTimes?: Map<CliSessionRegistrarKey, number>;
  __vdtCliReasoningRegistrationVersion?: number;
};

// Re-admit additive model/effort bindings once after development hot reload.
// Existing immutable bindings and running sessions retain their original engine.
if (runtimeGlobal.__vdtCliReasoningRegistrationVersion !== 4) {
  runtimeGlobal.__vdtCliSessionRegistrationOutcomes?.delete("codex");
  runtimeGlobal.__vdtCliSessionRegistrationOutcomes?.delete("cursor");
  runtimeGlobal.__vdtCliSessionRegistrationOutcomes?.delete("claude");
  runtimeGlobal.__vdtCliReasoningRegistrationVersion = 4;
}

const CLI_SESSION_REGISTRAR_KEYS = ["cursor", "codex", "claude"] as const;
type CliSessionRegistrarKey = typeof CLI_SESSION_REGISTRAR_KEYS[number];
type CliSessionRegistrationOutcome = "registered" | "absent" | "failed";
type CliSessionRegistrationResult = Exclude<CliSessionRegistrationOutcome, "failed">;

function cliSessionRegistrationOutcomes(): Map<CliSessionRegistrarKey, CliSessionRegistrationOutcome> {
  if (!runtimeGlobal.__vdtCliSessionRegistrationOutcomes) {
    runtimeGlobal.__vdtCliSessionRegistrationOutcomes = new Map();
  }
  return runtimeGlobal.__vdtCliSessionRegistrationOutcomes;
}

function cliSessionRegistrationNeeded(key: CliSessionRegistrarKey): boolean {
  if (key === "claude" && recentClaudeCliCatalog()?.models.some((model) =>
    isSafeCliModelId(model.id) && [undefined, ...(model.reasoningEfforts ?? []).filter(isClaudeReasoningEffort)].some((effort) =>
      !agentExecutionBindingRegistry.has(cliSessionModelBindingId(CLAUDE_SESSION_EXECUTION_BINDING_ID, model.id, effort))
    )
  )) return true;
  const outcome = cliSessionRegistrationOutcomes().get(key);
  return (outcome !== "registered" && outcome !== "absent") ||
    Date.now() - (runtimeGlobal.__vdtCliSessionRegistrationTimes?.get(key) ?? 0) >= 60_000;
}

function cliSessionRegistrationProbeNeeded(): boolean {
  return CLI_SESSION_REGISTRAR_KEYS.some(cliSessionRegistrationNeeded);
}

const sqliteBackedAgentRunStores =
  runtimeGlobal.__vdtSqliteBackedAgentRunStores ?? new WeakSet<AgentRunStore>();
const supervisorReadAuthorities =
  runtimeGlobal.__vdtAgentSupervisorReadAuthorities
  ?? new WeakMap<AgentRunStore, AgentSupervisorPersistence>();
const boundWorkbookReaders = runtimeGlobal.__vdtBoundWorkbookReaders
  ?? new WeakMap<AgentRunStore, BoundWorkbookReader>();
const namedWorkbookScopeReaders = runtimeGlobal.__vdtNamedWorkbookScopeReaders
  ?? new WeakMap<AgentRunStore, NamedWorkbookScopeReader>();
const scenarioRevisionReaders = runtimeGlobal.__vdtScenarioRevisionReaders
  ?? new WeakMap<AgentRunStore, ScenarioRevisionReader>();
type InterruptedRevisionReader = (snapshot: Parameters<typeof readInterruptedRevision>[1],
  receipt: Parameters<typeof readInterruptedRevision>[2], hash: (value: unknown) => string) => ReturnType<typeof readInterruptedRevision>;
const interruptedRevisionReaders = runtimeGlobal.__vdtInterruptedRevisionReaders
  ?? new WeakMap<AgentRunStore, InterruptedRevisionReader>();

export const agentRuntime =
  runtimeGlobal.__vdtAgentRuntime ?? createVdtAgentRuntime({
    store: createAgentRunStore(),
    tools: createAgentToolRegistryFromEnv()
  });

registerWorkspaceOperationTools(agentRuntime.tools, undefined, readScenarioRevision);
registerOutcomeAdmission(agentRuntime.tools);
registerInputEditsTool(agentRuntime.tools);
registerEditorHandoffTools(agentRuntime.tools);
registerModelAgentSchemaTool(agentRuntime.tools);

const cliSessionCanaryEnabled = isCliSessionCanaryEnabled();
const standardCursorProfile = standardPackagedCursorProfile();
const cursorDesktopActivations = standardCursorProfile ? [] : packagedCursorActivations();
interface PackagedCursorModel {
  id: string;
  label: string;
  bindingId: string;
}
interface PackagedCursorSnapshot {
  status: PackagedCursorAuthStatus;
  models: readonly PackagedCursorModel[];
}
interface PackagedCursorConnection {
  snapshot: PackagedCursorSnapshot | undefined;
  refreshedAt: number;
  refresh?: Promise<PackagedCursorSnapshot>;
  signIn?: Promise<PackagedCursorSnapshot>;
}
const cursorDesktopConnection: PackagedCursorConnection = runtimeGlobal.__vdtPackagedCursorConnection ?? {
  snapshot: undefined,
  refreshedAt: 0
};
// A catalog load and its immediate start may share a measured snapshot.
const packagedCursorRefreshMs = 30_000;
let cursorDesktopBindingProbe: Promise<(PackagedCursorModel | undefined)[]> | undefined;

export const agentExecutionBindingRegistry =
  runtimeGlobal.__vdtAgentExecutionBindingRegistry ?? new AgentExecutionBindingRegistry([], {
    externalProfilesEnabled: cliSessionCanaryEnabled || Boolean(standardCursorProfile) || cursorDesktopActivations.length > 0,
    externalEngineWired: cliSessionCanaryEnabled || Boolean(standardCursorProfile) || cursorDesktopActivations.length > 0,
    allowUnverifiedExternalCanary: cliSessionCanaryEnabled
  });

const externalAgentEngines = runtimeGlobal.__vdtExternalAgentEngines ?? new Map<string, AgentExecutionEngine>();
// Next loads separate route modules. Use the same host lifetime as the engine
// registry so a selection in /bindings/warm reaches the actual /runs worker.
const warmPool = runtimeGlobal.__vdtWarmCliPool ??= new WarmCliPool();
const activeCliPlans = runtimeGlobal.__vdtActiveCliPlans ??= new Set<string>();
export const hasCliEditPlan = (runId: string) => activeCliPlans.has(runId);
const warmProfiles = runtimeGlobal.__vdtWarmCliProfiles ??= new WeakMap<AgentExecutionEngine, CliWorkerProfile>();
export function boundCliReview(engine: AgentExecutionEngine, modelId: string) {
  const profile = warmProfiles.get(engine);
  return profile && isolatedCliReview(profile, modelId);
}
const localModelBindingRegistrar = new LocalModelAgentBindingRegistrar(
  agentExecutionBindingRegistry,
  modelAgentToolCatalogHash(agentRuntime.tools)
);

ensureDefaultModelAgentBinding(agentExecutionBindingRegistry);

if (process.env.NODE_ENV !== "production" || standardCursorProfile) {
  runtimeGlobal.__vdtAgentRuntime = agentRuntime;
  runtimeGlobal.__vdtAgentExecutionBindingRegistry = agentExecutionBindingRegistry;
  runtimeGlobal.__vdtSqliteBackedAgentRunStores = sqliteBackedAgentRunStores;
  runtimeGlobal.__vdtAgentSupervisorReadAuthorities = supervisorReadAuthorities;
  runtimeGlobal.__vdtBoundWorkbookReaders = boundWorkbookReaders;
  runtimeGlobal.__vdtNamedWorkbookScopeReaders = namedWorkbookScopeReaders;
  runtimeGlobal.__vdtScenarioRevisionReaders = scenarioRevisionReaders;
  runtimeGlobal.__vdtInterruptedRevisionReaders = interruptedRevisionReaders;
  runtimeGlobal.__vdtExternalAgentEngines = externalAgentEngines;
  if (standardCursorProfile) runtimeGlobal.__vdtPackagedCursorConnection = cursorDesktopConnection;
}

export const CURSOR_SESSION_EXECUTION_BINDING_ID = "cursor_session_canary";
export const CODEX_SESSION_EXECUTION_BINDING_ID = "codex_session_canary";
export const CLAUDE_SESSION_EXECUTION_BINDING_ID = "claude_session_canary";

export async function selectWarmCliBinding(bindingId: string | null): Promise<boolean> {
  if (bindingId === null) return warmPool.select();
  if (!isCliSessionCanaryEnabled() || !resolveTrustedStorageWriteMode() || process.env.VDT_CLI_WARM_ENABLED === "false") return false;
  // The client already resolved the exact binding via GET /runs. Never run
  // provider discovery or trust caller-provided model, executable or auth.
  const engine = externalAgentEngines.get(bindingId);
  const profile = engine && warmProfiles.get(engine);
  if (!profile) return false;
  const definition = agentExecutionBindingRegistry.resolve(bindingId);
  const base = profile.slug === "claude" ? CLAUDE_SESSION_EXECUTION_BINDING_ID : CODEX_SESSION_EXECUTION_BINDING_ID;
  if (!isExternalCliExecutionBinding(definition)
    || definition.capability.backendId !== `${profile.slug}_subscription`
    || !matchesCliSessionBinding(bindingId, base, definition.modelId, definition.reasoningEffort)) return false;
  return warmPool.select(profile, definition.modelId);
}

export async function ensureServerManagedExecutionBindings(): Promise<void> {
  if (localModelAgentBindingsEnabled()) await localModelBindingRegistrar.refresh();
  if (cursorDesktopActivations.length > 0) {
    cursorDesktopBindingProbe ??= Promise.all(cursorDesktopActivations.map(registerPackagedCursorExecution));
    await cursorDesktopBindingProbe;
  }
  if (!cliSessionCanaryEnabled) return;
  await registerHarnessSessionBindings({ toolCatalogHash: modelAgentToolCatalogHash(agentRuntime.tools), allowedToolNames: TARGET_MODEL_AGENT_TOOLS, forbiddenRoots: resolveCliSessionForbiddenRoots(), register: registerCliSessionBinding, resolveBinding: resolveDurableSessionBinding });
  if (!cliSessionRegistrationProbeNeeded()) return;
  const existing = runtimeGlobal.__vdtCursorSessionBindingProbe;
  if (existing) {
    try {
      await existing;
    } catch {
      delete runtimeGlobal.__vdtCursorSessionBindingProbe;
    }
    if (!cliSessionRegistrationProbeNeeded()) return;
  }
  const probe = registerCliSessionCanaries();
  runtimeGlobal.__vdtCursorSessionBindingProbe = probe;
  try { await probe; }
  finally {
    if (runtimeGlobal.__vdtCursorSessionBindingProbe === probe) delete runtimeGlobal.__vdtCursorSessionBindingProbe;
  }
}

async function registerPackagedCursorExecution(
  activation: Parameters<typeof createPackagedCursorBinding>[0]["activation"]
): Promise<PackagedCursorModel | undefined> {
  try {
    const binding = await createPackagedCursorBinding({
      activation,
      toolCatalogHash: modelAgentToolCatalogHash(agentRuntime.tools),
      allowedToolNames: TARGET_MODEL_AGENT_TOOLS,
      forbiddenRoots: resolveCliSessionForbiddenRoots(),
      resolveBinding: async ({ runId }) => {
        const durable = await createAgentSupervisorReadPersistence().load(runId);
        if (!durable?.binding) {
          throw Object.assign(new Error("The durable Cursor session binding was not found."), {
            code: "CLI_SESSION_BINDING_NOT_FOUND"
          });
        }
        return durable.binding;
      }
    });
    registerCliSessionBinding(binding);
    if (!agentExecutionBindingRegistry.has(binding.bindingId)) return;
    return { id: binding.modelId, label: activation.evidence.catalogModelDisplayName, bindingId: binding.bindingId };
  } catch {
    // A failed qualification makes only this exact model unavailable.
  }
}

export function refreshPackagedCursorConnection(fresh = false): Promise<PackagedCursorSnapshot> {
  const profile = standardCursorProfile;
  if (!profile) return Promise.resolve({ status: "unsupported", models: [] });
  if (cursorDesktopConnection.signIn) return Promise.resolve(cursorDesktopConnection.snapshot ?? { status: "sign_in_required", models: [] });
  if (cursorDesktopConnection.refresh) return cursorDesktopConnection.refresh;
  if (!fresh && cursorDesktopConnection.snapshot && Date.now() - cursorDesktopConnection.refreshedAt < packagedCursorRefreshMs) {
    return Promise.resolve(cursorDesktopConnection.snapshot);
  }
  return startPackagedCursorRefresh(profile);
}

function startPackagedCursorRefresh(
  profile: NonNullable<ReturnType<typeof standardPackagedCursorProfile>>
): Promise<PackagedCursorSnapshot> {
  const refresh = (async (): Promise<PackagedCursorSnapshot> => {
    const status = await profile.authStatus().catch((): PackagedCursorAuthStatus => "unsupported");
    if (status !== "ready") return { status, models: [] };
    try {
      const activations = await profile.getActivations();
      const ids = activations.map(activation => activation.evidence.modelId);
      if (new Set(ids).size !== ids.length) return { status: "ready", models: [] };
      const bindings = await Promise.all(activations.map(registerPackagedCursorExecution));
      return { status: "ready", models: bindings.filter(model => model !== undefined) };
    } catch {
      return { status: "ready", models: [] };
    }
  })().then((snapshot) => {
    cursorDesktopConnection.snapshot = snapshot;
    cursorDesktopConnection.refreshedAt = Date.now();
    return snapshot;
  }).finally(() => {
    delete cursorDesktopConnection.refresh;
  });
  cursorDesktopConnection.refresh = refresh;
  return refresh;
}

export async function completePackagedCursorChatStarters(modelId: string | undefined, input: ChatStarterInput, signal: AbortSignal): Promise<ChatStarterOutput | undefined> {
  if (!standardCursorProfile && cursorDesktopActivations.length === 0) return undefined;
  const models = standardCursorProfile
    ? (await refreshPackagedCursorConnection()).models
    : (await (cursorDesktopBindingProbe ??= Promise.all(cursorDesktopActivations.map(registerPackagedCursorExecution))))
      .filter(model => model !== undefined);
  const model = modelId && modelId !== "auto" ? models.find(entry => entry.id === modelId) : models[0];
  const engine = model && externalAgentEngines.get(model.bindingId);
  if (!model || !engine || !("completeChatStarters" in engine) || typeof engine.completeChatStarters !== "function") {
    throw new Error("The selected managed Cursor model is unavailable.");
  }
  return await engine.completeChatStarters(model.bindingId, input, signal) as ChatStarterOutput;
}

export function signInPackagedCursor(): Promise<PackagedCursorSnapshot> {
  const profile = standardCursorProfile;
  if (!profile) return Promise.resolve({ status: "unsupported", models: [] });
  if (cursorDesktopConnection.signIn) return cursorDesktopConnection.signIn;
  const signIn = (async () => {
    await cursorDesktopConnection.refresh;
    cursorDesktopConnection.snapshot = { status: "sign_in_required", models: [] };
    try {
      await profile.signIn();
    } catch {
      await startPackagedCursorRefresh(profile);
      throw new Error("Cursor sign-in could not be completed. Recheck the connection or retry Sign in.");
    }
    return startPackagedCursorRefresh(profile);
  })().finally(() => {
    delete cursorDesktopConnection.signIn;
  });
  cursorDesktopConnection.signIn = signIn;
  return signIn;
}

export function isCurrentPackagedCursorBinding(bindingId: string): boolean {
  return !standardCursorProfile || !bindingId.startsWith("cursor_desktop_")
    || Boolean(cursorDesktopConnection.snapshot?.models.some(model => model.bindingId === bindingId));
}

export function externalAgentEngineForBinding(bindingId: string): AgentExecutionEngine | undefined {
  return externalAgentEngines.get(bindingId);
}

export function createAgentDecisionProvider(request: VdtAgentStartRequest, requestUrl: string): AgentDecisionProvider {
  // This compatibility loop sends a complete current observation every turn.
  // Retaining earlier observations repeats stale graph state and tool choices.
  return createManagedAwareAiProvider(resolveProviderRequest(request), requestUrl, {
    retainInitialContext: false
  }) as AgentDecisionProvider;
}

export const createAgentPlanningProvider = createAgentDecisionProvider;

export interface ResolvedAgentStartRequest {
  readonly request: VdtAgentStartRequest;
  readonly binding?: AgentExecutionBindingDefinition | undefined;
  readonly executionSummary?: AgentExecutionSummaryV2 | undefined;
}

/** Resolves the public binding ID on the server and converts it to the current
 * internal request shape. External bindings are never sent through this
 * compatibility adapter: they require the dedicated session engine wiring. */
export function resolveAgentStartRequest(
  request: VdtAgentPublicStartRequest
): ResolvedAgentStartRequest {
  if (!("executionBindingId" in request)) {
    const backendId = request.providerConfig?.backendId;
    if (standardCursorProfile && request.providerId === "local_runner"
      && typeof backendId === "string" && backendId.trim() === "cursor_subscription") {
      throw new AgentExecutionBindingError(
        "BINDING_DISABLED",
        "Packaged Cursor Agent runs require an exact managed profile binding."
      );
    }
    return { request };
  }

  const binding = isAdaptiveReasoningOffer(request.executionBindingId)
    ? agentExecutionBindingRegistry.resolveAdaptiveStart(request.executionBindingId, request.workspace, request.expectedExecution)
    : agentExecutionBindingRegistry.resolve(request.executionBindingId);
  if (!isCurrentHarnessSession(request.executionBindingId)) {
    throw new AgentExecutionBindingError("BINDING_DISABLED", "Harness settings changed. Refresh the connection before starting a new run.");
  }
  if (!isCurrentPackagedCursorBinding(request.executionBindingId)) {
    throw new AgentExecutionBindingError("BINDING_DISABLED", "The selected Cursor model is unavailable in the managed profile. Recheck the connection before starting a new run.");
  }
  const admission = hostExecutionAdmission(binding);
  assertAnalyticalAdmission(admission, "agent_run", request.options?.researchMode, request.expectedExecution);
  const { executionBindingId, expectedExecution: _expectedExecution, ...common } = request;
  void _expectedExecution;
  if (!admission.research) common.options = { ...common.options, researchMode: "off" };
  if (isStructuredModelExecutionBinding(binding)) {
    return {
      request: {
        ...common,
        executionBindingId,
        // Internal persistence still uses the legacy request envelope. This
        // marker never selects a provider; the public route branches to the
        // dedicated Supervisor before provider initialization.
        providerId: "model_agent"
      },
      binding
    };
  }
  if (isExternalCliExecutionBinding(binding)) {
    return {
      request: {
        ...common,
        executionBindingId,
        providerId: "external_cli_agent"
      },
      binding
    };
  }
  if (!isLegacyModelExecutionBinding(binding)) {
    throw new AgentExecutionBindingError(
      "EXTERNAL_ENGINE_NOT_WIRED",
      "The requested external execution engine is not wired into this route."
    );
  }

  const resolved: VdtAgentStartRequest = {
    ...common,
    executionBindingId,
    providerId: binding.legacyCompatibilityAdapter.providerId
  };
  return {
    request: resolved,
    binding,
    executionSummary: compatibilityExecutionSummary(binding)
  };
}

export function readAgentProviderConfig(
  request: VdtAgentStartRequest
): Record<string, unknown> | undefined {
  return resolveProviderRequest(request).providerConfig;
}

export function isLegacyAgentCompatibilityEnabled(
  env: {
    readonly NODE_ENV?: string | undefined;
    readonly VDT_AGENT_LEGACY_COMPATIBILITY_ENABLED?: string | undefined;
  } = process.env
): boolean {
  return (
    env.NODE_ENV === "test" ||
    env.VDT_AGENT_LEGACY_COMPATIBILITY_ENABLED === "true"
  );
}

export function isCliSessionCanaryEnabled(
  env: {
    readonly NODE_ENV?: string | undefined;
    readonly NEXT_PHASE?: string | undefined;
    readonly VDT_CURSOR_SESSION_CANARY_ENABLED?: string | undefined;
    readonly VDT_CLI_SESSION_CANARY_ENABLED?: string | undefined;
  } = process.env
): boolean {
  return env.NODE_ENV !== "production"
    && env.NEXT_PHASE !== "phase-production-build"
    && (env.VDT_CLI_SESSION_CANARY_ENABLED === "true" || env.VDT_CURSOR_SESSION_CANARY_ENABLED === "true");
}

export function isCursorSessionCanaryEnabled(
  env: {
    readonly NODE_ENV?: string | undefined;
    readonly NEXT_PHASE?: string | undefined;
    readonly VDT_CURSOR_SESSION_CANARY_ENABLED?: string | undefined;
  } = process.env
): boolean {
  return env.NODE_ENV !== "production"
    && env.NEXT_PHASE !== "phase-production-build"
    && env.VDT_CURSOR_SESSION_CANARY_ENABLED === "true";
}

export function createAgentToolRegistryFromEnv(
  env: ResearchProviderEnv = process.env,
  options: ResearchProviderResolverOptions = {}
): ToolRegistry {
  const researchProvider = resolveResearchProviderFromEnv(env, options);
  return createDefaultToolRegistry({ researchProvider, datasetProvider:retainedDatasetProvider });
}

export function createAgentRunStore(env?: StorageWriteEnvironment): AgentRunStore {
  if (isNextProductionBuild() || !resolveTrustedStorageWriteMode(env)) {
    return new AgentRunStore();
  }

  const root = process.cwd();
  const persistence = createLazySqliteAgentRunPersistence(root, {
    databaseFactory: () => {
      // Reuse the run's connection for read-only checks. Opening another
      // database can trigger recovery of outstanding revision commits.
      const database = openAgentRunPersistenceDatabase(root);
      interruptedRevisionReaders.set(store, readInterruptedRevision.bind(undefined, database));
      return database;
    },
    ...(env ? { actorFactory: (projectId) => createStorageWriteActor(projectId, { env }) } : {})
  });
  const store = new AgentRunStore({ persistence });
  sqliteBackedAgentRunStores.add(store);
  boundWorkbookReaders.set(store, persistence.hasBoundWorkbookExport);
  namedWorkbookScopeReaders.set(store, persistence.readNamedWorkbookScope);
  scenarioRevisionReaders.set(store, persistence.readScenarioRevision);
  return store;
}

export function checkInterruptedRevision(store: AgentRunStore, ...args: Parameters<InterruptedRevisionReader>) {
  return interruptedRevisionReaders.get(store)?.(...args);
}

type BoundWorkbookReader = ReturnType<typeof createLazySqliteAgentRunPersistence>["hasBoundWorkbookExport"];

export function hasBoundWorkbookExport(store: AgentRunStore, ...args: Parameters<BoundWorkbookReader>) {
  return boundWorkbookReaders.get(store)?.(...args) ?? false;
}

type NamedWorkbookScopeReader = ReturnType<typeof createLazySqliteAgentRunPersistence>["readNamedWorkbookScope"];

export function readNamedWorkbookScope(store: AgentRunStore, ...args: Parameters<NamedWorkbookScopeReader>) {
  return namedWorkbookScopeReaders.get(store)?.(...args);
}

type ScenarioRevisionReader = ReturnType<typeof createLazySqliteAgentRunPersistence>["readScenarioRevision"];

export function readScenarioRevision(store: AgentRunStore, ...args: Parameters<ScenarioRevisionReader>): string | undefined {
  return scenarioRevisionReaders.get(store)?.(...args);
}

/** Uses normalized Sequence 4 SQLite as the Supervisor authority whenever the
 * legacy run store itself is trusted/persistent. The V1 JSON state remains a
 * projection for existing readers; normalized failures never fall back. */
export function createAgentSupervisorPersistence(
  store: AgentRunStore = agentRuntime.store
): AgentSupervisorPersistence {
  const legacyProjection = new AgentRunStateSupervisorPersistence(store);
  if (!hasSqliteAgentRunPersistence(store)) {
    return legacyProjection;
  }
  return createLazyProjectedSqliteAgentSupervisorPersistence(
    process.cwd(),
    legacyProjection
  );
}

/** Read/recovery authority paired to the actual run-store instance. Persistent
 * stores read normalized Sequence 4 directly and never consult the lossy V1
 * projection after a primary commit. */
export function createAgentSupervisorReadPersistence(
  store: AgentRunStore = agentRuntime.store
): AgentSupervisorPersistence {
  const existing = supervisorReadAuthorities.get(store);
  if (existing) return existing;
  const persistence = hasSqliteAgentRunPersistence(store)
    ? createLazySqliteAgentSupervisorPersistence(process.cwd())
    : new AgentRunStateSupervisorPersistence(store);
  supervisorReadAuthorities.set(store, persistence);
  return persistence;
}

/** Explicit factory-pairing capability; unlike an environment re-check this
 * describes how this exact store instance was constructed and survives dev HMR. */
export function hasSqliteAgentRunPersistence(store: AgentRunStore): boolean {
  return sqliteBackedAgentRunStores.has(store);
}

function ensureDefaultModelAgentBinding(registry: AgentExecutionBindingRegistry): void {
  try {
    registry.register(createDefaultModelAgentExecutionBinding({
      env: process.env,
      toolCatalogHash: modelAgentToolCatalogHash(agentRuntime.tools)
    }));
  } catch (error) {
    if (
      typeof error === "object"
      && error !== null
      && "code" in error
      && error.code === "BINDING_ALREADY_REGISTERED"
    ) return;
    throw error;
  }
}

async function registerCliSessionCanaries(): Promise<void> {
  if (!resolveTrustedStorageWriteMode()) return;
  const outcomes = cliSessionRegistrationOutcomes();
  const pending = CLI_SESSION_REGISTRAR_KEYS.filter(cliSessionRegistrationNeeded);
  if (pending.length === 0) return;

  const bridge = await import("@vdt-studio/model-bridge/node");
  const { evaluateCursorVersion } = await import("@vdt-studio/model-bridge");
  await Promise.allSettled(pending.map(async (key) => {
    try {
      if (key === "cursor") {
        outcomes.set(key, await registerCursorSessionCanary(bridge, evaluateCursorVersion));
        return;
      }
      if (key === "codex") {
        outcomes.set(key, await registerCodexSessionCanary(bridge));
        return;
      }
      outcomes.set(key, await registerClaudeSessionCanary(bridge));
    } catch {
      outcomes.set(key, "failed");
    } finally {
      runtimeGlobal.__vdtCliSessionRegistrationTimes ??= new Map();
      runtimeGlobal.__vdtCliSessionRegistrationTimes.set(key, Date.now());
    }
  }));
}

type ModelBridgeNode = typeof import("@vdt-studio/model-bridge/node");

async function registerCursorSessionCanary(
  bridge: ModelBridgeNode,
  evaluateCursorVersion: (version: string | null) => { supported: boolean }
): Promise<CliSessionRegistrationResult> {
  const {
    CursorResumeCheckpointEngine,
    CursorResumeCheckpointTransport,
    detectSubscriptionCli
  } = bridge;
  const detection = await detectSubscriptionCli("cursor-agent");
  const versionEvaluation = evaluateCursorVersion(detection.version);
  if (!detection.installed || !detection.executable || !detection.version || !versionEvaluation.supported) return "absent";

  const toolCatalogHash = modelAgentToolCatalogHash(agentRuntime.tools);
  const transport = new CursorResumeCheckpointTransport({
    executable: detection.executable,
    validatedCliVersion: detection.version,
    timeoutMs: readPositiveIntegerEnv("VDT_CURSOR_SESSION_SEGMENT_TIMEOUT_MS", 180_000)
  });
  const engine = new CursorResumeCheckpointEngine({
    transport,
    cliVersion: detection.version,
    toolCatalogHash,
    allowedToolNames: TARGET_MODEL_AGENT_TOOLS,
    enableUnverifiedCanary: true,
    sessionEnvironmentFactory: async ({ binding, recovery }) => createCliSessionEnvironment({
      bindingId: binding.bindingId,
      slug: "cursor",
      recovery,
      credentialEnvironment: cursorCredentialEnvironment(),
      preauthorizeEmptyWorkspace: true
    }),
    resolveBinding: resolveDurableSessionBinding
  });
  registerCliSessionBinding({
    bindingId: CURSOR_SESSION_EXECUTION_BINDING_ID,
    engine,
    modelId: process.env.VDT_CURSOR_SESSION_MODEL?.trim() || "auto"
  });
  try {
    const adapter = getSubscriptionCliAdapter("cursor_subscription");
    const bundled = bridge.isWindowsCursorPayload(detection.executable);
    const signal = AbortSignal.timeout(bundled ? bridge.WINDOWS_CURSOR_STATUS_TIMEOUT_MS : 10_000);
    const auth = bundled
      ? await bridge.probeCursorAuth(detection.executable, { signal })
      : await adapter?.probeAuth?.(detection.executable, signal);
    if (auth?.status === "ready") {
      const modelSignal = bundled ? AbortSignal.timeout(bridge.WINDOWS_CURSOR_MODELS_TIMEOUT_MS) : signal;
      for (const modelId of new Set((await adapter?.listModels?.(detection.executable, { signal: modelSignal }) ?? []).slice(0, 100))) {
        if (!isSafeCliModelId(modelId)) continue;
        registerCliSessionBinding({ bindingId: cliSessionModelBindingId(CURSOR_SESSION_EXECUTION_BINDING_ID, modelId), engine, modelId });
      }
    }
  } catch { /* Keep the admitted host default if discovery is unavailable. */ }
  return "registered";
}

async function registerCodexSessionCanary(bridge: ModelBridgeNode): Promise<CliSessionRegistrationResult> {
  const {
    CodexResumeCheckpointEngine,
    CodexResumeCheckpointTransport,
    detectSubscriptionCli
  } = bridge;
  const detection = await detectSubscriptionCli("codex");
  if (!detection.installed || !detection.executable || !detection.version) return "absent";

  const executable = detection.executable;
  const cliVersion = detection.version;
  const toolCatalogHash = modelAgentToolCatalogHash(agentRuntime.tools);
  function createEngine(reasoningEffort?: ReasoningEffort) {
    const transport = new CodexResumeCheckpointTransport({
      executable, validatedCliVersion: cliVersion, reasoningEffort,
      timeoutMs: readPositiveIntegerEnv("VDT_CODEX_SESSION_SEGMENT_TIMEOUT_MS", 180_000)
    });
    const profile: CliWorkerProfile = {
      slug: "codex", transport, credentials: codexCredentialEnvironment, forbiddenRoots: resolveCliSessionForbiddenRoots
    };
    const engine = new CodexResumeCheckpointEngine({
      transport, cliVersion, toolCatalogHash,
      allowedToolNames: TARGET_MODEL_AGENT_TOOLS,
      enableUnverifiedCanary: true,
      sessionEnvironmentFactory: (input) => cliWorkerEnvironment(profile, input),
      resolveBinding: resolveDurableSessionBinding
    });
    warmProfiles.set(engine, profile);
    return engine;
  }
  const engine = createEngine();
  const reasoningEngines = new Map<ReasoningEffort, AgentExecutionEngine>();
  registerCliSessionBinding({
    bindingId: CODEX_SESSION_EXECUTION_BINDING_ID,
    engine,
    modelId: process.env.VDT_CODEX_SESSION_MODEL?.trim() || "auto"
  });
  // A browser selects an existing immutable binding; only the host CLI can
  // supply additional models. Discovery failure retains the host default.
  try {
    const adapter = getSubscriptionCliAdapter("codex_subscription");
    const signal = AbortSignal.timeout(10_000);
    const auth = await adapter?.probeAuth?.(detection.executable, signal);
    if (auth?.status === "ready") {
      const models: readonly SubscriptionCliModelOption[] = adapter?.listModelOptions
        ? await adapter.listModelOptions(detection.executable, { signal })
        : (await adapter?.listModels?.(detection.executable, { signal }) ?? []).map((id) => ({ id }));
      const seen = new Set<string>();
      for (const model of models.slice(0, 100)) {
        const modelId = model.id;
        if (seen.has(modelId)) continue;
        seen.add(modelId);
        if (!isSafeCliModelId(modelId)) continue;
        registerCliSessionBinding({
          bindingId: cliSessionModelBindingId(CODEX_SESSION_EXECUTION_BINDING_ID, modelId),
          engine,
          modelId
        });
        for (const effort of new Set(model.reasoningEfforts ?? [])) {
          if (!isCheckpointReasoningEffort(effort)) continue;
          let reasoningEngine = reasoningEngines.get(effort);
          if (!reasoningEngine) { reasoningEngine = createEngine(effort); reasoningEngines.set(effort, reasoningEngine); }
          registerCliSessionBinding({
            bindingId: cliSessionModelBindingId(CODEX_SESSION_EXECUTION_BINDING_ID, modelId, effort),
            engine: reasoningEngine, modelId, reasoningEffort: effort
          });
        }
      }
    }
  } catch {
    // No unrecognized model is admitted and no provider fallback is enabled.
  }
  return "registered";
}

async function registerClaudeSessionCanary(bridge: ModelBridgeNode): Promise<CliSessionRegistrationResult> {
  const {
    ClaudeResumeCheckpointEngine,
    ClaudeResumeCheckpointTransport,
    detectSubscriptionCli
  } = bridge;
  const detection = await detectSubscriptionCli("claude");
  if (!detection.installed || !detection.executable || !detection.version) return "absent";

  const { executable, version: cliVersion } = detection;
  function createEngine(reasoningEffort?: ClaudeReasoningEffort) {
    const transport = new ClaudeResumeCheckpointTransport({
      executable,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      validatedCliVersion: cliVersion,
      timeoutMs: readPositiveIntegerEnv("VDT_CLAUDE_SESSION_SEGMENT_TIMEOUT_MS", 180_000)
    });
    const profile: CliWorkerProfile = {
      slug: "claude", transport, credentials: claudeCredentialEnvironment, forbiddenRoots: resolveCliSessionForbiddenRoots
    };
    const engine = new ClaudeResumeCheckpointEngine({
      transport, cliVersion,
      toolCatalogHash: modelAgentToolCatalogHash(agentRuntime.tools),
      allowedToolNames: TARGET_MODEL_AGENT_TOOLS,
      enableUnverifiedCanary: true,
      sessionEnvironmentFactory: (input) => cliWorkerEnvironment(profile, input),
      resolveBinding: resolveDurableSessionBinding
    });
    warmProfiles.set(engine, profile);
    return engine;
  }
  const engine = createEngine();
  registerCliSessionBinding({
    bindingId: CLAUDE_SESSION_EXECUTION_BINDING_ID,
    engine,
    modelId: process.env.VDT_CLAUDE_SESSION_MODEL?.trim() || "auto"
  });
  try {
    const adapter = getSubscriptionCliAdapter("claude_subscription");
    const auth = await adapter?.probeAuth?.(detection.executable, AbortSignal.timeout(5_000));
    if (auth?.status === "ready") {
      const recent = recentClaudeCliCatalog();
      const options = { signal: AbortSignal.timeout(12_000) };
      const models: readonly SubscriptionCliModelOption[] = recent?.executable === executable && recent.version === cliVersion
        ? recent.models
        : adapter?.listModelOptions
          ? await adapter.listModelOptions(executable, options)
          : (await adapter?.listModels?.(executable, options) ?? []).map((id) => ({ id }));
      const effortEngines = new Map<ClaudeReasoningEffort, AgentExecutionEngine>();
      for (const { id: modelId, reasoningEfforts } of models.slice(0, 100)) {
        if (!isSafeCliModelId(modelId)) continue;
        registerCliSessionBinding({ bindingId: cliSessionModelBindingId(CLAUDE_SESSION_EXECUTION_BINDING_ID, modelId), engine, modelId });
        for (const effort of new Set(reasoningEfforts ?? [])) {
          if (!isClaudeReasoningEffort(effort)) continue;
          let effortEngine = effortEngines.get(effort);
          if (!effortEngine) {
            effortEngine = createEngine(effort);
            effortEngines.set(effort, effortEngine);
          }
          registerCliSessionBinding({
            bindingId: cliSessionModelBindingId(CLAUDE_SESSION_EXECUTION_BINDING_ID, modelId, effort),
            engine: effortEngine, modelId, reasoningEffort: effort
          });
        }
      }
    }
  } catch {
    // The provider default remains available when catalog discovery fails.
  }
  return "registered";
}

function isSafeCliModelId(modelId: string): boolean {
  return Boolean(modelId.trim()) && modelId === modelId.trim() && modelId.length <= 160 && !modelId.startsWith("-") &&
    !Array.from(modelId).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

function registerCliSessionBinding(input: {
  bindingId: string;
  engine: AgentExecutionEngine;
  modelId: string;
  reasoningEffort?: ReasoningEffort | undefined;
}): void {
  if (agentExecutionBindingRegistry.has(input.bindingId)) return;
  const capability = input.engine.capability;
  if (capability.executionProfile !== "external_cli_agent") return;
  const definition = {
    bindingId: input.bindingId,
    enabled: true,
    modelId: input.modelId,
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    capability,
    currentQualification: {
      engineAdapterId: capability.engineAdapterId,
      backendId: capability.backendId,
      cliVersion: capability.cli.version,
      protocolVersion: capability.protocolVersion,
      toolCatalogHash: capability.toolCatalogHash,
      platform: capability.qualification.platform
    }
  } as const;
  agentExecutionBindingRegistry.register(definition);
  externalAgentEngines.set(definition.bindingId, input.engine);
}

async function cliWorkerEnvironment(
  profile: CliWorkerProfile,
  input: import("@vdt-studio/model-bridge/node").ResumeCheckpointEnvironmentFactoryInput
) {
  const environment = await warmPool.acquire(profile, input);
  if (environment) {
    if (!input.recovery && process.env.VDT_CLI_QUICK_EDITS !== "false") {
      const { runId } = input.binding;
      try {
        const plan = createCliQuickEdit(() => agentRuntime.store.getState(runId));
        if (plan) {
          const release = environment.close;
          activeCliPlans.add(runId);
          environment.proposalPlan = plan;
          environment.close = () => {
            activeCliPlans.delete(runId);
            delete environment.proposalPlan;
            return release?.();
          };
        }
      } catch (error) {
        await environment.close?.();
        throw error;
      }
    }
    return environment;
  }
  return createCliSessionEnvironment({
    bindingId: input.binding.bindingId, slug: profile.slug, recovery: input.recovery,
    credentialEnvironment: profile.credentials(), preauthorizeEmptyWorkspace: false
  });
}

async function createCliSessionEnvironment(input: {
  bindingId: string;
  slug: string;
  recovery: boolean;
  credentialEnvironment: Array<{ name: string; value: string }>;
  preauthorizeEmptyWorkspace: boolean;
}) {
  const root = path.join(
    tmpdir(),
    `vdt-studio-${input.slug}-sessions`,
    createHash("sha256").update(input.bindingId).digest("hex")
  );
  const workspace = path.join(root, "workspace");
  const state = path.join(root, "state");
  if (!input.recovery) await rm(root, { recursive: true, force: true });
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await mkdir(state, { recursive: true, mode: 0o700 });
  // Accepted trusted-local canary tradeoff: subscription CLIs need the real
  // auth home to resume opaque sessions. The process still runs in an empty
  // private workspace; a minimal auth-only home is the long-term fix.
  return {
    environmentId: `${input.slug}-${createHash("sha256").update(input.bindingId).digest("hex").slice(0, 32)}`,
    privateWorkspacePath: workspace,
    privateStatePath: state,
    trustedSubscriptionAuthHomePath: homedir(),
    preauthorizeEmptyWorkspace: input.preauthorizeEmptyWorkspace,
    forbiddenRoots: resolveCliSessionForbiddenRoots(),
    credentialEnvironment: input.credentialEnvironment
  };
}

async function resolveDurableSessionBinding(checkpoint: { runId: string }) {
  const durable = await new AgentRunStateSupervisorPersistence(agentRuntime.store).load(checkpoint.runId);
  if (!durable?.binding) {
    throw Object.assign(new Error("The durable CLI session binding was not found."), {
      code: "CLI_SESSION_BINDING_NOT_FOUND"
    });
  }
  return durable.binding;
}

function credentialEnvironmentFromAllowlist(allowed: readonly string[]): Array<{ name: string; value: string }> {
  return allowed.flatMap((name) => {
    const value = process.env[name];
    return value ? [{ name, value }] : [];
  });
}

function cursorCredentialEnvironment(): Array<{ name: string; value: string }> {
  return credentialEnvironmentFromAllowlist([
    "CURSOR_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "LANG", "LC_ALL", "NODE_EXTRA_CA_CERTS",
    "NO_PROXY", "SSL_CERT_DIR", "SSL_CERT_FILE", "PATH", "USER", "LOGNAME"
  ]);
}

function codexCredentialEnvironment(): Array<{ name: string; value: string }> {
  return credentialEnvironmentFromAllowlist([
    "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "HTTP_PROXY", "HTTPS_PROXY", "LANG", "LC_ALL",
    "NODE_EXTRA_CA_CERTS", "NO_PROXY", "SSL_CERT_DIR", "SSL_CERT_FILE", "PATH", "USER", "LOGNAME"
  ]);
}

function claudeCredentialEnvironment(): Array<{ name: string; value: string }> {
  return credentialEnvironmentFromAllowlist([
    "ANTHROPIC_API_KEY", "CLAUDE_API_KEY", "HTTP_PROXY", "HTTPS_PROXY", "LANG", "LC_ALL",
    "NODE_EXTRA_CA_CERTS", "NO_PROXY", "SSL_CERT_DIR", "SSL_CERT_FILE", "PATH", "USER", "LOGNAME"
  ]);
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function isNextProductionBuild(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

function resolveProviderRequest(request: VdtAgentStartRequest): VdtAgentStartRequest {
  if (!request.executionBindingId) return request;
  const binding = agentExecutionBindingRegistry.resolve(request.executionBindingId);
  if (!isLegacyModelExecutionBinding(binding)) {
    throw new AgentExecutionBindingError(
      "EXTERNAL_ENGINE_NOT_WIRED",
      "The requested external execution engine is not wired into this route."
    );
  }
  const timeoutMs = request.providerConfig?.timeoutMs;
  return {
    ...request,
    providerId: binding.legacyCompatibilityAdapter.providerId,
    providerConfig: {
      ...(binding.legacyCompatibilityAdapter.providerConfig ?? {}),
      ...(typeof timeoutMs === "number" ? { timeoutMs } : {})
    }
  };
}

function compatibilityExecutionSummary(
  binding: LegacyModelAgentExecutionBindingDefinition
): AgentExecutionSummaryV2 {
  const summary = executionBindingSummary(binding);
  const timestamp = new Date().toISOString();
  return {
    schemaVersion: 2,
    executionProfile: summary.executionProfile,
    engineId: summary.engineId,
    engineAdapterId: summary.engineAdapterId,
    backendId: summary.backendId,
    modelId: summary.modelId,
    protocolVersion: binding.capability.protocolVersion,
    cliVersion: null,
    toolIsolation: binding.capability.toolIsolation,
    qualificationStatus: binding.capability.qualification.status,
    capabilityEvidenceHash: binding.capability.qualification.evidenceHash,
    capabilityProfileHash: hashJson(binding.capability),
    toolCatalogHash: binding.capability.toolCatalogHash,
    sessionStatus: "bound",
    recoveryStatus: "ready",
    sessionEpoch: 1,
    externalSessionBound: false,
    lastCheckpointId: null,
    pendingOperation: null,
    finishState: null,
    boundAt: timestamp,
    updatedAt: timestamp
  };
}

function hashJson(value: unknown): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(sortJson(value))).digest("hex")}`;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, sortJson(entry)])
  );
}

export function jsonError(message: string, status = 400, code = "AGENT_REQUEST_ERROR") {
  return Response.json({ ok: false, error: { code, message } }, { status });
}
