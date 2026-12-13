import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  assertDensePlainJson,
  assertSafeId,
  canonicalizeJson,
  getWindowsStorageForProfile,
  openStoredStartReader,
  openVdtDatabase,
  SqliteVdtDatabase,
  validateStrictVdtProjectCommit,
  vdtPreviewDir,
  writeWindowsStorageProfileFile,
  VdtStorageError,
  type ActorContextV1,
  type AgentConversationProjection,
  type AgentRunProgress,
  type ConversationScope,
  type CreateVdtWithInitialSnapshotCommandV1,
  type JsonValue,
  type MessageRecord,
  type ProjectRuntimeStateV1,
  type RevisionCommitCommandV2,
  type RevisionCommitIntentV1,
  type RevisionCommitResultV2,
  type RevisionContentIdentityV1,
  type VdtDatabase,
  type VdtRecord,
  type VdtRevisionHeadV2,
  type VdtRevisionRecord,
  type WindowsStorageDirectory
} from "@vdt-studio/storage";
import {
  hydrateAgentRunState,
  serializeAgentRunState,
  snapshotFromState,
  type AgentRunPersistence,
  type AgentChatMessage,
  type AgentWorkspaceRevision,
  type MutationProposal,
  type PersistedAgentRunState,
  type VdtAgentEvent,
  type VdtAgentRunState,
  type VdtAgentWorkspaceContext
} from "@vdt-studio/vdt-agent-runtime";
import type { VdtProject } from "@vdt-studio/vdt-core";
import { createStorageWriteActor } from "@/app/api/vdt/storage-write-adapter";
import { defaultAgentRunDataDir, resolveConfiguredDataDir } from "./agent-data-dir";
import { instructionDecision } from "./conversation-context-decisions";
import { supervisorFenceOwnership } from "./supervisor-controller-owner";
import { readOnlyScenarioRevision } from "./read-only-scenario-revision";
import { expectedWorkbookHead, readExactNamedWorkbookScope, type ExactNamedWorkbookScope } from "./outcome-admission";

import { describeExcelWorkbook, ExcelWorkbookError, hasPersistedExcelDescriptor } from "./excel-workbook";
import { isDeepStrictEqual } from "node:util";

const DEFAULT_AGENT_PROJECT_ID = "project_agent_workspace";
const DEFAULT_AGENT_PROJECT_NAME = "VDT Studio workspace";
const STORAGE_REPLAY_STATE_KEY = "__vdtStorageReplayStateV1";

function agentRunDatabaseOptions(projectRoot: string) {
  return { dataDir: process.env.VDT_DATA_DIR ?? defaultAgentRunDataDir(projectRoot) };
}

export function openAgentRunPersistenceDatabase(projectRoot: string): VdtDatabase {
  return openVdtDatabase(projectRoot, agentRunDatabaseOptions(projectRoot));
}

export function openAgentRunHistory(projectRoot: string) {
  return openStoredStartReader(projectRoot, agentRunDatabaseOptions(projectRoot));
}

export function loadScopedConversationMessages(
  database: VdtDatabase,
  scope: ConversationScope,
  limit?: number
): MessageRecord[] {
  return database.listScopedConversationMessages(scope, limit);
}

export { resolveConfiguredDataDir } from "./agent-data-dir";

interface SqliteAgentRunPersistenceOptions {
  actorFactory?: ((projectId: string) => ActorContextV1) | undefined;
}

interface LazySqliteAgentRunPersistenceOptions
  extends SqliteAgentRunPersistenceOptions {
  databaseFactory?: (() => VdtDatabase) | undefined;
}

interface AgentInitialCombinedReplayV1 {
  kind: "combined_create";
  projectId: string;
  vdtId: string;
  command: CreateVdtWithInitialSnapshotCommandV1;
  project: VdtProject;
}

interface AgentInitialRevisionReplayV1 {
  kind: "initial_revision";
  projectId: string;
  vdtId: string;
  command: RevisionCommitCommandV2;
  project: VdtProject;
}

interface AgentLegacyInitialBasisV1 {
  kind: "legacy_verified";
  projectId: string;
  vdtId: string;
  revisionId: string;
  contentIdentity: {
    scheme: "legacy_graph_sha256";
    hash: `sha256:${string}`;
  };
}

interface AgentExistingHeadReplayV1 {
  kind: "existing_head_verified";
  projectId: string;
  vdtId: string;
  revisionId: string;
  contentIdentity: RevisionContentIdentityV1;
  runtime?: AgentWorkspaceRevision["runtime"] | undefined;
}

type AgentInitialReplayV1 =
  | AgentInitialCombinedReplayV1
  | AgentInitialRevisionReplayV1
  | AgentLegacyInitialBasisV1
  | AgentExistingHeadReplayV1;

interface AgentProposalCommitReplayV1 {
  proposalStorageId: string;
  projectId: string;
  vdtId: string;
  command: RevisionCommitCommandV2;
  project: VdtProject;
  proposal: MutationProposal;
}

interface AgentStorageReplayStateV1 {
  schemaVersion: "agent_storage_replay_state.v1";
  initial: AgentInitialReplayV1;
  proposals: AgentProposalCommitReplayV1[];
}

interface ExecutedProposalReplayV1 {
  replay: AgentProposalCommitReplayV1;
  committed: RevisionCommitResultV2;
}

interface ExecutedStorageReplayStateV1 {
  initialRevisionId: string;
  tipRevisionId: string;
  tipContentIdentity: RevisionContentIdentityV1;
  proposals: ExecutedProposalReplayV1[];
}

type VerifiedTip = Pick<ExecutedStorageReplayStateV1, "tipRevisionId" | "tipContentIdentity">;
// Remember only hashes of values that passed strict import on this controller.
// No mutable graph, request, authority or authorization decision is retained.
type ValidatedContent = {
  base?: { vdtId: string; revisionId: string; graphHash: string; identity: RevisionContentIdentityV1 };
  workspace?: { digest: string; identity: RevisionContentIdentityV1 };
};
type LiveReplayEntry = {
  content: ValidatedContent;
  tip?: VerifiedTip & { fingerprint: string; commitGeneration: number };
};
type LiveReplayTips = WeakMap<AbortController, LiveReplayEntry>;

interface PersistMutationProposalResultV1 {
  replayState: AgentStorageReplayStateV1;
  tipRevisionId: string;
  tipContentIdentity: RevisionContentIdentityV1;
}

type SqliteAgentRunPersistence = AgentRunPersistence & {
  hasBoundWorkbookExport(run: VdtAgentRunState, resultArtifact: unknown): boolean;
  readNamedWorkbookScope(runId: string, scope: Parameters<typeof readExactNamedWorkbookScope>[1], quote: string): ExactNamedWorkbookScope | undefined;
  readScenarioRevision(run: Parameters<typeof readOnlyScenarioRevision>[1], project: VdtProject): string | undefined;
};

export function createLazySqliteAgentRunPersistence(
  projectRoot: string,
  options: LazySqliteAgentRunPersistenceOptions = {}
): SqliteAgentRunPersistence {
  let delegate: SqliteAgentRunPersistence | undefined;
  const persistence = (): SqliteAgentRunPersistence => {
    if (delegate) return delegate;
    const database =
      options.databaseFactory?.() ??
      openAgentRunPersistenceDatabase(projectRoot);
    delegate = createSqliteAgentRunPersistence(database, {
      actorFactory: options.actorFactory
    });
    return delegate;
  };
  return {
    hasBoundWorkbookExport(run, resultArtifact) {
      return delegate?.hasBoundWorkbookExport(run, resultArtifact) ?? false;
    },
    readNamedWorkbookScope(runId, scope, quote) {
      // Preview never opens or recovers storage. Only the initialized run
      // persistence connection can authenticate this read.
      return delegate?.readNamedWorkbookScope(runId, scope, quote);
    },
    readScenarioRevision(run, project) {
      return delegate?.readScenarioRevision(run, project);
    },
    createRun(state) {
      persistence().createRun(state);
    },
    updateRun(state) {
      return persistence().updateRun(state);
    },
    appendEvent(event, state) {
      return persistence().appendEvent(event, state);
    },
    getState(runId) {
      return persistence().getState(runId);
    },
    getSnapshot(runId) {
      return persistence().getSnapshot(runId);
    }
  };
}

