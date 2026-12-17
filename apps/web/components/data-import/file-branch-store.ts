import { create } from "zustand";
import { kpiCanonicalJson, type VdtProject } from "@vdt-studio/vdt-core";
import { useVdtStudioStore, type VdtStudioState } from "@/components/vdt/vdt-store";
import { editorHandoffView, type EditorHandoffAttempt } from "@/lib/editor-handoff-controller";
import { readBranchAnswer, suggestedFillMatches, type BranchDecision, type BranchSnapshot, type FileBranchReview } from "@/lib/file-branch-review";
import { smartKpiBlockedReason } from "@/lib/smart-kpi-transaction";
import { runtimeCasFromState, workspaceDraftBase, type StoredProjectSummary, type StoredVdtRevisionRecord, type VdtRevisionHeadV2 } from "@/lib/vdt-storage-client";
import { fileImportContextError, type FileImportTargetContext } from "./import-context";

interface Question {
  review: FileBranchReview;
  snapshot: BranchSnapshot;
  context: FileImportTargetContext;
  handoff?: EditorHandoffAttempt | undefined;
  fromChat?: boolean;
  reply?: string | undefined;
  chat: string;
  generation: number;
  settings: VdtStudioState["executionSettings"];
  matches: Record<string, string>;
  filling: boolean;
  savedAction?: BranchDecision;
  phase: "asking" | "saving" | "saved" | "stale" | "cancelling" | "cancel_failed" | "cancelled";
  message?: string | undefined;
  ru: boolean;
  runId: string;
}

export const useBranchQuestion = create<{ question?: Question | undefined; pending?: { id: string; runId: string; ru: boolean } | undefined }>(() => ({}));
const editor = useVdtStudioStore;
let stopWatching: (() => void) | undefined;

function chatKey(state: VdtStudioState) {
  return JSON.stringify([state.workspace.activeProjectId, state.workspace.activeVdtId, state.workspace.activePanel,
    state.agentRun?.request.conversationId, state.agentRun?.runId, state.generateActivity?.runId]);
}

function valid(question: Question, state: VdtStudioState) {
  return chatKey(state) === question.chat && state.projectRevision === question.generation
    && state.executionSettings === question.settings
    && state.workspace.draftRevisionBase && kpiCanonicalJson(question.review.base) === kpiCanonicalJson(state.workspace.draftRevisionBase)
    && !fileImportContextError(question.context, state.project, state.workspace, "review")
    && (!question.handoff || question.handoff.matchesOrigin(editorHandoffView(state)));
}

export function clearBranchQuestion() {
  const question = useBranchQuestion.getState().question;
  if (question?.phase === "saving") return false;
  stopWatching?.();
  stopWatching = undefined;
  if (question?.phase !== "saved") question?.handoff?.cancel();
  useBranchQuestion.setState({ question: undefined });
  return true;
}

export function askFileBranch(snapshot: BranchSnapshot, context: FileImportTargetContext, handoff?: EditorHandoffAttempt, chat?: { ru: boolean }) {
  const state = editor.getState();
  const review = snapshot.fileBranch;
  if (!review || review.targetNodeId !== context.targetNodeId || !snapshot.incomingKpi?.options.confirmed
    || snapshot.validationResults.some(item => item.status === "error") || snapshot.status !== "waiting_review"
    || !snapshot.incomingKpi.coverage.complete || snapshot.incomingKpi.questions.length
    || snapshot.incomingKpi.blockingReasons.length || !context.branchFingerprint || state.pendingChangeSet) {
    throw new Error("Confirm the current mapping and finish any earlier preview first.");
  }
  const question: Question = { review, snapshot, context, handoff, chat: chatKey(state), generation: state.projectRevision,
    settings: state.executionSettings, matches: suggestedFillMatches(review), filling: false, phase: "asking",
    fromChat: !!chat, ru: chat?.ru ?? /[а-яё]/iu.test([review.targetName, snapshot.file.fileName, ...review.proposed.flatMap(item => item.path)].join(" ")),
    runId: `file_branch_${review.id}` };
  if (!valid(question, state) || !clearBranchQuestion()) throw new Error("This review is no longer current. Compare the branch again.");
  useBranchQuestion.setState({ question });
  stopWatching = editor.subscribe(current => {
    const pending = useBranchQuestion.getState().question;
    if (!pending || pending.phase === "saving") return;
    if (chatKey(current) !== pending.chat) { clearBranchQuestion(); return; }
    if (pending.phase === "asking" && (!valid(pending, current) || current.agentStartPending || current.activeAgentRunId)) {
      updateQuestion(pending, { phase: "stale", message: "The VDT or model changed. Compare the branch again." });
      pending.handoff?.cancel();
    }
  });
  state.setUiPreference("leftPanelCollapsed", false);
}

