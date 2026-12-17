import { useVdtStudioStore as editor, type VdtStudioState } from "@/components/vdt/vdt-store";
import type { VdtAgentRunSnapshot } from "@/lib/agent-client";
import { editorHandoffSchema } from "@/lib/editor-handoff";
import { editorHandoffController, editorHandoffView } from "@/lib/editor-handoff-controller";
import type { BranchSnapshot } from "@/lib/file-branch-review";
import { askFileBranch, useBranchQuestion } from "./file-branch-store";
import { captureFileImportTarget, fileImportContextError } from "./import-context";

// A restored chat, an earlier instruction or a streaming tool call must never
// make the next ordinary "yes" authorize a change.
export function chatComparison(run: VdtAgentRunSnapshot) {
  const source = run.request.input.fileRequest;
  if (run.status !== "succeeded" || source?.intent !== "build") return;
  const instruction = run.chatMessages?.filter(m => m.role === "user" && m.kind === "instruction" && m.runId === run.runId).at(-1);
  if (!instruction) return;
  const offer = run.artifacts?.filter(a => a.runId === run.runId && a.type === "editor_handoff" && a.createdAt >= instruction.createdAt)
    .map(a => ({ id: a.id, parsed: editorHandoffSchema.safeParse(a.payload) }))
    .filter(a => a.parsed.success && a.parsed.data.action === "file_import" && a.parsed.data.suggestion).at(-1);
  if (!offer?.parsed.success) return;
  const handoff = offer.parsed.data;
  if (handoff.action !== "file_import" || !handoff.nodeId || !handoff.revisionId
    || handoff.projectId !== run.request.workspace?.projectId || handoff.vdtId !== run.request.workspace.vdtId) return;
  const suggestion = handoff.suggestion;
  if (!suggestion?.existing || !suggestion.comparison || suggestion.preview || suggestion.mapping.datasetId !== source.datasetId
    || suggestion.mapping.nodeId !== handoff.nodeId || (source.targetNodeId && source.targetNodeId !== handoff.nodeId)) return;
  return { id: offer.id, handoff, nodeId: handoff.nodeId, comparison: suggestion.comparison, suggestion,
    ru: /[а-яё]/iu.test(instruction.text ?? "") };
}

export async function openChatComparison(run: VdtAgentRunSnapshot, before: VdtStudioState) {
  const offer = chatComparison(run);
  if (!offer || before.pendingChangeSet || before.activeAgentRunId || before.agentStartPending || before.workspace.isMutating) return;
  const { id, handoff, nodeId, comparison, suggestion, ru } = offer;
  const context = captureFileImportTarget(before.project, before.workspace, nodeId);
  if (!context?.branchFingerprint || editorHandoffController.state(run.runId, id)) return;
  const attempt = editorHandoffController.start({ runId: run.runId, id, handoff }, editorHandoffView(before));
  if (!attempt) return;
  const pending = { id, runId: run.runId, ru };
  useBranchQuestion.setState({ pending });
  const current = () => {
    const state = editor.getState();
    return useBranchQuestion.getState().pending === pending && state.agentRun?.runId === run.runId
      && state.generateActivity?.runtimeAgentRun?.runId === run.runId && state.agentRun.status === "succeeded"
      && !state.agentStartPending && !state.activeAgentRunId && !state.pendingChangeSet
      && state.executionSettings === before.executionSettings && state.workspace.activePanel === before.workspace.activePanel
      && attempt.matchesOrigin(editorHandoffView(state)) && !fileImportContextError(context, state.project, state.workspace, "review");
  };
  try {
    const query = new URLSearchParams({ projectId: context.projectId, vdtId: context.vdtId });
    const response = await fetch(`/api/data/discovery/runs/${encodeURIComponent(comparison.runId)}?${query}`,
      { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const { snapshot, ok } = await response.json() as { snapshot?: BranchSnapshot; ok: boolean };
    if (!current()) { attempt.cancel(); return; }
    if (!response.ok || !ok || !snapshot || snapshot.runId !== comparison.runId || snapshot.fileBranch?.id !== comparison.reviewId
      || snapshot.workspaceProjectId !== context.projectId || snapshot.vdtId !== context.vdtId || snapshot.projectId !== context.graphProjectId
      || snapshot.datasetId !== suggestion.mapping.datasetId || snapshot.file.contentHash !== suggestion.contentHash
      || snapshot.fileBranch.targetName !== comparison.targetName || snapshot.fileBranch.issues.length) throw new Error();
    askFileBranch(snapshot, context, attempt, { ru });
  } catch {
    attempt.cancel();
  } finally {
    if (useBranchQuestion.getState().pending === pending) useBranchQuestion.setState({ pending: undefined });
  }
}

export function watchChatComparisons() {
  return editor.subscribe((state, previous) => {
    const run = state.agentRun;
    if (run?.status === "succeeded" && previous.activeAgentRunId === run.runId && !state.activeAgentRunId
      && state.generateActivity?.runtimeAgentRun === run && !previous.generateActivity?.cancelRequested) {
      void openChatComparison(run, state);
    }
  });
}
