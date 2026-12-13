import { isDeepStrictEqual } from "node:util";
import { SqliteVdtDatabase, validateStrictVdtProjectCommit, type RevisionCommitCommandV2, type VdtDatabase } from "@vdt-studio/storage";
import { calculateGraph, type VdtProject } from "@vdt-studio/vdt-core";
import type { AgentWorkspaceRevision, FinishReceiptV2, MutationProposal, VdtAgentRunSnapshot } from "@vdt-studio/vdt-agent-runtime";
import { supervisorOwnerDeath } from "./supervisor-controller-owner";

type ProposalReplay = {
  schemaVersion: string;
  initial: { kind: string; projectId: string; vdtId: string; revisionId: string; contentIdentity: unknown };
  proposals: { proposalStorageId: string; projectId: string; vdtId: string; command: RevisionCommitCommandV2;
    project: VdtProject; proposal: MutationProposal }[];
};

// A crash may leave the approved proposal checkpoint but no acknowledgement
// on the run. The committed ledger must identify this exact proposal, not just
// a later revision with the same numbers or the same parent.
function committedCheckpoint(database: VdtDatabase, snapshot: VdtAgentRunSnapshot, state: unknown) {
  const replay = state as ProposalReplay | undefined;
  const { projectId, vdtId, expectedRevision: base } = snapshot.request.workspace!;
  const initial = replay?.initial;
  if (!(database instanceof SqliteVdtDatabase) || !vdtId || !base || !initial || !replay
    || replay.schemaVersion !== "agent_storage_replay_state.v1" || initial.kind !== "existing_head_verified"
    || initial.projectId !== projectId || initial.vdtId !== vdtId || initial.revisionId !== base.expectedActiveRevisionId
    || !isDeepStrictEqual(initial.contentIdentity, base.expectedActiveContentIdentity) || replay.proposals.length !== 1) return;
  const step = replay.proposals[0]!;
  const { proposal, command } = step;
  if (step.projectId !== projectId || step.vdtId !== vdtId || proposal.runId !== snapshot.runId
    || proposal.status !== "applied" || !proposal.id || !isDeepStrictEqual(proposal.previewProject, step.project)
    || command.schemaVersion !== "revision_commit.v2" || command.idempotencyKey !== `agent-proposal:${proposal.id}:apply-v1`
    || command.expectedActiveRevisionId !== base.expectedActiveRevisionId
    || !isDeepStrictEqual(command.expectedActiveContentIdentity, base.expectedActiveContentIdentity)
    || command.expectedCommitGeneration !== base.expectedCommitGeneration
    || command.expectedRuntimeGeneration !== base.expectedRuntimeGeneration
    || command.expectedGenerationVersion !== base.expectedGenerationVersion) return;
  const durable = database.getMutationProposal(step.proposalStorageId);
  if (durable?.runId !== snapshot.runId || durable.projectId !== projectId || durable.vdtId !== vdtId
    || durable.baseRevisionId !== base.expectedActiveRevisionId || !["approved", "applied"].includes(durable.status)) return;
  const head = database.getVdtRevisionHead(vdtId);
  if (!head?.activeRevisionId || head.commitGeneration !== base.expectedCommitGeneration + 1) return;
  const attempt = database.getCommittedRevisionAttempt(head.activeRevisionId);
  if (attempt?.state !== "completed" || attempt.operation !== "revision.commit" || attempt.projectId !== projectId
    || attempt.vdtId !== vdtId || attempt.revisionId !== head.activeRevisionId || attempt.idempotencyKey !== command.idempotencyKey
    || attempt.expectedActiveRevisionId !== command.expectedActiveRevisionId
    || !isDeepStrictEqual(attempt.expectedActiveContentIdentity, command.expectedActiveContentIdentity)
    || attempt.expectedCommitGeneration !== command.expectedCommitGeneration
    || attempt.expectedRuntimeGeneration !== command.expectedRuntimeGeneration
    || attempt.expectedGenerationVersion !== command.expectedGenerationVersion
    || !isDeepStrictEqual(attempt.payloadContentIdentity, head.activeContentIdentity)
    || !isDeepStrictEqual(validateStrictVdtProjectCommit(step.project).contentIdentity, head.activeContentIdentity)) return;
  return { head, runtime: {
    runtimeGeneration: base.expectedRuntimeGeneration, generationVersion: base.expectedGenerationVersion
  } } satisfies AgentWorkspaceRevision;
}