export function createSqliteAgentRunPersistence(
  database: VdtDatabase,
  options: SqliteAgentRunPersistenceOptions = {}
): SqliteAgentRunPersistence {
  const actorFactory = options.actorFactory ?? createStorageWriteActor;
  // A restored run has a new controller. Never use an in-memory result for recovery.
  const liveTips: LiveReplayTips = new WeakMap();

  function persistProjection(state: VdtAgentRunState, event?: VdtAgentEvent): AgentWorkspaceRevision | undefined {
    assertLegacySupervisorWrite(database, state);
    const context = storageProjectContextFromState(state);
    const actor = actorFactory(context.projectId);
    const run = existingWorkspaceRun(database, state, context);
    if (event) appendEventIfNew(database, event);
    const artifacts = persistRunArtifacts(database, state, context, actor, liveTips, run);
    try {
      updatePersistedAgentRun(database, state, run.conversationId ?? storageConversationId(state),
        artifacts.replayState, artifacts.workspaceRevision);
    } catch (error) {
      liveTips.delete(state.abortController);
      throw error;
    }
    return artifacts.workspaceRevision;
  }

  return {
    hasBoundWorkbookExport(run, resultArtifact) {
      const { workspace, artifactIntent } = run.request;
      if (!workspace?.vdtId || !artifactIntent?.revisionId || !artifactIntent.scenarioId) return false;
      const expectedHead = expectedWorkbookHead(database, workspace);
      if (!expectedHead) return false;
      try {
        const exact = describeExcelWorkbook(database, {
          runId: run.runId, projectId: workspace.projectId, vdtId: workspace.vdtId,
          revisionId: artifactIntent.revisionId, scenarioId: artifactIntent.scenarioId
        });
        return isDeepStrictEqual(exact, resultArtifact)
          && hasPersistedExcelDescriptor({ artifacts: run.artifacts }, run.runId, exact)
          && hasPersistedExcelDescriptor(database.getAgentRun(run.runId)?.publicSnapshot, run.runId, exact)
          && expectedWorkbookHead(database, workspace) === expectedHead;
      } catch (error) {
        if (error instanceof ExcelWorkbookError) return false;
        throw error;
      }
    },
    readNamedWorkbookScope(runId, scope, quote) {
      const persisted = database.getAgentRun(runId);
      if (!scope.vdtId || persisted?.projectId !== scope.projectId || persisted.vdtId !== scope.vdtId) return;
      return readExactNamedWorkbookScope(database, scope, quote);
    },
    readScenarioRevision(run, project) {
      return readOnlyScenarioRevision(database, run, project);
    },
    createRun(state) {
      const projectContext = storageProjectContextFromState(state);
      const actor = actorFactory(projectContext.projectId);
      const { vdtId, expectedRevision } = state.request.workspace ?? {};
      if (vdtId && expectedRevision) {
        validateBoundStorageVdt(database, vdtId, projectContext.projectId);
        assertWorkspaceRevisionBase(
          state, projectContext.projectId, database.getVdtRevisionHead(vdtId), requireProjectRuntimeState(database, projectContext.projectId)
        );
      }
      const conversationId = state.request.conversationId ?? storageConversationId(state);
      if (!state.request.conversationId) ensureStorageProject(database, state, projectContext);
      const payload = persistedRunPayload(state);
      database.createAgentRun({
        id: state.runId,
        projectId: projectContext.projectId,
        vdtId: state.request.conversationId ? projectContext.vdtId : vdtIdFromState(state),
        conversationId,
        status: state.status,
        phase: state.phase,
        request: payload.request,
        publicSnapshot: payload.publicSnapshot,
        internalState: payload.internalState,
        completedAt: state.completedAt
      }, conversationProjection(state));
      const artifacts = persistRunArtifacts(
        database,
        state,
        projectContext,
        actor,
        liveTips
      );
      if (artifacts.replayState) {
        updatePersistedAgentRun(
          database,
          state,
          conversationId,
          artifacts.replayState
        );
      }
    },
    updateRun(state) {
      return persistProjection(state);
    },
    appendEvent(event, state) {
      return persistProjection(state, event);
    },
    getState(runId) {
      const record = database.getAgentRun(runId);
      const persisted = record?.internalState as PersistedAgentRunState | undefined;
      if (!persisted) return null;
      return reconcilePersistedReplayState(
        database,
        hydrateAgentRunState(persisted),
        replayStateFromInternalState(record?.internalState),
        actorFactory
      );
    },
    getSnapshot(runId) {
      const state = this.getState(runId);
      return state ? snapshotFromState(state) : null;
    }
  };
}

function persistedRunPayload(
  state: VdtAgentRunState,
  replayState?: AgentStorageReplayStateV1 | undefined
): {
  request: Record<string, unknown>;
  publicSnapshot: Record<string, unknown>;
  internalState: Record<string, unknown>;
} {
  const internalState = serializeAgentRunState(state);
  return {
    request: internalState.snapshot.request as unknown as Record<string, unknown>,
    publicSnapshot: internalState.snapshot as unknown as Record<string, unknown>,
    internalState: {
      ...internalState,
      ...(replayState ? { [STORAGE_REPLAY_STATE_KEY]: replayState } : {})
    } as unknown as Record<string, unknown>
  };
}

function assertLegacySupervisorWrite(database: VdtDatabase, state: VdtAgentRunState): void {
  const fence = database.getAgentRunSupervisorFence(state.runId);
  if (!fence) return;
  if (fence.orphanTerminated) {
    throw new VdtStorageError("STALE_SUPERVISOR_CALLBACK", "The interrupted run has already been durably ended.");
  }
  if (supervisorFenceOwnership(fence.ownerToken) === "foreign") {
    throw new VdtStorageError("STALE_SUPERVISOR_CALLBACK", "Only the original controller process may mutate this run projection.");
  }
  const expectedEpoch = state.supervisorPersistenceV2?.checkpoint?.sessionEpoch
    ?? state.supervisorPersistenceV2?.binding.sessionEpoch;
  if (expectedEpoch !== undefined && expectedEpoch !== fence.sessionEpoch) {
    throw new VdtStorageError("SESSION_EPOCH_MISMATCH", "The run projection no longer owns the current Supervisor epoch.");
  }
}

function replayFingerprint(state: VdtAgentRunState, actor: ActorContextV1, replay: AgentStorageReplayStateV1): string {
  const authority = { ...actor, issuedAt: undefined };
  return createHash("sha256")
    .update(JSON.stringify([state.runId, state.status, state.request.workspace?.expectedRevision, authority, replay]))
    .digest("hex");
}

export function reviewedProjectHash(project: VdtProject): string {
  return createHash("sha256").update(canonicalizeJson(JSON.parse(JSON.stringify(project)) as JsonValue)).digest("hex");
}

// The run retains the individual proposals for inspection. Only the reviewed
// snapshot may advance the editor head, with one stable idempotency key.
function reviewedSnapshot(state: VdtAgentRunState, project: VdtProject): MutationProposal[] {
  const steps = (state.mutationProposals ?? []).filter(p => p.status === "applied");
  const first = steps[0];
  const last = steps.at(-1);
  if (!first || !last) throw new VdtStorageError("REVISION_CONFLICT", "Missing draft changes for review.");
  const id = state.runId + "_reviewed";
  return [{
    ...last, id, title: "Reviewed factor tree", summary: "Saved the reviewed tree as one revision.",
    baseRevision: first.baseRevision, baseRevisionId: first.baseRevisionId,
    previewProject: project, validation: state.validationState ?? last.validation,
    calculation: state.calculationState ?? last.calculation,
    selectedChangeIds: steps.flatMap(p => p.selectedChangeIds),
    changeSet: {
      id, backendId: last.changeSet.backendId, taskType: last.changeSet.taskType, createdAt: first.changeSet.createdAt,
      additions: steps.flatMap(p => p.changeSet.additions.filter(item => p.selectedChangeIds.includes(item.id))), updates: steps.flatMap(p => p.changeSet.updates.filter(item => p.selectedChangeIds.includes(item.id))),
      deletions: steps.flatMap(p => p.changeSet.deletions.filter(item => p.selectedChangeIds.includes(item.id))), edgeChanges: steps.flatMap(p => p.changeSet.edgeChanges.filter(item => p.selectedChangeIds.includes(item.id))),
      assumptions: steps.flatMap(p => p.changeSet.assumptions), questions: steps.flatMap(p => p.changeSet.questions),
      warnings: steps.flatMap(p => p.changeSet.warnings)
    }
  }];
}

