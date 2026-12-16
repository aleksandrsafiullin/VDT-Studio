"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Activity, Check, CheckCircle2, ChevronDown, CircleAlert, CirclePause, Copy, Download, Loader2, RotateCcw, X } from "lucide-react";
import { clsx } from "clsx";
import { calculateGraph } from "@vdt-studio/vdt-core";
import { Button } from "@/components/ui/button";
import type { AgentAnswerPayload, AgentChatMessage, PublicAgentStatus, VdtAgentQuestion, VdtAgentRunSnapshot } from "@/lib/agent-client";
import { formatNumber } from "@/lib/format";
import { dialogueDestination, type DialogueDestination } from "@/lib/voice-dialogue";
import { questionMatches } from "@/lib/voice-confirmation";
import { useVdtStudioStore, type GenerateActivityState, type VdtStudioState } from "./vdt-store";
import { activeAgentStage, agentRevisionResult, checkAgentSave } from "./agent-activity-result";
import { AgentCommandUndo } from "./agent-command-undo";
import { MarkdownText } from "./markdown-text";
import { VdtTreeIcon } from "./vdt-tree-icon";
import styles from "./agent-chat.module.css";
import { answerSummaries, emptyQuestionDraft, questionForm, questionsFromActivity, toggleQuestionOption, type QuestionDraft } from "./agent-question-form";
import { EditorHandoffActions } from "./editor-handoff-actions";

export type AgentAnswerSubmission = Record<string, string | number | string[]> | AgentAnswerPayload[];

interface QuestionVoiceControl {
  target: Extract<DialogueDestination, { kind: "answer" }>;
  control: ReactNode;
  onManualAnswer: () => void;
}

type SubmitQuestionForm = (answers: AgentAnswerPayload[], drafts: QuestionDraft[]) => void;
type PendingMutationProposal = NonNullable<NonNullable<GenerateActivityState["runtimeAgentRun"]>["pendingMutationProposal"]>;
type GenericApprovalRequest = {
  title: string;
  message: string;
  selectedChangeIds?: string[] | undefined;
};

export function isWaitingForUser(
  activity: Pick<GenerateActivityState, "status" | "runtimeAgentRun">
): boolean {
  return activity.status === "needs_user_input"
    || activity.runtimeAgentRun?.status === "waiting_approval";
}

function isElapsedPaused(
  activity: Pick<GenerateActivityState, "status" | "runtimeAgentRun">
): boolean {
  return isWaitingForUser(activity) || activity.status === "recovery_required";
}