// A verified finish permits a final message. It does not prove a workspace
// commit. Bind that receipt to the run's own persisted revision and bytes
// before presenting an interrupted exchange as a completed tree edit.
export function readInterruptedRevision(
  database: VdtDatabase, snapshot: VdtAgentRunSnapshot, receipt: FinishReceiptV2 | null, hash: (value: unknown) => string
) {
  const scope = snapshot.request.workspace;
  const expected = scope?.expectedRevision;
  const tree = snapshot.project ?? snapshot.draftProject;
  if (!scope?.vdtId || !expected || !tree || snapshot.request.outcome === "answer"
    || (receipt && (receipt.state !== "verified" || receipt.runId !== snapshot.runId
      || receipt.outcome !== snapshot.request.outcome))) return;
  const { projectId, vdtId } = scope;
  try {
    const record = database.getAgentRun(snapshot.runId);
    const saved = record?.publicSnapshot as Partial<VdtAgentRunSnapshot> | undefined;
    const fence = database.getAgentRunSupervisorFence(snapshot.runId);
    if ((fence && fence.sessionEpoch !== snapshot.executionSummary?.sessionEpoch)
      || (receipt && receipt.sessionEpoch !== snapshot.executionSummary?.sessionEpoch)) return;
    if (!receipt && (!fence || fence.orphanTerminated || supervisorOwnerDeath(fence.ownerToken) !== "dead"
      || record?.status !== "running" || saved?.workspaceRevision)) return;
    const revision = receipt ? saved?.workspaceRevision
      : committedCheckpoint(database, snapshot, record?.internalState?.__vdtStorageReplayStateV1);
    const head = revision?.head;
    if (record?.id !== snapshot.runId || record.projectId !== projectId || record.vdtId !== vdtId
      || saved?.runId !== snapshot.runId || !isDeepStrictEqual(saved.request?.workspace?.expectedRevision, expected)
      || saved.request?.workspace?.projectId !== projectId || saved.request.workspace.vdtId !== vdtId
      || saved.request.conversationId !== snapshot.request.conversationId
      || (saved.request.conversationId && record.conversationId !== saved.request.conversationId)
      || !revision || !head?.activeRevisionId || head.pendingRevisionId !== null || head.projectId !== projectId
      || head.vdtId !== vdtId || head.activeContentIdentity?.scheme !== "vdt_revision_payload_hash.v1"
      || (snapshot.workspaceRevision && !isDeepStrictEqual(snapshot.workspaceRevision, revision))
      || revision.runtime.runtimeGeneration !== expected.expectedRuntimeGeneration
      || revision.runtime.generationVersion !== expected.expectedGenerationVersion
      || database.getVdt(vdtId)?.projectId !== projectId) return;
    const unchanged = head.activeRevisionId === expected.expectedActiveRevisionId;
    const entry = database.getVdtRevision(head.activeRevisionId);
    if (!entry || entry.vdtId !== vdtId || entry.revisionNo !== head.commitGeneration
      || (!unchanged && (entry.source !== "agent" || head.commitGeneration <= expected.expectedCommitGeneration))) return;
    const stored = database.readVdtRevision(entry);
    const storedHash = hash(stored);
    if (validateStrictVdtProjectCommit(stored).contentIdentity.hash !== head.activeContentIdentity.hash) return;
    if (receipt) {
      if (hash(tree) !== storedHash || storedHash !== receipt.projectHash
        || (receipt.rootValue !== undefined && calculateGraph(stored).rootValue !== receipt.rootValue)) return;
    } else {
      // The last checkpoint still carries the opening tree until the write
      // returns. Never substitute an unrelated or more recently edited draft.
      if (entry.parentRevisionId !== expected.expectedActiveRevisionId) return;
      if (hash(tree) !== storedHash && (snapshot.project || !snapshot.request.input.project
        || hash(tree) !== hash(snapshot.request.input.project)
        || validateStrictVdtProjectCommit(tree).contentIdentity.hash !== expected.expectedActiveContentIdentity?.hash)) return;
    }
    const runtime = database.getProjectRuntimeState(projectId);
    if (runtime?.runtimeGeneration !== revision.runtime.runtimeGeneration
      || runtime.generationVersion !== revision.runtime.generationVersion
      || !isDeepStrictEqual(database.getVdtRevisionHead(vdtId), head)
      || !isDeepStrictEqual(database.getAgentRunSupervisorFence(snapshot.runId), fence)) return;
    return { revision, stored };
  } catch {
    // A missing or corrupt snapshot is not a reason to retry the command.
    return;
  }
}