function persistRunArtifacts(
  database: VdtDatabase,
  state: VdtAgentRunState,
  projectContext: StorageProjectContext,
  actor: ActorContextV1,
  liveTips: LiveReplayTips,
  run: AgentRunProgress | null = database.getAgentRun(state.runId)
): { replayState?: AgentStorageReplayStateV1 | undefined; workspaceRevision?: AgentWorkspaceRevision | undefined } {
  const previous = liveTips.get(state.abortController);
  const cached = previous?.tip;
  liveTips.delete(state.abortController);
  const project = state.draftProject ?? state.project;
  const existingReplayState = replayStateFromInternalState(run?.internalState);
  if (!project || state.request.outcome === "answer" || state.treeReview?.status === "staged") {
    return { replayState: existingReplayState };
  }
  if (state.treeReview?.status === "accepted" && reviewedProjectHash(project) !== state.treeReview.projectHash) {
    throw new VdtStorageError("REVISION_CONFLICT", "The tree changed after review. Check the current draft.");
  }

  const initial = ensureInitialAgentVdt(
    database,
    projectContext.projectId,
    state,
    project,
    actor,
    existingReplayState
  );
  let replayState: AgentStorageReplayStateV1 = {
    schemaVersion: "agent_storage_replay_state.v1",
    initial: initial.replay,
    proposals: existingReplayState?.proposals ?? []
  };

  const expected = state.request.workspace?.expectedRevision;
  const usesEditorBase = expected !== undefined;
  const conflictProjection = usesEditorBase && existingReplayState && (
    state.status === "recovery_required" || state.status === "failed" || state.status === "cancelled"
    || (state.status === "succeeded" && run?.status === "succeeded")
  );
  // Progress events cannot commit a new revision. Only reuse a tip established
  // by this process for the same durable chain. New effects, terminal transitions
  // and recovery always go through the storage idempotency protocol.
  const liveEditor = usesEditorBase && (state.status === "running" || state.status === "succeeded")
    && replayState.initial.kind === "existing_head_verified";
  const content = liveEditor && run?.status === state.status ? previous?.content ?? {} : undefined;
  const proposals = state.treeReview?.status === "accepted"
    ? initial.replay.kind === "existing_head_verified" ? reviewedSnapshot(state, project) : []
    : state.mutationProposals ?? [];
  let executed: VerifiedTip | undefined;
  let fingerprint: string | undefined;
  if (cached && liveEditor && run?.status === state.status && replayState.proposals.length === proposals.length
    && proposals.every((proposal, i) => proposal.status === "applied"
      && replayState.proposals[i]?.proposalStorageId === storageProposalId(proposal)
      && database.getMutationProposal(storageProposalId(proposal))?.status === "applied")) {
    fingerprint = replayFingerprint(state, actor, replayState);
    const head = activeReplayTip(database, replayState, cached.tipRevisionId, cached.tipContentIdentity);
    const runtime = requireProjectRuntimeState(database, projectContext.projectId);
    if (cached.fingerprint === fingerprint && head?.commitGeneration === cached.commitGeneration && !head.pendingRevisionId
      && runtime.writeState === "enabled" && runtime.runtimeGeneration === expected.expectedRuntimeGeneration
      && runtime.generationVersion === expected.expectedGenerationVersion) {
      executeInitialReplay(database, actor, replayState.initial, false, content);
      executed = cached;
    }
  }
  try {
    executed ??= existingReplayState
      ? executeStorageReplayState(
          database,
          existingReplayState,
          () => actor,
          !usesEditorBase && (existingReplayState.initial.kind === "existing_head_verified" ||
            existingReplayState.proposals.length > 0),
          content
        )
      : initial.executed;
  } catch (error) {
    if (conflictProjection && error instanceof VdtStorageError
      && (error.code === "REVISION_CONFLICT" || error.code === "PROJECT_WRITE_STATE_CHANGED")) return { replayState };
    throw error;
  }
  if (!executed) {
    throw new VdtStorageError(
      "AMBIGUOUS_REVISION_RECOVERY",
      `Run ${state.runId} has no verified storage replay tip.`
    );
  }
  let tipRevisionId = executed.tipRevisionId;
  let tipContentIdentity = executed.tipContentIdentity;
  if (usesEditorBase && !activeReplayTip(database, replayState, tipRevisionId, tipContentIdentity)) {
    // A terminal or recovery status remains readable after another editor
    // wins the head. It carries no authority to replace that editor's graph.
    if (conflictProjection) return { replayState };
    throw new VdtStorageError("REVISION_CONFLICT", "This VDT changed during the agent run. Reload the saved version before starting another run.");
  }

  for (const proposal of proposals) {
    const persisted = persistMutationProposal(
      database,
      projectContext.projectId,
      state,
      initial.vdtId,
      proposal,
      actor,
      replayState,
      tipRevisionId,
      tipContentIdentity
    );
    replayState = persisted.replayState;
    tipRevisionId = persisted.tipRevisionId;
    tipContentIdentity = persisted.tipContentIdentity;
  }
  const workspaceRevision = verifiedWorkspaceRevision(database, state, replayState, tipRevisionId, tipContentIdentity, content);
  if (liveEditor && workspaceRevision) {
    const next: LiveReplayEntry = { content: content ?? {} };
    if (replayState.proposals.length > 0) {
      next.tip = {
        fingerprint: fingerprint ?? replayFingerprint(state, actor, replayState),
        commitGeneration: workspaceRevision.head.commitGeneration,
        tipRevisionId,
        tipContentIdentity: { ...tipContentIdentity }
      };
    }
    liveTips.set(state.abortController, next);
  }
  return { replayState, workspaceRevision };
}

function activeReplayTip(
  database: VdtDatabase,
  replayState: AgentStorageReplayStateV1,
  tipRevisionId: string,
  tipContentIdentity: RevisionContentIdentityV1
): VdtRevisionHeadV2 | undefined {
  const { projectId, vdtId } = replayState.initial;
  const head = database.getVdtRevisionHead(vdtId);
  return head && head.projectId === projectId && head.activeRevisionId === tipRevisionId
    && contentIdentityEqual(head.activeContentIdentity, tipContentIdentity) ? head : undefined;
}

function verifiedWorkspaceRevision(
  database: VdtDatabase,
  state: VdtAgentRunState,
  replayState: AgentStorageReplayStateV1,
  tipRevisionId: string,
  tipContentIdentity: RevisionContentIdentityV1,
  content?: ValidatedContent
): AgentWorkspaceRevision | undefined {
  const expected = state.request.workspace?.expectedRevision;
  const snapshot = state.project ?? state.draftProject;
  if (!expected || !snapshot || tipContentIdentity.scheme !== "vdt_revision_payload_hash.v1") return undefined;
  const { projectId, vdtId } = replayState.initial;
  const head = activeReplayTip(database, replayState, tipRevisionId, tipContentIdentity);
  if (!head || head.pendingRevisionId) return undefined;
  const runtime = requireProjectRuntimeState(database, projectId);
  if (runtime.runtimeGeneration !== expected.expectedRuntimeGeneration
    || runtime.generationVersion !== expected.expectedGenerationVersion || runtime.writeState !== "enabled") return undefined;
  // Layout is an editor draft operation. It can use the committed base when
  // the only differences from that commit are the positions and timestamps
  // written by VdtBuilderSession.layout.
  try {
    // The editor may mutate objects in place. Revalidate dense JSON and hash
    // fresh canonical bytes before reusing a successful importer round-trip.
    const prior = content?.workspace;
    if (prior && contentIdentityEqual(prior.identity, tipContentIdentity)
      && prior.digest === createHash("sha256").update(canonicalizeJson(snapshot as unknown as JsonValue)).digest("hex")) {
      return { head, runtime: { runtimeGeneration: runtime.runtimeGeneration, generationVersion: runtime.generationVersion } };
    }
    const strict = validateStrictVdtProjectCommit(snapshot);
    if (contentIdentityEqual(strict.contentIdentity, tipContentIdentity)) {
      if (content) content.workspace = {
        digest: createHash("sha256").update(strict.bytes).digest("hex"), identity: { ...strict.contentIdentity }
      };
    } else {
      const revision = database.getVdtRevision(tipRevisionId);
      if (!revision || revision.vdtId !== vdtId) return undefined;
      const stored = database.readVdtRevision(revision);
      const positions = new Map(stored.graph.nodes.map((node) => [node.id, node]));
      const nodes = snapshot.graph.nodes.map((node) => {
        const before = positions.get(node.id);
        if (!before) return node;
        const { position: _position, ...rest } = node;
        return { ...rest, updatedAt: before.updatedAt, ...(before.position ? { position: before.position } : {}) };
      });
      const withoutLayout = { ...snapshot, updatedAt: stored.updatedAt, graph: { ...snapshot.graph, nodes } };
      if (!contentIdentityEqual(validateStrictVdtProjectCommit(withoutLayout).contentIdentity, tipContentIdentity)) return undefined;
    }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return undefined;
  }
  return { head, runtime: { runtimeGeneration: runtime.runtimeGeneration, generationVersion: runtime.generationVersion } };
}

function assertWorkspaceRevisionBase(
  state: VdtAgentRunState,
  projectId: string,
  head: VdtRevisionHeadV2 | null,
  runtime: ProjectRuntimeStateV1
): void {
  const expected = state.request.workspace?.expectedRevision;
  if (!expected) return;
  if (runtime.runtimeGeneration !== expected.expectedRuntimeGeneration || runtime.generationVersion !== expected.expectedGenerationVersion) {
    throw new VdtStorageError("PROJECT_WRITE_STATE_CHANGED", "This project's storage runtime changed. Reload the saved VDT before starting an agent run.");
  }
  const content = expected.expectedActiveContentIdentity;
  if (!head || head.projectId !== projectId || head.activeRevisionId !== expected.expectedActiveRevisionId
    || head.commitGeneration !== expected.expectedCommitGeneration
    || (content === null ? head.activeContentIdentity !== null : !contentIdentityEqual(head.activeContentIdentity, content))) {
    throw new VdtStorageError("REVISION_CONFLICT", "This VDT changed on the server. Reload the saved version before starting an agent run.");
  }
}