export function formatActiveElapsed(
  startedAt: string,
  completedAt: string | undefined,
  pausedMs: number,
  pauseStartedAt: number | null,
  now: number = Date.now()
): string {
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return "0:00";

  let end: number;
  if (completedAt) {
    end = Date.parse(completedAt);
  } else if (pauseStartedAt !== null) {
    end = pauseStartedAt;
  } else {
    end = now;
  }
  if (!Number.isFinite(end)) return "0:00";

  const totalSeconds = Math.max(0, Math.floor((end - start - pausedMs) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

type ElapsedTrackerState = {
  runId: string;
  pausedMs: number;
  pauseStartedAt: number | null;
};

function initElapsedTracker(
  runId: string,
  activity: Pick<GenerateActivityState, "status" | "runtimeAgentRun" | "updatedAt">,
  now = Date.now()
): ElapsedTrackerState {
  const state: ElapsedTrackerState = { runId, pausedMs: 0, pauseStartedAt: null };
  if (!isElapsedPaused(activity)) return state;
  const pauseStart = Date.parse(activity.updatedAt);
  state.pauseStartedAt = Number.isFinite(pauseStart) ? pauseStart : now;
  return state;
}

export function syncElapsedTracker(
  state: ElapsedTrackerState,
  activity: Pick<GenerateActivityState, "runId" | "status" | "runtimeAgentRun" | "updatedAt" | "startedAt" | "completedAt">,
  now = Date.now()
): { state: ElapsedTrackerState; elapsed: string } {
  let next = state.runId === activity.runId
    ? state
    : initElapsedTracker(activity.runId, activity, now);

  const waiting = isElapsedPaused(activity);
  if (waiting) {
    if (next.pauseStartedAt === null) {
      const pauseStart = Date.parse(activity.updatedAt);
      next = {
        ...next,
        pauseStartedAt: Number.isFinite(pauseStart) ? pauseStart : now
      };
    }
  } else if (next.pauseStartedAt !== null) {
    const completedAtMs = activity.completedAt ? Date.parse(activity.completedAt) : Number.NaN;
    const resumeAt = Number.isFinite(completedAtMs) ? Math.min(now, completedAtMs) : now;
    next = {
      ...next,
      pausedMs: next.pausedMs + (resumeAt - next.pauseStartedAt),
      pauseStartedAt: null
    };
  }

  return {
    state: next,
    elapsed: formatActiveElapsed(
      activity.startedAt,
      activity.completedAt,
      next.pausedMs,
      next.pauseStartedAt,
      now
    )
  };
}

function useActiveElapsed(activity: GenerateActivityState): string {
  const trackerRef = useRef<ElapsedTrackerState>(
    initElapsedTracker(activity.runId, activity)
  );

  const [elapsed, setElapsed] = useState(() => syncElapsedTracker(
    trackerRef.current,
    activity
  ).elapsed);

  useEffect(() => {
    const { state, elapsed: nextElapsed } = syncElapsedTracker(trackerRef.current, activity);
    trackerRef.current = state;
    setElapsed(nextElapsed);

    const waiting = isElapsedPaused(activity);
    const isActiveRunning = activity.status === "running" && !waiting && !activity.completedAt;
    if (!isActiveRunning) return undefined;

    const timer = window.setInterval(() => {
      const tick = syncElapsedTracker(trackerRef.current, activity);
      trackerRef.current = tick.state;
      setElapsed(tick.elapsed);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activity]);

  return elapsed;
}

function statusLabel(activity: GenerateActivityState) {
  if (activity.status === "ready" && activity.runtimeAgentRun?.finishOutcome?.outcome === "answer") return "Answer ready";
  if (activity.status === "ready") return activity.schemaId === "deepen-node-v1" ? "Patch ready" : "VDT ready";
  if (activity.status === "recovery_required") return "Recovery needed";
  if (activity.status === "error") return "Needs attention";
  if (activity.status === "cancelled") return "Cancelled";
  if (activity.cancelRequested) return "Cancelling";
  if (activity.runtimeAgentRun?.status === "waiting_approval") return "Needs approval";
  if (activity.status === "needs_user_input") return "Needs input";
  return "Running";
}

function formatMetadata(value: unknown) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function technicalRows(activity: GenerateActivityState): Array<[string, string | undefined]> {
  return [
    ["Backend", activity.backendId],
    ["Provider", activity.providerId],
    ["Schema", activity.schemaId],
    ["Request", activity.requestId],
    ["Agent run", activity.agentRun?.runId],
    ["Agent status", activity.agentRun?.status],
    ["Agent phase", activity.agentRun?.phase],
    ["App mode", activity.appMode],
    ["Model", activity.model],
    ["Output", activity.outputBytes ? `${activity.outputBytes.toLocaleString()} bytes` : undefined],
    ["Schema valid", activity.schemaValid === undefined ? undefined : activity.schemaValid ? "yes" : "no"],
    ["Repair", activity.repairAttempted ? (activity.repairSucceeded ? "succeeded" : "attempted") : undefined],
    ["Timeout", activity.timeoutMs ? `${Math.round(activity.timeoutMs / 1000)}s` : undefined]
  ];
}

function mutationCounts(proposal: PendingMutationProposal) {
  const additions = proposal.changeSet.additions.length;
  const updates = proposal.changeSet.updates.length;
  const deletions = proposal.changeSet.deletions.length;
  const edges = proposal.changeSet.edgeChanges.length;
  return [
    additions ? `${additions} add${additions === 1 ? "" : "s"}` : undefined,
    updates ? `${updates} update${updates === 1 ? "" : "s"}` : undefined,
    deletions ? `${deletions} delete${deletions === 1 ? "" : "s"}` : undefined,
    edges ? `${edges} edge change${edges === 1 ? "" : "s"}` : undefined
  ].filter((entry): entry is string => Boolean(entry));
}

function mutationChangeLabels(proposal: PendingMutationProposal): string[] {
  return [
    ...proposal.changeSet.additions.map((entry) => `Add ${entry.name} under ${entry.parentNodeId}`),
    ...proposal.changeSet.updates.map((entry) => `Update ${entry.nodeId}`),
    ...proposal.changeSet.deletions.map((entry) => `Delete ${entry.nodeId}`),
    ...proposal.changeSet.edgeChanges.map((entry) => `${entry.action === "add" ? "Add" : entry.action === "remove" ? "Delete" : "Update"} edge ${entry.id}`)
  ].slice(0, 6);
}

function questionFormSignature(questions: VdtAgentQuestion[] | undefined): string | undefined {
  return JSON.stringify(questions?.map(({ answerKind, expectedAnswerType, freeTextAllowed, placeholder, ...question }) => {
    const kind = answerKind ?? expectedAnswerType ?? "text";
    const plainText = kind === "text" && !question.fields?.length && !question.options?.length;
    // The legacy user.ask message fills in these defaults before the Supervisor publishes the same question.
    return {
      ...question,
      answerKind: kind,
      freeTextAllowed: plainText ? freeTextAllowed ?? true : freeTextAllowed,
      placeholder: plainText && placeholder === "Add details or provide a custom answer..." ? undefined : placeholder
    };
  }), (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const entries = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(entries).sort().map(key => [key, entries[key]]));
  });
}

function fallbackChatMessages(activity: GenerateActivityState): AgentChatMessage[] {
  const messages: AgentChatMessage[] = [];
  const timestamp = activity.startedAt;
  const publicStatus = activity.publicStatus;
  if (publicStatus) {
    messages.push({
      id: `${activity.runId}:status`,
      runId: activity.runId,
      role: "assistant",
      kind: "status",
      text: publicStatus.message,
      status: publicStatus,
      createdAt: publicStatus.updatedAt
    });
  } else if (activity.message) {
    messages.push({
      id: `${activity.runId}:message`,
      runId: activity.runId,
      role: activity.status === "error" ? "system" : "assistant",
      kind: activity.status === "error" ? "retryable_error" : "status",
      text: activity.message,
      createdAt: timestamp
    });
  }

  const questions = questionsFromActivity(activity);
  if (activity.status === "needs_user_input" && questions.length > 0) {
    messages.push({
      id: `${activity.runId}:questions`,
      runId: activity.runId,
      role: "assistant",
      kind: "question",
      questions,
      createdAt: activity.updatedAt
    });
  }

  const finalReport = activity.finalReport ?? activity.agentRun?.finalReport;
  if (activity.status === "ready" && finalReport) {
    messages.push({
      id: `${activity.runId}:final`,
      runId: activity.runId,
      role: "assistant",
      kind: "final_report",
      text: finalReport,
      createdAt: activity.completedAt ?? activity.updatedAt
    });
  }

  return messages;
}

function MessageBubble({
  message,
  answerSummary,
  initialDrafts,
  canAnswer,
  cancelled,
  questionVoice,
  onAnswer
}: {
  message: AgentChatMessage;
  answerSummary: string | undefined;
  initialDrafts: QuestionDraft[] | undefined;
  canAnswer: boolean;
  cancelled: boolean;
  questionVoice: QuestionVoiceControl | undefined;
  onAnswer: SubmitQuestionForm;
}) {
  const isUser = message.role === "user";
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  useEffect(() => {
    if (!copied && !copyFailed) return;
    const timeout = window.setTimeout(() => { setCopied(false); setCopyFailed(false); }, 2000);
    return () => window.clearTimeout(timeout);
  }, [copied, copyFailed]);

  return (
    <article
      className={clsx(
        styles.message,
        isUser ? styles.userMessage : message.role === "system" ? styles.systemMessage : undefined
      )}
      data-testid={`agent-chat-message-${message.role}`}
      aria-label={isUser ? "Your message" : message.kind === "retryable_error" ? "Needs attention" : "Agent response"}
    >
      {!isUser ? (
        <div className={styles.assistantHeader}>
          <span className={styles.assistantMark}><VdtTreeIcon size={12} /></span>
          <span>{message.kind === "retryable_error" ? "Needs attention" : message.role === "system" ? "Update" : "VDT Agent"}</span>
        </div>
      ) : null}
      {answerSummary ? <p data-testid="agent-answer-summary">{answerSummary}</p> : message.text ? (
        isUser ? <p>{message.text}</p> : <MarkdownText text={message.text} className={clsx(styles.messageBody)} />
      ) : null}
      {message.status && message.status.message !== message.text ? (
        <div className="mt-2 text-xs font-medium text-muted" data-testid="agent-public-status">
          {message.status.message}
        </div>
      ) : null}
      {message.questions && message.questions.length > 0 ? (
        <QuestionCard
          questions={message.questions}
          initialDrafts={initialDrafts}
          canSubmit={canAnswer}
          cancelled={cancelled}
          questionVoice={questionVoice}
          onAnswer={onAnswer}
        />
      ) : null}
      {!isUser && message.text && message.kind !== "retryable_error" ? (
        <div className={styles.messageActions}>
          <button
            type="button"
            className={styles.copyButton}
            aria-label={copied ? "Response copied" : copyFailed ? "Copy failed. Try again" : "Copy response"}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(message.text ?? "");
                setCopied(true);
              } catch {
                setCopyFailed(true);
              }
            }}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span role="status">{copied ? "Copied" : copyFailed ? "Try again" : "Copy"}</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

function ActivityStatusRow({
  status,
  saveLabel,
  activity,
  elapsed,
  showCancel,
  onCancel
}: {
  status: PublicAgentStatus | undefined;
  saveLabel?: "Changes saved" | "Save status unknown" | undefined;
  activity: GenerateActivityState;
  elapsed: string;
  showCancel: boolean;
  onCancel: () => void;
}) {
  const isWorking = activity.status === "running" && !isWaitingForUser(activity);
  const isWaiting = isWaitingForUser(activity);
  const isRecoverable = activity.status === "recovery_required";
  const isTerminal = activity.status === "ready" || activity.status === "error" || activity.status === "cancelled";
  if (!status && !isWorking && !isWaiting && !isRecoverable && !isTerminal) return null;
  const stage = activeAgentStage(activity, status);
  return (
    <div
      className={styles.statusRow}
      data-testid="agent-current-status"
    >
      <div className={styles.statusMain}>
      {saveLabel === "Changes saved" ? (
        <CheckCircle2 className={styles.statusIcon} aria-hidden="true" />
      ) : isWorking ? (
        <Loader2 className={clsx(styles.statusIcon, "animate-spin")} aria-hidden="true" />
      ) : isRecoverable ? (
        <RotateCcw className={clsx(styles.statusIcon, "!text-amber-600")} aria-hidden="true" />
      ) : activity.status === "error" ? (
        <CircleAlert className={clsx(styles.statusIcon, "!text-red-600")} aria-hidden="true" />
      ) : isWaiting || activity.status === "cancelled" ? (
        <CirclePause className={styles.statusIcon} aria-hidden="true" />
      ) : (
        <CheckCircle2 className={styles.statusIcon} aria-hidden="true" />
      )}
        <span className={styles.statusLabel}>{saveLabel ?? stage ?? statusLabel(activity)}</span>
        <span className={styles.elapsed} data-testid="generate-activity-elapsed">{elapsed}</span>
      </div>
      {showCancel && (isWorking || isWaiting || isRecoverable) ? (
        <Button
          size="sm"
          variant="ghost"
          icon={<X className="h-3.5 w-3.5" />}
          className={styles.cancelButton}
          disabled={!activity.canCancel || activity.cancelRequested}
          onClick={onCancel}
          data-testid="cancel-generate"
        >
          {activity.cancelRequested ? "Cancelling" : isRecoverable ? "End interrupted run" : "Cancel run"}
        </Button>
      ) : null}
      {!stage && status?.message && !activity.cancelRequested && activity.status !== "cancelled" && (activity.status !== "ready" || status.phase === "ready") ? (
        <p className={styles.statusNote}>{status.message}</p>
      ) : null}
    </div>
  );
}

type SavedResult = Extract<ReturnType<typeof agentRevisionResult>, { kind: "saved" }>;

function displayedRevision(state: VdtStudioState, runId: string, result: SavedResult) {
  const { workspace } = state;
  const base = workspace.draftRevisionBase;
  const { head, runtime } = result;
  return state.generateActivity?.runId === runId && workspace.activeProjectId === head.projectId
    && workspace.activeVdtId === head.vdtId && base?.projectId === head.projectId && base.vdtId === head.vdtId
    && base.expectedHead.activeRevisionId === head.activeRevisionId
    && base.expectedHead.activeContentIdentity?.hash === head.activeContentIdentity?.hash
    && base.expectedHead.activeContentIdentity?.scheme === head.activeContentIdentity?.scheme
    && base.expectedHead.commitGeneration === head.commitGeneration
    && base.expectedRuntime.runtimeGeneration === runtime.runtimeGeneration
    && base.expectedRuntime.generationVersion === runtime.generationVersion
    && !workspace.isLoading && !workspace.isMutating && !workspace.pendingRevisionCommit;
}

function SavedRevisionPreview({ result }: { result: SavedResult }) {
  const [open, setOpen] = useState(false);
  const { project, head } = result;
  const calculation = useMemo(() => open ? calculateGraph(project) : undefined, [open, project]);
  return <details onToggle={event => setOpen(event.currentTarget.open)} data-testid="agent-view-saved-revision">
    <summary className="cursor-pointer font-medium underline underline-offset-2">View saved revision {head.commitGeneration}</summary>
    {calculation && <div className="mt-2 space-y-1 [overflow-wrap:anywhere]">
      <p className="font-medium">{project.name} · Read only</p>
      {project.graph.nodes.map(node => {
        const value = calculation.values[node.id];
        return <div key={node.id}>
          <strong>{node.name}</strong>{" "}
          {value !== undefined && Number.isFinite(value) ? formatNumber(value, { maximumSignificantDigits: 15 }) : "Not set"} {node.unit}
          {node.formula && <p className="text-muted">{node.formula}</p>}
        </div>;
      })}
    </div>}
  </details>;
}

function useRevisionCheck(activity: GenerateActivityState) {
  const original = activity.runtimeAgentRun?.runId === activity.runId ? activity.runtimeAgentRun : undefined;
  const [check, setCheck] = useState<{ source: VdtAgentRunSnapshot; pending: boolean; snapshot?: VdtAgentRunSnapshot | undefined }>();
  const scoped = check?.source === original ? check : undefined;
  const run = scoped?.snapshot ?? original;
  const result = useMemo(() => run && agentRevisionResult(run), [run]);
  // A completed run can still leave a newer local edit on the canvas.
  // Keep that editor warning visible alongside the saved revision.
  const interrupted = (activity.status === "error" && original?.status !== "succeeded")
    || activity.status === "recovery_required" || activity.status === "cancelled";
  const missingComment = interrupted && result?.kind === "saved" && result.missingComment;
  const unknown = interrupted && !!result && (result.kind === "unconfirmed" || (result.kind === "unchanged"
    && run?.status !== "failed" && run?.status !== "cancelled" && run?.status !== "recovery_required"));
  const inspect = async () => {
    if (!original || scoped?.pending) return;
    const pending = { source: original, pending: true };
    setCheck(pending);
    const snapshot = await checkAgentSave(original).catch(() => undefined);
    setCheck(current => current === pending ? { source: original, pending: false, snapshot } : current);
  };
  return { run, result, interrupted, missingComment, unknown, inspect, check: scoped };
}

function ActivityRevision({ runId, revision }: { runId: string; revision: ReturnType<typeof useRevisionCheck> }) {
  const { result, run, interrupted, missingComment, unknown, inspect, check } = revision;
  const current = useVdtStudioStore(state => result?.kind === "saved" && displayedRevision(state, runId, result)
    ? state.project : undefined);
  const nodeNames = useMemo(() => current && new Map(current.graph.nodes.map(node => [node.id, node.name])), [current]);
  if (!result) return null;
  if (result.kind !== "saved") {
    if (!interrupted) return null;
    return <div className="space-y-1 text-xs leading-5 text-muted" data-testid="agent-save-status">
      {unknown ? <>
        <p>Saving could not be confirmed. Check the saved tree before sending the request again.</p>
        <Button size="sm" disabled={check?.pending} onClick={inspect} data-testid="agent-check-save">
          {check?.pending ? "Checking save…" : "Check save"}
        </Button>
        {check && !check.pending && <p role="status">No matching saved revision was confirmed. Your request was not sent again.</p>}
      </> : <p>The saved tree is unchanged.</p>}
    </div>;
  }

  function row(change: SavedResult["changes"][number]) {
    const present = !change.removed && nodeNames?.get(change.id) === change.name;
    const inspect = () => {
      const state = useVdtStudioStore.getState();
      if (result?.kind !== "saved" || state.project !== current || !displayedRevision(state, runId, result)) return;
      state.selectNode(change.id);
      useVdtStudioStore.setState({ selectedPanelTab: "properties" });
      if (state.ui.rightPanelCollapsed) state.toggleRightPanel();
    };
    return <p className="[overflow-wrap:anywhere]" key={change.id}>
      {present ? <button type="button" data-node-id={change.id} className="text-left font-medium underline underline-offset-2"
        onClick={inspect} aria-label={`Show ${change.name} in the inspector`}>{change.name}</button>
        : <span className="font-medium">{change.name}</span>}{" "}
      <span className="tabular-nums">{change.detail}</span>
    </p>;
  }
  return (
    <section aria-label="Saved changes" className={clsx(styles.actionCard, "space-y-1.5 border border-line p-3 text-xs leading-5 text-ink")}
      data-testid="agent-saved-changes">
      <h3 className="flex items-center gap-1.5 font-semibold">
        <CheckCircle2 aria-hidden="true" size={14} />Saved revision {result.head.commitGeneration}
      </h3>
      {missingComment && <p role="status" data-testid="agent-missing-final">
        Changes saved. The final comment was not received. You do not need to send the request again.
      </p>}
      {result.changes.slice(0, 3).map(row)}
      {result.changes.length > 3 && <details>
        <summary className="cursor-pointer text-muted">Show {result.changes.length - 3} more</summary>
        {result.changes.slice(3).map(row)}
      </details>}
      {result.effect && <div className="border-t border-line pt-1.5" data-testid="agent-baseline-effect">
        <span className="text-muted">Recalculated baseline</span>
        {row(result.effect)}
      </div>}
      {interrupted && <SavedRevisionPreview key={result.head.activeRevisionId} result={result} />}
      {!missingComment && (run?.status === "failed" || run?.status === "cancelled" || run?.status === "recovery_required")
        && <p role="status" data-testid="agent-saved-interrupted">
          Changes saved. Work was interrupted. Review the saved revision and request only the remaining work.
        </p>}
      {interrupted && (run?.status === "running" || run?.status === "queued") && <>
        <p>The request may still be running. Check its status before sending another request.</p>
        <Button size="sm" disabled={check?.pending} onClick={inspect} data-testid="agent-check-save">
          {check?.pending ? "Checking save…" : "Check save"}
        </Button>
        {check && !check.pending && !check.snapshot && <p role="status">The latest status could not be checked.</p>}
      </>}
      {check?.snapshot?.status === "succeeded" && check.snapshot.finalReport && <MarkdownText text={check.snapshot.finalReport} />}
    </section>
  );
}

function QuestionCard({
  questions,
  initialDrafts,
  canSubmit,
  cancelled,
  questionVoice,
  onAnswer
}: {
  questions: VdtAgentQuestion[];
  initialDrafts: QuestionDraft[] | undefined;
  canSubmit: boolean;
  cancelled: boolean;
  questionVoice: QuestionVoiceControl | undefined;
  onAnswer: SubmitQuestionForm;
}) {
  const [drafts, setDrafts] = useState(() => initialDrafts ?? questions.map(emptyQuestionDraft));
  const forms = questions.map((question, index) => questionForm(question, drafts[index] ?? emptyQuestionDraft()));
  const canContinue = canSubmit && forms.every(form => form.valid);
  function updateDraft(index: number, next: QuestionDraft) {
    questionVoice?.onManualAnswer();
    setDrafts(current => current.map((draft, i) => i === index ? next : draft));
  }

  return (
    <form
      className={clsx("mt-3 space-y-3 border border-stone-200 bg-white/80 px-3 py-3", styles.actionCard)}
      data-testid="generate-questions"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canContinue) return;
        questionVoice?.onManualAnswer();
        onAnswer(forms.filter(form => !form.skipped).map(form => form.payload), drafts);
      }}
    >
      <div className="text-sm font-semibold text-ink">Questions</div>
      {questions.map((question, index) => {
        const draft = drafts[index] ?? emptyQuestionDraft();
        const { options, inputs, showText, textRequired, skipped } = forms[index]!;
        const multi = (question.answerKind ?? question.expectedAnswerType) === "multi_choice";
        return (
          <fieldset key={question.id} className="min-w-0 space-y-2 text-sm text-ink">
            <legend className="font-medium">
              {question.question}
              <span className="ml-1 text-xs font-normal text-muted">{question.required ? "Required" : "Optional"}</span>
            </legend>
            {question.reason ? <div className="text-xs leading-5 text-muted">{question.reason}</div> : null}
            {questionVoice?.target.questionId === question.id ? questionVoice.control : null}
            {options.map(option => (
              <label key={option.id} className="flex items-start gap-2 rounded-md border border-line bg-white px-2 py-2">
                <input
                  className="mt-1"
                  type={multi ? "checkbox" : "radio"}
                  name={question.id}
                  value={option.value}
                  checked={draft.selected.includes(option.id)}
                  disabled={!canSubmit}
                  onChange={() => updateDraft(index, toggleQuestionOption(question, draft, option.id))}
                  data-testid={`agent-answer-option-${question.id}-${option.id}`}
                />
                <span>{option.label}</span>
              </label>
            ))}
            {inputs.map(field => (
              <label key={field.id} className="block text-xs font-medium text-graphite">
                {field.label}{field.unit ? <span className="font-normal text-muted"> ({field.unit})</span> : null}
                <span className="ml-1 font-normal text-muted">
                  {field.required ? question.required ? "Required" : "Required if answered" : "Optional"}
                </span>
                <input
                  className="mt-1 w-full rounded-md border border-line bg-white px-2 py-1.5 text-sm text-ink"
                  type="text"
                  inputMode={field.kind === "number" ? "decimal" : undefined}
                  value={field.value}
                  required={field.required && !skipped}
                  aria-invalid={field.invalid || undefined}
                  placeholder={field.placeholder}
                  disabled={!canSubmit}
                  onChange={event => updateDraft(index, {
                    ...draft, fields: { ...draft.fields, [field.id]: event.target.value }
                  })}
                  data-testid={`agent-answer-field-${question.id}-${field.id}`}
                />
                {field.invalid ? <span className="text-red-700">Enter a number such as 2.7 or 2,7.</span> : null}
              </label>
            ))}
            {showText ? (
              <label className="block text-xs font-medium text-graphite">
                {textRequired ? "Details (required)" : options.length ? "Custom answer or additional context" : "Additional details"}
                <textarea
                  className="mt-1 w-full rounded-md border border-line bg-white px-3 py-2 text-sm text-ink outline-none focus:border-accent focus:ring-2 focus:ring-blue-100"
                  rows={2}
                  value={draft.freeText}
                  required={textRequired}
                  maxLength={2000}
                  disabled={!canSubmit}
                  onChange={event => updateDraft(index, { ...draft, freeText: event.target.value })}
                  data-testid={questions.length === 1 ? "agent-answer-freeform" : `agent-answer-freeform-${question.id}`}
                  placeholder={question.placeholder}
                />
              </label>
            ) : null}
          </fieldset>
        );
      })}
      <Button
        type="submit"
        size="sm"
        variant="primary"
        disabled={!canContinue}
        data-testid="continue-agent"
        data-voice-answer={questionVoice ? "true" : undefined}
      >
        {cancelled ? "Cancelled" : canSubmit ? "Send answer" : "Previous question"}
      </Button>
    </form>
  );
}

function MutationPreviewCard({
  proposal,
  canSubmit,
  onApproval
}: {
  proposal: PendingMutationProposal;
  canSubmit: boolean;
  onApproval: ((approved: boolean, selectedChangeIds?: string[] | undefined, proposalId?: string | undefined) => void) | undefined;
}) {
  const counts = mutationCounts(proposal);
  const labels = mutationChangeLabels(proposal);
  const validationLabel = proposal.validation.valid ? "Validation passed" : "Validation needs attention";
  return (
    <section
      className={clsx("border border-blue-200 bg-blue-50 px-3 py-3", styles.actionCard)}
      data-testid="mutation-preview"
      data-proposal-id={proposal.id}
      data-proposal-run={proposal.runId}
      data-proposal-revision={proposal.baseRevisionId}
    >
      <div className="text-sm font-semibold text-ink">{proposal.title}</div>
      <p className="mt-1 text-sm leading-5 text-graphite">{proposal.summary}</p>
      <div className="mt-2 flex flex-wrap gap-2 text-xs font-medium text-blue-800">
        {(counts.length > 0 ? counts : [proposal.changeSet.workspaceChange ? "1 workspace change" : "No graph changes"]).map((entry) => (
          <span key={entry} className="rounded border border-blue-200 bg-white px-2 py-1">{entry}</span>
        ))}
        <span className="rounded border border-blue-200 bg-white px-2 py-1">{validationLabel}</span>
      </div>
      {labels.length > 0 ? (
        <ul className="mt-3 space-y-1 text-xs leading-5 text-graphite">
          {labels.map((label) => (
            <li key={label} className="truncate">{label}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="primary"
          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          disabled={!canSubmit}
          onClick={() => onApproval?.(true, proposal.selectedChangeIds, proposal.id)}
          data-testid="approve-mutation"
        >
          Apply mutation
        </Button>
        <Button
          type="button"
          size="sm"
          variant="danger"
          icon={<X className="h-3.5 w-3.5" />}
          disabled={!canSubmit}
          onClick={() => onApproval?.(false, undefined, proposal.id)}
          data-testid="reject-mutation"
        >
          Reject
        </Button>
      </div>
    </section>
  );
}

function GenericApprovalCard({
  request,
  canSubmit,
  onApproval
}: {
  request: GenericApprovalRequest;
  canSubmit: boolean;
  onApproval: ((approved: boolean, selectedChangeIds?: string[] | undefined, proposalId?: string | undefined) => void) | undefined;
}) {
  return (
    <section
      className={clsx("border border-amber-200 bg-amber-50 px-3 py-3", styles.actionCard)}
      data-testid="generic-approval-request"
    >
      <div className="text-sm font-semibold text-ink">{request.title || "Approval requested"}</div>
      {request.message ? (
        <p className="mt-1 whitespace-pre-wrap text-sm leading-5 text-graphite">{request.message}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="primary"
          icon={<CheckCircle2 className="h-3.5 w-3.5" />}
          disabled={!canSubmit}
          onClick={() => onApproval?.(true, request.selectedChangeIds)}
          data-testid="approve-generic-approval"
        >
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="danger"
          icon={<X className="h-3.5 w-3.5" />}
          disabled={!canSubmit}
          onClick={() => onApproval?.(false)}
          data-testid="reject-generic-approval"
        >
          Reject
        </Button>
      </div>
    </section>
  );
}

function selectedChangeIdsFromMetadata(metadata: Record<string, unknown> | undefined): string[] | undefined {
  const value = metadata?.selectedChangeIds;
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  return ids.length > 0 ? ids : undefined;
}

function pendingGenericApprovalRequest(
  activity: GenerateActivityState,
  events: Array<{ type: string; title: string; message: string; metadata?: Record<string, unknown> | undefined }>
): GenericApprovalRequest | undefined {
  if (activity.runtimeAgentRun?.status !== "waiting_approval") return undefined;
  if (activity.runtimeAgentRun.pendingMutationProposal) return undefined;
  const runtimeEvents = activity.runtimeAgentRun.events ?? [];
  const planEvent = [...runtimeEvents, ...events]
    .reverse()
    .find((event) => event.type === "plan_proposed");
  if (planEvent) {
    return {
      title: planEvent.title,
      message: planEvent.message,
      selectedChangeIds: selectedChangeIdsFromMetadata(planEvent.metadata)
    };
  }
  const approvalMessage = [
    ...(activity.runtimeAgentRun.chatMessages ?? []),
    ...(activity.agentChatMessages ?? [])
  ]
    .reverse()
    .find((message) => message.role === "assistant" && message.kind === "assistant_message" && message.text?.trim());
  if (!approvalMessage?.text) return undefined;
  return {
    title: "Approval requested",
    message: approvalMessage.text
  };
}

// A tree's current Context can change after this request. Use the saved run
// decision only, never the live selector or provisional discovery candidates.
function RunSkillDecision({ run }: { run: VdtAgentRunSnapshot }) {
  const outcome = run.request?.skillResolution?.outcome;
  if (outcome === "no_applicable_skill") {
    const gap = run.events?.find(event => event.runId === run.runId && event.type === "skill_search"
      && event.metadata?.toolName === "skill.report_gap" && event.metadata.outcome === outcome);
    return <p className={styles.runSkill} data-testid="agent-skill-decision">
      <strong>No skill selected for this request.</strong>{gap?.message ? ` ${gap.message}` : null}
    </p>;
  }
  const skill = run.selectedSkills?.[0];
  if (outcome !== "selected" || !skill?.version || (skill.source !== "agent" && skill.source !== "user")) return null;
  return <p className={styles.runSkill} data-testid="agent-skill-decision">
    <strong>{skill.source === "user" ? "Your selected skill" : "Agent’s selected skill"} · {skill.title} · v{skill.version}</strong>
    {skill.reason ? ` ${skill.reason}` : null}
  </p>;
}

function workbookDownloads(run: GenerateActivityState["runtimeAgentRun"]) {
  return (run?.artifacts ?? []).flatMap((artifact) => {
    const data = artifact.payload;
    if (artifact.type !== "excel_workbook" || artifact.runId !== run?.runId || !data || typeof data !== "object") return [];
    const { downloadUrl, filename, revisionId } = data as Record<string, unknown>;
    if (typeof downloadUrl !== "string" ||
        !downloadUrl.startsWith(`/api/agent/runs/${encodeURIComponent(run.runId)}/excel-workbook?`) ||
        typeof filename !== "string" || typeof revisionId !== "string"
        || new URLSearchParams(downloadUrl.split("?")[1]).get("revisionId") !== revisionId
        || (run.request?.artifactIntent?.revisionId && run.request.artifactIntent.revisionId !== revisionId)) return [];
    return [{ id: artifact.id, downloadUrl, filename, revisionId }];
  });
}

export function GenerateActivityPanel({
  activity,
  onCancel,
  cancelInToolbar = false,
  questionVoice,
  onSavedCopy,
  onAnswer,
  onContinueRun,
  onApproval,
  diagnostics = false
}: {
  activity: GenerateActivityState;
  onCancel: () => void;
  cancelInToolbar?: boolean | undefined;
  questionVoice?: QuestionVoiceControl | undefined;
  onSavedCopy?: (() => void) | undefined;
  onAnswer?: (answers: AgentAnswerSubmission) => void;
  onContinueRun?: () => void;
  onApproval?: (approved: boolean, selectedChangeIds?: string[] | undefined, proposalId?: string | undefined) => void;
  diagnostics?: boolean | undefined;
}) {
  const elapsed = useActiveElapsed(activity);
  const revision = useRevisionCheck(activity);
  const confirmed = revision.interrupted && revision.result?.kind === "saved";
  const showSaveStatus = confirmed || revision.unknown;
  const workbooks = workbookDownloads(revision.run ?? activity.runtimeAgentRun);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const retryCardRef = useRef<HTMLDivElement>(null);
  // The optimistic running state unmounts the active card before delivery is acknowledged.
  const [submitted, setSubmitted] = useState<{ key: string; drafts: QuestionDraft[] }>();

  const retryCode = showSaveStatus ? undefined : activity.retryableError?.code;
  useEffect(() => {
    if (!retryCode) return;
    retryCardRef.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [
    activity.runId,
    retryCode,
    activity.retryableError?.createdAt
  ]);

  const events = useMemo(() => activity.agentEvents ?? activity.agentRun?.events ?? [], [activity.agentEvents, activity.agentRun]);
  const selectedSkills = activity.selectedSkills ?? activity.agentRun?.selectedSkills ?? [];
  const messages = activity.agentChatMessages && activity.agentChatMessages.length > 0
    ? activity.agentChatMessages
    : fallbackChatMessages(activity);
  const pendingMutation = activity.runtimeAgentRun?.pendingMutationProposal;
  const visibleMessages = messages.filter(message => message.kind !== "status"
    && !(showSaveStatus && message.runId === activity.runId && message.kind === "retryable_error"));
  const runtime = activity.runtimeAgentRun;
  const questionEvents = (runtime?.events ?? []).filter(event => event.runId === activity.runId
    && (event.type === "clarifying_questions" || event.type === "user_answer_received"));
  const questionEvent = questionEvents.slice().reverse().find(event => event.type === "clarifying_questions");
  const previousQuestionEvents = questionEvent ? questionEvents.slice(0, questionEvents.indexOf(questionEvent)) : [];
  const precedingEvent = previousQuestionEvents.at(-1);
  const previousOccurrence = previousQuestionEvents.slice().reverse().find(event => event.type === "user_answer_received"
    || typeof event.metadata?.questionSetId === "string");
  const awaitingAnswer = activity.status === "needs_user_input" && (!runtime || runtime.status === "needs_user_input");
  const latestInteraction = awaitingAnswer ? visibleMessages.slice().reverse().find(message => message.runId === activity.runId
    && ((message.role === "assistant" && message.kind === "question") || (message.role === "user" && message.kind === "answer"))) : undefined;
  const latestQuestion = latestInteraction?.kind === "question" ? latestInteraction : undefined;
  const pendingQuestions = awaitingAnswer ? (runtime ? runtime.pendingQuestions : questionsFromActivity(activity)) : undefined;
  const pendingSignature = questionFormSignature(pendingQuestions);
  const questionSetId = questionEvent?.metadata?.questionSetId;
  // Keep the form mounted when its legacy event is followed by the canonical event for the same question.
  const questionAnchor = typeof questionSetId === "string" && precedingEvent?.type === "clarifying_questions"
    && precedingEvent.metadata?.questionSetId === undefined && questionFormSignature(precedingEvent.questions) === pendingSignature
    ? precedingEvent : questionEvent;
  const activeQuestionKey = `${activity.runId}:current-question:${questionAnchor?.id ?? latestQuestion?.id ?? ""}:${pendingSignature}`;
  let activeQuestion: AgentChatMessage | undefined;
  if (pendingQuestions?.length) {
    if (latestQuestion && questionFormSignature(latestQuestion.questions) === pendingSignature
      && (!previousOccurrence || Date.parse(latestQuestion.createdAt) > Date.parse(previousOccurrence.timestamp))) {
      activeQuestion = { ...latestQuestion, questions: pendingQuestions };
      visibleMessages[visibleMessages.indexOf(latestQuestion)] = activeQuestion;
    } else {
      activeQuestion = { id: activeQuestionKey, runId: activity.runId,
        role: "assistant", kind: "question", questions: pendingQuestions, createdAt: activity.updatedAt };
      visibleMessages.push(activeQuestion);
    }
  }
  const summaries = useMemo(() => answerSummaries(messages), [messages]);
  const submitAnswers: SubmitQuestionForm = (answers, drafts) => {
    setSubmitted({ key: activeQuestionKey, drafts });
    onAnswer?.(answers);
  };
  const destination = questionVoice && awaitingAnswer ? dialogueDestination({ runId: activity.runId,
    status: "needs_user_input",
    projectId: runtime?.request?.workspace?.projectId, vdtId: runtime?.request?.workspace?.vdtId,
    questionSetId: typeof questionSetId === "string" ? questionSetId : undefined,
    questionEventId: questionEvent?.id, questions: pendingQuestions
  }) : undefined;
  const currentVoice = questionVoice && destination?.kind === "answer" && questionMatches(questionVoice.target, destination) ? questionVoice : undefined;
  const cancelInRetryCard = activity.retryableError !== undefined && activity.status === "needs_user_input";
  const transcriptStatus = [...messages].reverse().find(message => message.kind === "status"
    && (!runtime || message.runId === activity.runId))?.status;
  // A previous transcript status must not hide local delivery progress or an error.
  const publicStatus = activity.publicStatus && (!transcriptStatus
    || Date.parse(activity.publicStatus.updatedAt) >= Date.parse(transcriptStatus.updatedAt))
    ? activity.publicStatus : transcriptStatus;
  const resolvedPublicStatus = activity.status === "error" && activity.message
    ? {
        phase: "retryable_error" as const,
        message: activity.message,
        updatedAt: activity.updatedAt
      }
    : publicStatus;
  const pendingGenericApproval = pendingMutation
    ? undefined
    : pendingGenericApprovalRequest(activity, events);

  return (
    <section
      className="space-y-3"
      data-testid="generate-activity-panel"
      aria-live="polite"
    >
      <div className={styles.thread} data-testid="agent-chat-thread">
        {visibleMessages.map((message) => (
          <MessageBubble
            key={message === activeQuestion ? activeQuestionKey : message.id}
            message={message}
            answerSummary={summaries.get(message)}
            initialDrafts={message === activeQuestion && submitted?.key === activeQuestionKey ? submitted.drafts : undefined}
            canAnswer={message === activeQuestion}
            cancelled={activity.status === "cancelled"}
            questionVoice={message === activeQuestion ? currentVoice : undefined}
            onAnswer={submitAnswers}
          />
        ))}
        {runtime?.runId === activity.runId && <RunSkillDecision run={runtime} />}
      </div>

      {workbooks.map((workbook) => (
        <div key={workbook.id} data-testid="agent-excel-workbook">
          <a className="inline-flex items-center gap-2 text-sm font-medium underline" href={workbook.downloadUrl} download={workbook.filename}>
            <Download size={14} aria-hidden="true" />
            Download {workbook.filename}
          </a>
          <p className="text-xs text-graphite">Saved revision {workbook.revisionId}</p>
        </div>
      ))}
      {revision.interrupted && revision.run?.request?.artifactIntent?.kind === "excel_workbook" && !workbooks.length &&
        <p data-testid="agent-workbook-unconfirmed" className="text-xs text-muted">Excel workbook delivery could not be confirmed.</p>}
      <EditorHandoffActions run={activity.runtimeAgentRun} />

      <ActivityStatusRow
        status={showSaveStatus ? undefined : resolvedPublicStatus}
        saveLabel={confirmed ? "Changes saved" : revision.unknown ? "Save status unknown" : undefined}
        activity={activity}
        elapsed={elapsed}
        showCancel={!cancelInToolbar && !cancelInRetryCard}
        onCancel={onCancel}
      />
      <ActivityRevision runId={activity.runId} revision={revision} />
      <AgentCommandUndo runId={activity.runId} />

      {activity.status === "recovery_required" && onSavedCopy ? (
        <div>
          <Button size="sm" variant="ghost" onClick={onSavedCopy}>Continue from saved copy</Button>
          {activity.savedCopyOutcome
            ? <p className="mt-1 text-sm font-medium" role="status" data-testid="saved-copy-outcome">{activity.savedCopyOutcome}</p>
            : <p className="text-xs">Copies the saved graph and links its retained sources. The original run and history stay in the original VDT.</p>}
        </div>
      ) : null}

      {events.length > 0 ? (
        <details className={styles.workLog} data-testid="agent-work-log">
          <summary className={styles.workSummary}>
            <Activity size={14} aria-hidden="true" />
            <span>Work log <span className="ml-1 opacity-70">{events.length}</span></span>
            <ChevronDown size={12} className={styles.disclosureChevron} aria-hidden="true" />
          </summary>
          <div className={styles.workEvents}>
            {events.slice(-12).map((event) => (
              <article key={event.id} className={styles.workEvent}>
                <h4>{event.title}</h4>
                {event.message ? <p>{event.message}</p> : null}
              </article>
            ))}
          </div>
        </details>
      ) : null}

      {pendingMutation ? (
        <MutationPreviewCard
          proposal={pendingMutation}
          canSubmit={activity.runtimeAgentRun?.status === "waiting_approval" && Boolean(onApproval)}
          onApproval={onApproval}
        />
      ) : null}

      {pendingGenericApproval ? (
        <GenericApprovalCard
          request={pendingGenericApproval}
          canSubmit={activity.runtimeAgentRun?.status === "waiting_approval" && Boolean(onApproval)}
          onApproval={onApproval}
        />
      ) : null}

      {showSaveStatus ? (
        (activity.retryableError?.message || activity.message) && <details className="text-xs text-muted">
          <summary className="cursor-pointer">Interruption details</summary>
          <p>{activity.retryableError?.message ?? activity.message}</p>
        </details>
      ) : activity.retryableError ? (
        <div
          ref={retryCardRef}
          className={clsx("sticky bottom-0 z-10 border border-amber-200 bg-amber-50 px-3 py-3 shadow-sm", styles.actionCard)}
          data-testid="agent-retryable-error"
        >
          <p className="text-sm leading-5 text-ink">{activity.retryableError.message}</p>
          {activity.status === "needs_user_input" ? (
            <div className="relative z-10 mt-3 flex flex-wrap gap-2">
              {activity.retryableError.code === "MAX_STEPS_EXCEEDED" ? (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<RotateCcw className="h-3.5 w-3.5" />}
                  disabled={!onContinueRun}
                  onClick={onContinueRun}
                  data-testid="continue-agent-run"
                >
                  Continue run
                </Button>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<RotateCcw className="h-3.5 w-3.5" />}
                    disabled={!onAnswer}
                    onClick={() => onAnswer?.({ retry: "retry_last_step" })}
                    data-testid="retry-agent"
                  >
                    Retry last step
                  </Button>
                  <Button
                    size="sm"
                    disabled={!onAnswer}
                    onClick={() => onAnswer?.({ continue: "smaller_step" })}
                    data-testid="continue-agent-smaller-step"
                  >
                    Smaller step
                  </Button>
                </>
              )}
              {!cancelInToolbar ? <Button
                size="sm"
                icon={<X className="h-3.5 w-3.5" />}
                disabled={activity.cancelRequested}
                onClick={onCancel}
                data-testid="cancel-generate"
              >
                {activity.cancelRequested ? "Cancelling" : "Cancel run"}
              </Button> : null}
            </div>
          ) : null}
        </div>
      ) : activity.status === "error" && activity.message ? (
        <div
          className={clsx("border border-red-200 bg-red-50 px-3 py-3", styles.actionCard)}
          data-testid="agent-hard-error"
        >
          <p className="text-sm leading-5 text-ink">{activity.message}</p>
        </div>
      ) : null}

      {diagnostics ? (
        <div className="space-y-2" data-testid="agent-debug-diagnostics">
          <details className="rounded-md border border-line bg-white px-3 py-2" data-testid="generate-agent-events">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-normal text-muted">
              Activity log ({events.length})
            </summary>
            <div className="mt-3 space-y-3">
              {events.length > 0 ? events.map((event) => (
                <article key={event.id} className="border-l border-line pl-3">
                  <div className="text-sm font-semibold text-ink">{event.title}</div>
                  <p className="mt-1 text-sm leading-6 text-graphite">{event.message}</p>
                  {event.metadata ? (
                    <dl className="mt-2 grid gap-1 text-xs text-muted">
                      {Object.entries(event.metadata).slice(0, 4).map(([key, value]) => {
                        const formatted = formatMetadata(value);
                        return formatted ? (
                          <div key={key} className="flex gap-2">
                            <dt className="shrink-0 font-medium text-graphite">{key}</dt>
                            <dd className="min-w-0 truncate">{formatted}</dd>
                          </div>
                        ) : null;
                      })}
                    </dl>
                  ) : null}
                </article>
              )) : (
                <p className="text-sm leading-6 text-muted">Waiting for runtime events.</p>
              )}
            </div>
          </details>

          {selectedSkills.length > 0 ? (
            <details className="rounded-md border border-line bg-white px-3 py-2" data-testid="generate-selected-skills">
              <summary className="cursor-pointer text-xs font-semibold uppercase tracking-normal text-muted">
                Selected skills ({selectedSkills.length})
              </summary>
              <div className="mt-3 space-y-2">
                {selectedSkills.map((skill) => (
                  <div key={skill.id} className="text-sm leading-6 text-ink">
                    <span className="font-semibold">{skill.id}</span>
                    <span className="text-muted"> - {skill.reason}</span>
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          <div data-testid="generate-run-details">
            <button
              type="button"
              className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <ChevronDown
                className={clsx("h-3.5 w-3.5 transition-transform", detailsOpen ? "rotate-180" : undefined)}
                aria-hidden="true"
              />
              Run details
            </button>
            {detailsOpen ? (
              <dl className="mt-3 grid gap-2 text-xs text-muted">
                {technicalRows(activity).map(([label, value]) => value ? (
                  <div key={label} className="flex gap-2">
                    <dt className="w-24 shrink-0 font-medium text-graphite">{label}</dt>
                    <dd className="min-w-0 truncate">{value}</dd>
                  </div>
                ) : null)}
              </dl>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