export function updateQuestion(question: Question, fields: Partial<Question>) {
  if (question !== useBranchQuestion.getState().question) return;
  useBranchQuestion.setState({ question: { ...question, ...fields } });
}

export function submitFileBranchReply(text: string) {
  const question = useBranchQuestion.getState().question;
  if (!question || question.chat !== chatKey(editor.getState()) || !text.trim()) return false;
  if (question.phase === "saving" || question.phase === "cancelling") return true;
  if (question.phase !== "asking") return false;
  const action = readBranchAnswer(text, question.filling || question.message ? "explicit-choice" : "replace-question");
  if (!action && question.filling) {
    updateQuestion(question, { message: question.ru
      ? "Чтобы сохранить сопоставление, напишите «обнови только значения». Для замены веток напишите «замени старые ветки»."
      : "Reply “update values only” to save these matches, or “replace old branches” to replace the breakdown." });
  } else if (!action) {
    updateQuestion(question, { message: question.ru
      ? "Уточните действие для этой ветки. Заменить, сохранить с нулём, заполнить значения или отменить?"
      : "Please choose replace, keep at zero, fill existing values or cancel." });
  } else if (action === "cancel") void cancelFileBranch(question, text.trim());
  else if (action === "fill" && !question.filling) {
    updateQuestion(question, { filling: true, message: question.ru ? "Проверьте сопоставление строк." : "Review the matches first." });
  } else void commitFileBranch(question, action, text.trim());
  return true;
}

export async function cancelFileBranch(question: Question, reply?: string) {
  if ((question.phase !== "asking" && question.phase !== "cancel_failed") || useBranchQuestion.getState().question !== question) return;
  const { context, review, snapshot, ru } = question;
  const pending = { ...question, reply, phase: "cancelling" as const, message: ru ? "Отмена…" : "Cancelling…" };
  useBranchQuestion.setState({ question: pending });
  question.handoff?.cancel();
  try {
    const response = await fetch(`/api/data/discovery/runs/${encodeURIComponent(snapshot.runId)}/cancel`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: context.projectId, vdtId: context.vdtId, reviewId: review.id })
    });
    const result = await response.json();
    if (!response.ok || !result.ok || result.reviewId !== review.id || result.status !== "cancelled") throw new Error();
    updateQuestion(pending, { phase: "cancelled", message: ru ? "Отменено. Дерево не изменено." : "Cancelled. The tree is unchanged." });
  } catch {
    updateQuestion(pending, { phase: "cancel_failed", message: ru
      ? "Не удалось подтвердить отмену. Повторите отмену или проверьте историю файла."
      : "Cancellation could not be confirmed. Retry or check the file history." });
  }
}

interface BranchResponse {
  ok: boolean;
  reviewId: string;
  action: BranchDecision;
  project: VdtProject;
  summary: StoredProjectSummary;
  revision: StoredVdtRevisionRecord;
  head: VdtRevisionHeadV2;
  error?: { message?: string };
}