function ensureInitialAgentVdt(
  database: VdtDatabase,
  projectId: string,
  state: VdtAgentRunState,
  project: VdtProject,
  actor: ActorContextV1,
  persistedReplayState?: AgentStorageReplayStateV1 | undefined
): {
  vdtId: string;
  replay: AgentInitialReplayV1;
  executed?: ExecutedStorageReplayStateV1 | undefined;
} {
  const context = storageProjectContextFromState(state);
  const vdtId = storageVdtId(state, project, context);
  if (context.vdtId) {
    validateBoundStorageVdt(database, vdtId, projectId);
  }
  const idempotencyKey = initialAgentIdempotencyKey(state, vdtId);
  if (persistedReplayState) {
    const persistedReplay = persistedReplayState.initial;
    if (
      persistedReplay.projectId !== projectId ||
      persistedReplay.vdtId !== vdtId
    ) {
      throw new VdtStorageError(
        "IDEMPOTENCY_KEY_REUSE",
        `Persisted initial replay basis does not match run ${state.runId}.`
      );
    }
    return { vdtId, replay: persistedReplay };
  }

  const rootNode = project.graph.nodes.find((node) => node.id === project.rootNodeId);
  const runtime = requireProjectRuntimeState(database, projectId);
  const intent: RevisionCommitIntentV1 = {
    source: "agent",
    summary: "Initial VDT draft",
    validation: jsonOrNull(state.validationState),
    calculation: jsonOrNull(state.calculationState)
  };
  validateStrictVdtProjectCommit(project);
  const existing = database.getVdt(vdtId);
  if (!existing) {
    const replay: AgentInitialCombinedReplayV1 = {
      kind: "combined_create",
      projectId,
      vdtId,
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1",
        projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey,
        vdt: {
          requestedVdtId: vdtId,
          name:
            project.name ||
            `${rootNode?.name ?? state.request.input.rootKpi ?? "Value driver tree"} VDT`,
          rootKpi:
            rootNode?.name ??
            state.request.input.rootKpi ??
            "Value driver tree",
          unit: rootNode?.unit ?? state.request.input.unit ?? null,
          timePeriod: state.request.input.timePeriod ?? null,
          status: "draft",
          metadata: {
            sourceRunId: state.runId,
            sourceProjectId: project.id
          }
        },
        revisionIntent: intent
      },
      project
    };
    persistReplayCheckpoint(database, state, {
      schemaVersion: "agent_storage_replay_state.v1",
      initial: replay,
      proposals: []
    });
    const executedInitial = executeInitialReplay(database, actor, replay, true);
    return {
      vdtId,
      replay,
      executed: executedStorageReplayWithoutProposals(executedInitial)
    };
  }

  const head = database.getVdtRevisionHead(vdtId);
  if (context.vdtId) assertWorkspaceRevisionBase(state, projectId, head, runtime);
  if (!head || head.projectId !== projectId || existing.projectId !== projectId) {
    throw new VdtStorageError(
      "VDT_NOT_READY",
      `Existing agent VDT ${vdtId} is not a ready project-owned record.`
    );
  }
  if (head.activeRevisionId !== null) {
    if (context.vdtId && !state.request.workspace?.expectedRevision) {
      const input = state.request.input.project;
      const active = database.getVdtRevision(head.activeRevisionId);
      if (!input || !active || active.vdtId !== vdtId
        || canonicalizeJson(JSON.parse(JSON.stringify(input)) as JsonValue)
          !== canonicalizeJson(JSON.parse(JSON.stringify(database.readVdtRevision(active))) as JsonValue)) {
        throw new VdtStorageError("REVISION_CONFLICT", "The agent request does not match the saved VDT. Reload the saved version before starting an agent run.");
      }
    }
    const replay = reconstructExistingInitialReplay(
      database,
      state,
      existing,
      head,
      runtime
    );
    persistReplayCheckpoint(database, state, {
      schemaVersion: "agent_storage_replay_state.v1",
      initial: replay,
      proposals: []
    });
    const executedInitial = executeInitialReplay(database, actor, replay, true);
    return {
      vdtId,
      replay,
      executed: executedStorageReplayWithoutProposals(executedInitial)
    };
  }
  if (
    head.activeContentIdentity !== null ||
    head.pendingRevisionId !== null ||
    head.commitGeneration !== 0 ||
    database.listVdtRevisions(vdtId).length !== 0
  ) {
    throw new VdtStorageError(
      "REVISION_CONFLICT",
      `Existing agent VDT ${vdtId} is not an empty atomic-commit target.`
    );
  }
  const replay: AgentInitialRevisionReplayV1 = {
    kind: "initial_revision",
    projectId,
    vdtId,
    command: {
      schemaVersion: "revision_commit.v2",
      expectedActiveRevisionId: null,
      expectedActiveContentIdentity: null,
      expectedCommitGeneration: 0,
      expectedRuntimeGeneration: runtime.runtimeGeneration,
      expectedGenerationVersion: runtime.generationVersion,
      idempotencyKey,
      intent
    },
    project
  };
  persistReplayCheckpoint(database, state, {
    schemaVersion: "agent_storage_replay_state.v1",
    initial: replay,
    proposals: []
  });
  const executedInitial = executeInitialReplay(database, actor, replay, true);
  return {
    vdtId,
    replay,
    executed: executedStorageReplayWithoutProposals(executedInitial)
  };
}

function persistMutationProposal(
  database: VdtDatabase,
  projectId: string,
  state: VdtAgentRunState,
  vdtId: string,
  proposal: MutationProposal,
  actor: ActorContextV1,
  replayState: AgentStorageReplayStateV1,
  verifiedTipRevisionId: string,
  verifiedTipContentIdentity: RevisionContentIdentityV1
): PersistMutationProposalResultV1 {
  try {
    return persistMutationProposalRecord(
      database,
      projectId,
      state,
      vdtId,
      proposal,
      actor,
      replayState,
      verifiedTipRevisionId,
      verifiedTipContentIdentity
    );
  } catch (error) {
    if (error instanceof VdtStorageError) throw error;
    const wrapped = new VdtStorageError(
      "AGENT_MUTATION_PROPOSAL_PERSIST_FAILED",
      `Persisting mutation proposal ${proposal.id} (status=${proposal.status}) failed: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    wrapped.cause = error;
    throw wrapped;
  }
}

function persistMutationProposalRecord(
  database: VdtDatabase,
  projectId: string,
  state: VdtAgentRunState,
  vdtId: string,
  proposal: MutationProposal,
  actor: ActorContextV1,
  replayState: AgentStorageReplayStateV1,
  verifiedTipRevisionId: string,
  verifiedTipContentIdentity: RevisionContentIdentityV1
): PersistMutationProposalResultV1 {
  const proposalId = storageProposalId(proposal);
  let replay = replayState.proposals.find(
    (item) => item.proposalStorageId === proposalId
  );
  const wasAlreadyRecorded = replay !== undefined;
  // Density/toJSON is required for every preview artifact. Graph import
  // (validateStrictVdtProjectCommit → importProjectJson) is only for applied
  // commits; a failed formula would otherwise rethrow and drop the receipt.
  assertDensePlainJson(proposal.previewProject);
  if (proposal.status === "applied" && (!replay || !isDeepStrictEqual(replay.project, proposal.previewProject))) {
    validateStrictVdtProjectCommit(proposal.previewProject);
  }
  const previewFilePath = writePreviewProject(database, projectId, vdtId, proposal);
  const baseRevision = resolveProposalBaseRevision(
    database,
    vdtId,
    proposal,
    replay,
    verifiedTipRevisionId
  );
  if (!baseRevision) {
    throw new VdtStorageError(
      "PROPOSAL_BASE_NOT_PERSISTED",
      `Proposal ${proposal.id} cannot resolve a persisted VDT base revision.`
    );
  }
  const existing = database.getMutationProposal(proposalId);
  const stagedStatus =
    existing?.status === "applied"
      ? "applied"
      : proposal.status === "applied"
        ? "approved"
        : proposal.status;
  if (existing) {
    const appliedAt = stagedStatus === "applied" ? existing.appliedAt : undefined;
    if (existing.status !== stagedStatus || existing.appliedAt !== appliedAt || existing.previewFilePath !== previewFilePath
      || JSON.stringify(existing.validation) !== JSON.stringify(proposal.validation)
      || JSON.stringify(existing.calculation) !== JSON.stringify(proposal.calculation)) {
      database.updateMutationProposal(proposalId, {
        status: stagedStatus,
        appliedAt,
        previewFilePath,
        validation: proposal.validation,
        calculation: proposal.calculation
      });
    }
  } else {
    const changeSet = state.treeReview?.status === "accepted" ? {
        ...proposal.changeSet,
        // Workspace operations cannot be flattened into a single command.
        // Preserve their order and exact selection without nested snapshots.
        reviewedSteps: state.mutationProposals?.filter(step => step.status === "applied")
          .map(step => ({ proposalId: step.id, selectedChangeIds: step.selectedChangeIds, changeSet: step.changeSet }))
      } : proposal.changeSet;
    database.createMutationProposal({
      id: proposalId,
      runId: state.runId,
      projectId,
      vdtId,
      baseRevisionId: baseRevision.id,
      status: stagedStatus,
      title: proposal.title,
      summary: proposal.summary,
      changeSet,
      previewFilePath,
      validation: proposal.validation,
      calculation: proposal.calculation,
      createdAt: proposal.createdAt,
      appliedAt: stagedStatus === "applied" ? proposal.appliedAt : undefined
    });
  }

  if (proposal.status === "applied") {
    if (!proposal.appliedAt) {
      throw new TypeError(`Applied proposal ${proposal.id} has no appliedAt timestamp.`);
    }
    if (!replay) {
      const runtime = requireProjectRuntimeState(database, projectId);
      const expectedRuntime = state.request.workspace?.expectedRevision;
      const initialRuntime = replayState.initial.kind === "existing_head_verified" ? replayState.initial.runtime : undefined;
      const head = database.getVdtRevisionHead(vdtId);
      if (!head || !head.activeRevisionId || !head.activeContentIdentity) {
        throw new VdtStorageError(
          "PROPOSAL_BASE_NOT_PERSISTED",
          `Proposal ${proposal.id} cannot resolve a committed VDT head.`
        );
      }
      if (
        head.activeRevisionId !== baseRevision.id ||
        !contentIdentityEqual(
          head.activeContentIdentity,
          verifiedTipContentIdentity
        )
      ) {
        if (existing?.status === "applied") {
          return {
            replayState,
            tipRevisionId: verifiedTipRevisionId,
            tipContentIdentity: verifiedTipContentIdentity
          };
        }
        throw new VdtStorageError(
          "PROPOSAL_BASE_NOT_CURRENT",
          `Proposal ${proposal.id} base revision is not the current VDT head.`
        );
      }
      replay = {
        proposalStorageId: proposalId,
        projectId,
        vdtId,
        command: {
          schemaVersion: "revision_commit.v2",
          expectedActiveRevisionId: baseRevision.id,
          expectedActiveContentIdentity: head.activeContentIdentity,
          expectedCommitGeneration: head.commitGeneration,
          expectedRuntimeGeneration: expectedRuntime?.expectedRuntimeGeneration ?? initialRuntime?.runtimeGeneration ?? runtime.runtimeGeneration,
          expectedGenerationVersion: expectedRuntime?.expectedGenerationVersion ?? initialRuntime?.generationVersion ?? runtime.generationVersion,
          idempotencyKey: `agent-proposal:${proposal.id}:apply-v1`,
          intent: {
            source: proposalRevisionSource(proposal),
            summary: proposal.summary,
            validation: jsonOrNull(proposal.validation),
            calculation: jsonOrNull(proposal.calculation)
          }
        },
        project: proposal.previewProject,
        proposal
      };
      replayState = {
        ...replayState,
        proposals: [...replayState.proposals, replay]
      };
      persistReplayCheckpoint(database, state, replayState);
    }
    if (wasAlreadyRecorded) {
      if (stagedStatus !== "applied" || existing?.appliedAt !== proposal.appliedAt) {
        database.updateMutationProposal(proposalId, { status: "applied", appliedAt: proposal.appliedAt });
      }
      return {
        replayState,
        tipRevisionId: verifiedTipRevisionId,
        tipContentIdentity: verifiedTipContentIdentity
      };
    }
    const committed = executeProposalReplay(database, actor, replay);
    if (committed.revision.parentRevisionId !== baseRevision.id) {
      throw new VdtStorageError(
        "PROPOSAL_BASE_NOT_CURRENT",
        `Proposal ${proposal.id} replay is not bound to its persisted base revision.`
      );
    }
    database.updateMutationProposal(proposalId, {
      status: "applied",
      appliedAt: proposal.appliedAt,
      previewFilePath,
      validation: proposal.validation,
      calculation: proposal.calculation
    });
    if (!committed.head.activeContentIdentity) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `Proposal ${proposal.id} commit has no exact content identity.`
      );
    }
    return {
      replayState,
      tipRevisionId: committed.revision.id,
      tipContentIdentity: committed.head.activeContentIdentity
    };
  }
  return {
    replayState,
    tipRevisionId: verifiedTipRevisionId,
    tipContentIdentity: verifiedTipContentIdentity
  };
}

function resolveProposalBaseRevision(
  database: VdtDatabase,
  vdtId: string,
  proposal: MutationProposal,
  replay: AgentProposalCommitReplayV1 | undefined,
  verifiedTipRevisionId: string
): VdtRevisionRecord | undefined {
  if (replay?.command.expectedActiveRevisionId) {
    return database.getVdtRevision(replay.command.expectedActiveRevisionId) ?? undefined;
  }
  const tip = database.getVdtRevision(verifiedTipRevisionId);
  if (tip) return tip;
  return database
    .listVdtRevisions(vdtId)
    .find((revision) => revision.revisionNo === proposal.baseRevision);
}

function executeInitialReplay(
  database: VdtDatabase,
  actor: ActorContextV1,
  replay: AgentInitialReplayV1,
  requireActiveHead: boolean,
  content?: ValidatedContent
): { revisionId: string; contentIdentity: RevisionContentIdentityV1 } {
  if (replay.kind === "combined_create") {
    const committed = database.createVdtWithInitialSnapshot({
      actor,
      command: replay.command,
      project: replay.project
    });
    return replayRevisionFromCommit(
      committed.revision,
      committed.head.activeContentIdentity
    );
  }
  if (replay.kind === "initial_revision") {
    const committed = database.commitVdtRevision({
      projectId: replay.projectId,
      vdtId: replay.vdtId,
      actor,
      command: replay.command,
      project: replay.project
    });
    return replayRevisionFromCommit(
      committed.revision,
      committed.head.activeContentIdentity
    );
  }
  if (replay.kind === "existing_head_verified") {
    const vdt = database.getVdt(replay.vdtId);
    const head = database.getVdtRevisionHead(replay.vdtId);
    const revision = database.getVdtRevision(replay.revisionId);
    if (
      !vdt ||
      vdt.projectId !== replay.projectId ||
      !revision ||
      revision.vdtId !== replay.vdtId
    ) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `Bound VDT head ${replay.vdtId} is no longer exact for continue replay.`
      );
    }
    verifyRevisionContentIdentity(database, revision, replay.contentIdentity, content);
    if (
      requireActiveHead &&
      (!head ||
        head.activeRevisionId !== replay.revisionId ||
        !contentIdentityEqual(head.activeContentIdentity, replay.contentIdentity))
    ) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `Bound VDT head ${replay.vdtId} is no longer exact for continue replay.`
      );
    }
    return {
      revisionId: replay.revisionId,
      contentIdentity: replay.contentIdentity
    };
  }

  const vdt = database.getVdt(replay.vdtId);
  const revision = database.getVdtRevision(replay.revisionId);
  if (
    !vdt ||
    vdt.projectId !== replay.projectId ||
    !revision ||
    revision.vdtId !== replay.vdtId ||
    replay.contentIdentity.hash !== `sha256:${revision.graphHash}`
  ) {
    throw new VdtStorageError(
      "AMBIGUOUS_REVISION_RECOVERY",
      `Legacy initial revision basis is no longer exact for ${replay.vdtId}.`
    );
  }
  verifyRevisionContentIdentity(database, revision, replay.contentIdentity);
  const head = database.getVdtRevisionHead(replay.vdtId);
  if (
    requireActiveHead &&
    (!head ||
      head.activeRevisionId !== replay.revisionId ||
      !contentIdentityEqual(head.activeContentIdentity, replay.contentIdentity))
  ) {
    throw new VdtStorageError(
      "AMBIGUOUS_REVISION_RECOVERY",
      `Legacy initial revision basis is no longer active for ${replay.vdtId}.`
    );
  }
  return {
    revisionId: replay.revisionId,
    contentIdentity: replay.contentIdentity
  };
}

function executeProposalReplay(
  database: VdtDatabase,
  actor: ActorContextV1,
  replay: AgentProposalCommitReplayV1
): RevisionCommitResultV2 {
  return database.commitVdtRevision({
    projectId: replay.projectId,
    vdtId: replay.vdtId,
    actor,
    command: replay.command,
    project: replay.project
  });
}

function executeStorageReplayState(
  database: VdtDatabase,
  replayState: AgentStorageReplayStateV1,
  actorFactory: (projectId: string) => ActorContextV1,
  requireExactTip = true,
  content?: ValidatedContent
): ExecutedStorageReplayStateV1 {
  const initial = executeInitialReplay(
    database,
    actorFactory(replayState.initial.projectId),
    replayState.initial,
    requireExactTip && replayState.proposals.length === 0,
    content
  );
  let expectedRevisionId = initial.revisionId;
  let expectedContentIdentity = initial.contentIdentity;
  const proposals: ExecutedProposalReplayV1[] = [];

  for (const replay of replayState.proposals) {
    if (
      replay.projectId !== replayState.initial.projectId ||
      replay.vdtId !== replayState.initial.vdtId ||
      replay.command.expectedActiveRevisionId !== expectedRevisionId ||
      !contentIdentityEqual(
        replay.command.expectedActiveContentIdentity,
        expectedContentIdentity
      )
    ) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `Proposal ${replay.proposal.id} is not chained to the recorded continue replay basis.`
      );
    }

    const committed = executeProposalReplay(
      database,
      actorFactory(replay.projectId),
      replay
    );
    if (
      committed.revision.vdtId !== replay.vdtId ||
      committed.revision.parentRevisionId !== expectedRevisionId ||
      committed.head.activeRevisionId !== committed.revision.id ||
      !committed.head.activeContentIdentity
    ) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `Proposal ${replay.proposal.id} replay changed its persisted base.`
      );
    }
    expectedRevisionId = committed.revision.id;
    expectedContentIdentity = committed.head.activeContentIdentity;
    proposals.push({ replay, committed });
  }

  if (requireExactTip) {
    const liveHead = database.getVdtRevisionHead(replayState.initial.vdtId);
    if (
      !liveHead ||
      liveHead.projectId !== replayState.initial.projectId ||
      liveHead.activeRevisionId !== expectedRevisionId ||
      !contentIdentityEqual(
        liveHead.activeContentIdentity,
        expectedContentIdentity
      )
    ) {
      throw new VdtStorageError(
        "AMBIGUOUS_REVISION_RECOVERY",
        `VDT head ${replayState.initial.vdtId} is not the exact recorded replay tip.`
      );
    }
  }

  return {
    initialRevisionId: initial.revisionId,
    tipRevisionId: expectedRevisionId,
    tipContentIdentity: expectedContentIdentity,
    proposals
  };
}

function executedStorageReplayWithoutProposals(initial: {
  revisionId: string;
  contentIdentity: RevisionContentIdentityV1;
}): ExecutedStorageReplayStateV1 {
  return {
    initialRevisionId: initial.revisionId,
    tipRevisionId: initial.revisionId,
    tipContentIdentity: initial.contentIdentity,
    proposals: []
  };
}

function replayRevisionFromCommit(
  revision: VdtRevisionRecord,
  contentIdentity: RevisionContentIdentityV1 | null
): { revisionId: string; contentIdentity: RevisionContentIdentityV1 } {
  if (!contentIdentity) {
    throw new VdtStorageError(
      "AMBIGUOUS_REVISION_RECOVERY",
      `Committed revision ${revision.id} has no exact content identity.`
    );
  }
  return { revisionId: revision.id, contentIdentity };
}

function verifyRevisionContentIdentity(
  database: VdtDatabase,
  revision: VdtRevisionRecord,
  expected: RevisionContentIdentityV1,
  content?: ValidatedContent
): void {
  // Always re-open the revision. SQLite verifies the path and the file's
  // SHA-256 on every read. Only identical, previously imported bytes can skip
  // the importer. Recovery and status transitions never supply this cache.
  const project = database.readVdtRevision(revision);
  const base = content?.base;
  if (base && base.vdtId === revision.vdtId && base.revisionId === revision.id
    && base.graphHash === revision.graphHash && contentIdentityEqual(base.identity, expected)) return;
  const actual: RevisionContentIdentityV1 = expected.scheme === "legacy_graph_sha256"
    ? {
        scheme: "legacy_graph_sha256",
        hash: `sha256:${revision.graphHash}`
      }
    : validateStrictVdtProjectCommit(project).contentIdentity;
  if (!contentIdentityEqual(actual, expected)) {
    throw new VdtStorageError(
      "AMBIGUOUS_REVISION_RECOVERY",
      `Revision ${revision.id} no longer matches its recorded content identity.`
    );
  }
  if (content && database instanceof SqliteVdtDatabase && expected.scheme === "vdt_revision_payload_hash.v1") {
    content.base = { vdtId: revision.vdtId, revisionId: revision.id, graphHash: revision.graphHash, identity: { ...actual } };
  }
}

function contentIdentityEqual(
  left: RevisionContentIdentityV1 | null,
  right: RevisionContentIdentityV1 | null
): boolean {
  return Boolean(
    left &&
      right &&
      left.scheme === right.scheme &&
      left.hash === right.hash
  );
}

function reconstructExistingInitialReplay(
  database: VdtDatabase,
  state: VdtAgentRunState,
  vdt: VdtRecord,
  head: VdtRevisionHeadV2,
  runtime: ProjectRuntimeStateV1
): AgentInitialReplayV1 {
  const initialRevision = database
    .listVdtRevisions(vdt.id)
    .find((revision) => revision.revisionNo === 1);
  if (!initialRevision || !head.activeRevisionId || !head.activeContentIdentity) {
    throw new VdtStorageError(
      "VDT_NOT_READY",
      `Existing agent VDT ${vdt.id} has no exact initial revision basis.`
    );
  }
  const metadata = vdt.metadata ?? {};
  const boundWorkspaceVdtId = trimOptional(state.request.workspace?.vdtId);
  if (
    boundWorkspaceVdtId &&
    safeVdtId(boundWorkspaceVdtId) === vdt.id &&
    head.activeRevisionId &&
    head.activeContentIdentity
  ) {
    return {
      kind: "existing_head_verified",
      projectId: vdt.projectId,
      vdtId: vdt.id,
      revisionId: head.activeRevisionId,
      contentIdentity: head.activeContentIdentity,
      runtime: { runtimeGeneration: runtime.runtimeGeneration, generationVersion: runtime.generationVersion }
    };
  }
  if (
    head.activeContentIdentity.scheme === "legacy_graph_sha256" &&
    metadata.sourceRunId === state.runId &&
    initialRevision.id === head.activeRevisionId
  ) {
    return {
      kind: "legacy_verified",
      projectId: vdt.projectId,
      vdtId: vdt.id,
      revisionId: initialRevision.id,
      contentIdentity: {
        scheme: "legacy_graph_sha256",
        hash: head.activeContentIdentity.hash
      }
    };
  }

  const initialProject = database.readVdtRevision(initialRevision);
  validateStrictVdtProjectCommit(initialProject);
  if (initialRevision.source !== "agent") {
    throw new VdtStorageError(
      "VDT_NOT_READY",
      `Existing VDT ${vdt.id} was not created from an agent-owned initial revision.`
    );
  }

  const sourceRunMatches = metadata.sourceRunId === state.runId;
  if (sourceRunMatches) {
    return {
      kind: "combined_create",
      projectId: vdt.projectId,
      vdtId: vdt.id,
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1",
        projectId: vdt.projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: initialAgentIdempotencyKey(state, vdt.id),
        vdt: {
          requestedVdtId: vdt.id,
          name: vdt.name,
          rootKpi: vdt.rootKpi,
          unit: vdt.unit ?? null,
          timePeriod: vdt.timePeriod ?? null,
          status: vdt.status,
          metadata: vdt.metadata
            ? (vdt.metadata as JsonValue)
            : null
        },
        revisionIntent: {
          source: initialRevision.source,
          summary: initialRevision.summary ?? null,
          validation: jsonOrNull(initialRevision.validation),
          calculation: jsonOrNull(initialRevision.calculation)
        }
      },
      project: initialProject
    };
  }

  return {
    kind: "initial_revision",
    projectId: vdt.projectId,
    vdtId: vdt.id,
    command: {
      schemaVersion: "revision_commit.v2",
      expectedActiveRevisionId: null,
      expectedActiveContentIdentity: null,
      expectedCommitGeneration: 0,
      expectedRuntimeGeneration: runtime.runtimeGeneration,
      expectedGenerationVersion: runtime.generationVersion,
      idempotencyKey: initialAgentIdempotencyKey(state, vdt.id),
      intent: {
        source: initialRevision.source,
        summary: initialRevision.summary ?? null,
        validation: jsonOrNull(initialRevision.validation),
        calculation: jsonOrNull(initialRevision.calculation)
      }
    },
    project: initialProject
  };
}

function reconcilePersistedReplayState(
  database: VdtDatabase,
  state: VdtAgentRunState,
  replayState: AgentStorageReplayStateV1 | undefined,
  actorFactory: (projectId: string) => ActorContextV1
): VdtAgentRunState {
  if (!replayState || state.treeReview?.status === "staged") return state;
  // A restored normalized run has no reconstructed controller here. Reading its
  // history must not replay graph effects before owner/receipt recovery checks.
  // Live controllers keep their reconciled state in the run-store cache.
  if (database.getAgentRunSupervisorFence(state.runId)) return state;

  if (state.request.workspace?.expectedRevision && (
    state.status === "succeeded" || state.status === "failed" || state.status === "cancelled" || state.status === "recovery_required"
  )) {
    // Settled editor runs are history. Reading them must not reissue writes or
    // treat their recorded tip as the live head after another editor saves.
    const recordedHead = state.workspaceRevision?.head;
    const revisionId = recordedHead?.activeRevisionId;
    const contentIdentity = recordedHead?.activeContentIdentity;
    const workspaceRevision = revisionId && contentIdentity
      ? verifiedWorkspaceRevision(database, state, replayState, revisionId, contentIdentity)
      : undefined;
    if (workspaceRevision && revisionId && contentIdentity) {
      const revision = database.getVdtRevision(revisionId);
      if (!revision || revision.vdtId !== workspaceRevision.head.vdtId) {
        throw new VdtStorageError("AMBIGUOUS_REVISION_RECOVERY", "The recorded agent revision could not be verified.");
      }
      verifyRevisionContentIdentity(database, revision, contentIdentity);
    }
    return { ...state, workspaceRevision };
  }

  let reconciled = state;
  const executed = executeStorageReplayState(
    database,
    replayState,
    actorFactory,
    replayState.initial.kind === "existing_head_verified" || replayState.proposals.length > 0
  );

  for (const { replay, committed } of executed.proposals) {
    database.updateMutationProposal(replay.proposalStorageId, {
      status: "applied",
      appliedAt:
        replay.proposal.appliedAt ?? committed.revision.createdAt,
      validation: replay.proposal.validation,
      calculation: replay.proposal.calculation
    });
    // The synthetic snapshot is a storage receipt, not a new executor step.
    if (state.treeReview?.status === "accepted") continue;
    reconciled = markProposalAppliedInState(
      reconciled,
      replay.proposal,
      replay.proposal.appliedAt ?? committed.revision.createdAt
    );
  }
  const workspaceRevision = verifiedWorkspaceRevision(
    database, reconciled, replayState, executed.tipRevisionId, executed.tipContentIdentity
  );
  reconciled = { ...reconciled, workspaceRevision };

  const record = database.getAgentRun(state.runId);
  if (record) {
    updatePersistedAgentRun(
      database,
      reconciled,
      record.conversationId,
      replayState,
      workspaceRevision
    );
  }
  return reconciled;
}

function markProposalAppliedInState(
  state: VdtAgentRunState,
  proposal: MutationProposal,
  appliedAt: string
): VdtAgentRunState {
  const applied = {
    ...proposal,
    status: "applied" as const,
    appliedAt
  };
  const existing = state.mutationProposals ?? [];
  const mutationProposals = existing.some((item) => item.id === proposal.id)
    ? existing.map((item) => item.id === proposal.id ? applied : item)
    : [...existing, applied];
  return {
    ...state,
    mutationProposals,
    ...(state.pendingMutationProposal?.id === proposal.id
      ? { pendingMutationProposal: applied }
      : {})
  };
}

function persistReplayCheckpoint(
  database: VdtDatabase,
  state: VdtAgentRunState,
  replayState: AgentStorageReplayStateV1
): void {
  const record = database.getAgentRun(state.runId);
  if (!record) return;
  const checkpointState = stateWithDurableProposalStatuses(database, state);
  updatePersistedAgentRun(
    database,
    checkpointState,
    record.conversationId,
    replayState
  );
}

function stateWithDurableProposalStatuses(
  database: VdtDatabase,
  state: VdtAgentRunState
): VdtAgentRunState {
  // Each staged step was applied to the private builder, never individually
  // committed. Recovery uses the final snapshot only.
  if (state.treeReview) return state;
  const staged = (state.mutationProposals ?? []).map((proposal) => {
    if (proposal.status !== "applied") return proposal;
    const durable = database.getMutationProposal(storageProposalId(proposal));
    if (durable?.status === "applied") return proposal;
    return {
      ...proposal,
      status: (durable?.status ?? "approved") as MutationProposal["status"],
      appliedAt: undefined
    };
  });
  const pending = state.pendingMutationProposal;
  const stagedPending = pending
    ? staged.find((proposal) => proposal.id === pending.id) ?? pending
    : undefined;
  return {
    ...state,
    mutationProposals: staged,
    ...(stagedPending ? { pendingMutationProposal: stagedPending } : {})
  };
}

function replayStateFromInternalState(
  internalState: Record<string, unknown> | undefined
): AgentStorageReplayStateV1 | undefined {
  const value = internalState?.[STORAGE_REPLAY_STATE_KEY];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (value as { schemaVersion?: unknown }).schemaVersion !==
      "agent_storage_replay_state.v1"
  ) {
    return undefined;
  }
  return value as AgentStorageReplayStateV1;
}

function updatePersistedAgentRun(
  database: VdtDatabase,
  state: VdtAgentRunState,
  conversationId: string | undefined,
  replayState?: AgentStorageReplayStateV1 | undefined,
  workspaceRevision?: AgentWorkspaceRevision | undefined
): void {
  const payload = persistedRunPayload({ ...state, workspaceRevision }, replayState);
  const requestedVdtId = state.request.conversationId ? state.request.workspace?.vdtId : vdtIdFromState(state);
  const persistedVdtId =
    requestedVdtId && database.getVdt(requestedVdtId)
      ? requestedVdtId
      : database.getAgentRun(state.runId)?.vdtId;
  database.updateAgentRun(state.runId, {
    vdtId: persistedVdtId,
    conversationId,
    status: state.status,
    phase: state.phase,
    request: payload.request,
    publicSnapshot: payload.publicSnapshot,
    internalState: payload.internalState,
    completedAt: state.completedAt
  }, conversationId ? conversationProjection(state) : undefined);
}

function requireProjectRuntimeState(database: VdtDatabase, projectId: string) {
  const runtime = database.getProjectRuntimeState(projectId);
  if (!runtime) {
    throw new VdtStorageError(
      "PROJECT_RUNTIME_STATE_MISSING",
      `Project runtime state is missing for ${projectId}.`
    );
  }
  return runtime;
}

function proposalRevisionSource(
  proposal: MutationProposal
): RevisionCommitIntentV1["source"] {
  if (proposal.source === "repair" || proposal.source === "import") {
    return proposal.source;
  }
  return "agent";
}

function jsonOrNull(value: unknown): JsonValue | null {
  return value === undefined ? null : (value as JsonValue);
}

function matchesWindowsPreview(dataDir: string, relative: string, bytes: Buffer, maximumBytes: number): boolean {
  // All Windows I/O, including this optional comparison, stays handle-relative.
  const opened: WindowsStorageDirectory[] = [];
  try {
    let parent = getWindowsStorageForProfile(dataDir);
    for (const segment of path.dirname(relative).split(path.sep)) {
      parent = parent.openChild(segment);
      opened.push(parent);
    }
    return parent.read(path.basename(relative), maximumBytes).equals(bytes);
  } catch (error) {
    // The native writer owns parent creation. Other errors must fail closed.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  } finally {
    for (const directory of opened.reverse()) directory.close();
  }
}

function writePreviewProject(database: VdtDatabase, projectId: string, vdtId: string, proposal: MutationProposal): string {
  const filename = `${storageProposalId(proposal)}.vdt.json`;
  const json = `${JSON.stringify(proposal.previewProject, null, 2)}\n`;
  if (process.platform === "win32") {
    const relative = path.join("projects", assertSafeId(projectId, "projectId"), "vdts",
      assertSafeId(vdtId, "vdtId"), "previews", filename);
    const bytes = Buffer.from(json, "utf8");
    // A replay can update an existing preview. Bound its read without imposing
    // a smaller ceiling than the snapshot we are publishing.
    const maximumBytes = Math.max(bytes.length, 16 * 1024 * 1024);
    if (!matchesWindowsPreview(database.dataDir, relative, bytes, maximumBytes)) {
      writeWindowsStorageProfileFile(database.dataDir, relative, bytes, maximumBytes);
    }
    return relative;
  }
  const previewDir = vdtPreviewDir(database.dataDir, projectId, vdtId);
  const file = path.join(previewDir, filename);
  const current = fs.lstatSync(file, { throwIfNoEntry: false });
  if (current && !current.isFile()) throw new Error("Expected a regular mutation preview file.");
  const bytes = Buffer.from(json, "utf8");
  if (!current || current.size !== bytes.length || !fs.readFileSync(file).equals(bytes)) {
    fs.writeFileSync(file, bytes);
  }
  return path.relative(database.dataDir, file);
}

function vdtIdFromState(
  state: VdtAgentRunState,
  context = storageProjectContextFromState(state)
): string | undefined {
  const project = state.draftProject ?? state.project;
  return project ? storageVdtId(state, project, context) : undefined;
}

function storageVdtId(
  state: VdtAgentRunState,
  project: VdtProject,
  context = storageProjectContextFromState(state)
): string {
  const boundVdtId = context.vdtId ?? trimOptional(state.request.workspace?.vdtId);
  if (boundVdtId) {
    return safeVdtId(boundVdtId);
  }
  return safeStorageId("vdt", `${project.rootNodeId || project.id}_${state.runId}`);
}

function initialAgentIdempotencyKey(state: VdtAgentRunState, vdtId: string): string {
  if (state.request.workspace?.vdtId) {
    return `agent-run:${vdtId}:initial-v1`;
  }
  return `agent-run:${state.runId}:initial-v1`;
}

function validateBoundStorageVdt(
  database: VdtDatabase,
  vdtId: string,
  projectId: string
): VdtRecord {
  const vdt = database.getVdt(vdtId);
  if (!vdt) {
    throw new VdtStorageError(
      "VDT_NOT_FOUND",
      `Workspace VDT ${vdtId} was not found.`
    );
  }
  if (vdt.projectId !== projectId) {
    throw new VdtStorageError(
      "VDT_NOT_FOUND",
      `Workspace VDT ${vdtId} does not belong to project ${projectId}.`
    );
  }
  return vdt;
}

function storageProposalId(proposal: MutationProposal): string {
  return safeStorageId("proposal", proposal.id);
}

function storageConversationId(state: VdtAgentRunState): string {
  return safeStorageId("conversation", state.runId);
}

function storageMessageId(message: AgentChatMessage): string {
  return safeStorageId("message", message.id);
}

interface StorageProjectContext extends VdtAgentWorkspaceContext {
  projectId: string;
}

function ensureStorageProject(
  database: VdtDatabase,
  state: VdtAgentRunState,
  context = storageProjectContextFromState(state)
): StorageProjectContext {
  if (database.getProject(context.projectId)) return context;
  database.createProject({
    id: context.projectId,
    name: context.projectName ?? DEFAULT_AGENT_PROJECT_NAME,
    description: context.description ?? (
      context.projectId === DEFAULT_AGENT_PROJECT_ID
        ? "Default project for persisted agent runs before explicit project management is configured."
        : undefined
    ),
    industry: context.industry,
    metadata: {
      source: "agent_run_workspace",
      requestedProjectId: state.request.workspace?.projectId,
      sourceProjectId: state.request.input.project?.id ?? state.project?.id ?? state.draftProject?.id
    }
  });
  return context;
}

function storageProjectContextFromState(state: VdtAgentRunState): StorageProjectContext {
  const requested = state.request.workspace;
  const project = requested
    ? state.request.input.project ?? state.project ?? state.draftProject
    : state.request.input.project;
  const rootNode = project?.graph.nodes.find((node) => node.id === project.rootNodeId);
  if (requested?.projectId) {
    return {
      projectId: safeProjectId(requested.projectId),
      projectName: trimOptional(requested.projectName) ?? project?.name ?? rootNode?.name ?? DEFAULT_AGENT_PROJECT_NAME,
      industry: trimOptional(requested.industry) ?? trimOptional(project?.industry),
      description: trimOptional(requested.description) ?? trimOptional(project?.description),
      ...(requested.vdtId ? { vdtId: safeVdtId(requested.vdtId) } : {})
    };
  }
  if (project) {
    return {
      projectId: safeStorageId("project", project.id || project.rootNodeId || project.name),
      projectName: trimOptional(project.name) ?? rootNode?.name ?? DEFAULT_AGENT_PROJECT_NAME,
      industry: trimOptional(project.industry),
      description: trimOptional(project.description)
    };
  }
  return {
    projectId: DEFAULT_AGENT_PROJECT_ID,
    projectName: DEFAULT_AGENT_PROJECT_NAME
  };
}

/** Exact project key used by the legacy `agent_runs.project_id` authority.
 * Sequence 4 bindings must reuse it so their FK cannot create or imply a
 * second project identity. */
export function authoritativeAgentRunProjectId(state: VdtAgentRunState): string {
  return storageProjectContextFromState(state).projectId;
}

function safeProjectId(value: string): string {
  const trimmed = value.trim();
  try {
    return assertSafeId(trimmed, "projectId");
  } catch {
    return safeStorageId("project", trimmed);
  }
}

function safeVdtId(value: string): string {
  const trimmed = value.trim();
  try {
    return assertSafeId(trimmed, "vdtId");
  } catch {
    return safeStorageId("vdt", trimmed);
  }
}

function trimOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function existingWorkspaceRun(
  database: VdtDatabase,
  state: VdtAgentRunState,
  workspace: StorageProjectContext
): AgentRunProgress {
  // Replay and ownership checks use the complete internal state. The request
  // and public snapshot are re-created from the current state by the writer.
  const run = database.getAgentRunProgress(state.runId);
  if (!run || run.projectId !== workspace.projectId
    || (workspace.vdtId && run.vdtId && workspace.vdtId !== run.vdtId)
    || (state.request.conversationId && (run.conversationId !== state.request.conversationId || run.vdtId !== workspace.vdtId))) {
    throw new VdtStorageError("VDT_NOT_FOUND", "Agent run was not found in this workspace.");
  }
  return run;
}

function conversationProjection(state: VdtAgentRunState): AgentConversationProjection {
  const rootKpi = state.visibleContext.brief.rootKpi || state.request.input.rootKpi || "Value driver tree";
  return {
    title: `${rootKpi} agent thread`,
    mode: state.request.mode,
    scoped: Boolean(state.request.conversationId),
    messages: state.chatMessages.map((message) => ({
      id: `message_run_${createHash("sha256").update(JSON.stringify([state.runId, message.id])).digest("hex")}`,
      legacyMessageId: storageMessageId(message),
      role: message.role,
      content: chatMessageContent(message),
      runContext: chatMessageRunContext(message),
      startedAt: message.createdAt,
      endedAt: message.createdAt
    }))
  };
}

function chatMessageContent(message: AgentChatMessage): string {
  const text = message.text?.trim();
  if (text) return text;
  if (message.questions?.length) {
    return message.questions.map((question) => question.question).join("\n");
  }
  if (message.answers?.length) {
    return message.answers
      .map((answer) => {
        const value = answer.freeText ?? answer.selectedOptionIds?.join(", ") ?? JSON.stringify(answer.fields ?? {});
        return `${answer.questionId}: ${value}`;
      })
      .join("\n");
  }
  return message.status?.message ?? message.kind.replaceAll("_", " ");
}

function chatMessageRunContext(message: AgentChatMessage): Record<string, unknown> {
  const decision = message.role === "user" && message.kind === "instruction" && message.text
    ? instructionDecision(message.text) : undefined;
  return {
    ...(decision ? { decision } : {}),
    kind: message.kind,
    sourceMessageId: message.id,
    ...(message.questions ? { questions: message.questions } : {}),
    ...(message.answers ? { answers: message.answers } : {}),
    ...(message.status ? { status: message.status } : {})
  };
}

function appendEventIfNew(database: VdtDatabase, event: VdtAgentEvent): void {
  const existing = database instanceof SqliteVdtDatabase
    ? database.hasAgentEvent(event.runId, event.seq)
    : database.listAgentEvents(event.runId).some((record) => record.seq === event.seq);
  if (existing) return;
  database.appendAgentEvent({
    id: storageEventId(event),
    runId: event.runId,
    seq: event.seq,
    type: event.type,
    phase: event.phase,
    title: event.title,
    message: event.message,
    metadata: {
      ...(event.metadata ?? {}),
      sourceEventId: event.id
    }
  });
}

function storageEventId(event: VdtAgentEvent): string {
  return assertSafeId(`${event.runId}_${String(event.seq).padStart(6, "0")}`, "agentEventId");
}

function safeStorageId(prefix: string, value: string): string {
  const hash = createHash("sha256").update(value).digest("hex").slice(0, 12);
  const safeBody = value
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 90) || "item";
  return assertSafeId(`${prefix}_${safeBody}_${hash}`, prefix);
}

function existingDirectoryPath(value: string): string | null {
  try {
    const stat = fs.statSync(value);
    if (!stat.isDirectory()) return null;
    return path.resolve(value);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Roots that CLI checkpoint sandboxes must not overlap: the app workspace and SQLite storage. */
export function resolveCliSessionForbiddenRoots(projectRoot: string = process.cwd()): readonly string[] {
  const resolvedProjectRoot = path.resolve(projectRoot);
  const dataDir = resolveConfiguredDataDir(resolvedProjectRoot);
  if (dataDir === resolvedProjectRoot) {
    return [resolvedProjectRoot];
  }
  const existingDataDir = existingDirectoryPath(dataDir);
  return existingDataDir ? [resolvedProjectRoot, existingDataDir] : [resolvedProjectRoot];
}

function safePathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]+/g, "_").slice(-80) || "workspace";
}