export async function commitFileBranch(question: Question, action: BranchDecision, reply?: string) {
  const before = editor.getState();
  const { review, snapshot, context, matches } = question;
  if (question !== useBranchQuestion.getState().question || question.phase !== "asking") return;
  if (!valid(question, before)) {
    updateQuestion(question, { phase: "stale", message: "The draft changed. Compare it again." });
    return;
  }
  const blocked = smartKpiBlockedReason(before) ?? review.issues[0];
  if (blocked || before.workspace.pendingRevisionCommit || before.pendingChangeSet || before.activeAgentRunId || before.agentStartPending) {
    updateQuestion(question, { message: blocked ?? "Finish the current operation before saving this branch." });
    return;
  }
  const choices = Object.values(matches);
  if (action === "fill" && (!choices.length || new Set(choices).size !== choices.length)) {
    updateQuestion(question, { filling: true, message: question.ru ? "Каждому значению нужен отдельный KPI." : "Choose distinct inputs for the selected values." });
    return;
  }
  const origin = editorHandoffView(before);
  const { base } = review;
  const saving = { ...question, reply, phase: "saving" as const, message: undefined };
  useBranchQuestion.setState({ question: saving });
  editor.setState({ workspace: { ...before.workspace, isMutating: true, error: undefined } });
  try {
    const response = await fetch(`/api/data/discovery/runs/${encodeURIComponent(snapshot.runId)}/reconcile`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: context.projectId, vdtId: context.vdtId, project: before.project, base,
        decision: { action, reviewId: review.id, ...(action === "fill" ? { matches } : {}) } })
    });
    const result = await response.json() as BranchResponse;
    if (!response.ok || !result.ok) throw new Error(result.error?.message ?? "The branch could not be saved. Reopen the tree and compare again.");
    const { project, head, revision, summary } = result;
    if (result.action !== action || result.reviewId !== review.id || project.id !== before.project.id
      || summary.project.id !== base.projectId || head.projectId !== base.projectId || head.vdtId !== base.vdtId
      || head.pendingRevisionId !== null || !head.activeContentIdentity || head.activeRevisionId !== revision.id
      || revision.parentRevisionId !== base.expectedHead.activeRevisionId || revision.vdtId !== base.vdtId
      || head.commitGeneration !== base.expectedHead.commitGeneration + 1 || summary.runtimeState.writeState !== "enabled"
      || kpiCanonicalJson(runtimeCasFromState(summary.runtimeState)) !== kpiCanonicalJson(base.expectedRuntime)
      || !summary.vdts.some(item => item.vdt.id === head.vdtId && kpiCanonicalJson(item.head) === kpiCanonicalJson(head))) {
      throw new Error("The saved revision could not be verified. Reopen the saved tree to check it.");
    }
    const current = editor.getState();
    if (current.project !== before.project || !valid(question, current) || current.pendingChangeSet) {
      throw new Error("The file revision was saved. A newer editor state was preserved. Reopen the saved tree to compare.");
    }
    const afterBase = workspaceDraftBase(head, base.expectedRuntime);
    const projectRevision = current.projectRevision + 1;
    editor.setState({
      project, projectRevision, selectedNodeId: review.targetNodeId, selectedEdgeId: undefined, aiActionError: undefined,
      agentWorkspaceDraft: undefined, versionRestoreUndo: undefined, fileHandoffDraftReceipt: undefined,
      workspace: { ...current.workspace, isMutating: false, lastSavedAt: project.updatedAt, draftRevisionBase: afterBase,
        projectSummaries: [summary, ...current.workspace.projectSummaries.filter(item => item.project.id !== summary.project.id)] },
      agentCommandUndo: { runId: question.runId, status: "ready", after: project, afterBase, projectRevision,
        before: { project: before.project, selectedNodeId: before.selectedNodeId, activeScenarioId: before.activeScenarioId, base } }
    });
    question.handoff?.complete(origin, editorHandoffView(editor.getState()), {
      kind: "file", nodeId: review.targetNodeId, changeSetId: review.id, durability: "stored"
    });
    const outcome = action === "zero" ? (question.ru ? "Старые ветки сохранены с нулём" : "Previous branches kept at zero")
      : action === "fill" ? (question.ru ? "Обновлены выбранные значения" : "Selected values updated")
        : (question.ru ? "Ветки заменены" : "Branches replaced");
    updateQuestion(saving, { phase: "saved", savedAction: action, message: `${outcome} · ${review.targetName} · ${snapshot.file.fileName}` });
    void editor.getState().sendManualProjectChange({ kind: "project_replaced", summary: `${outcome} · ${review.targetName}` });
  } catch (error) {
    const current = editor.getState();
    if (current.workspace.activeVdtId === base.vdtId) editor.setState({ workspace: { ...current.workspace, isMutating: false } });
    updateQuestion(saving, { phase: "stale", message: error instanceof Error ? error.message : "Compare the branch again." });
    question.handoff?.cancel();
    if (chatKey(editor.getState()) !== question.chat) clearBranchQuestion();
  }
}
