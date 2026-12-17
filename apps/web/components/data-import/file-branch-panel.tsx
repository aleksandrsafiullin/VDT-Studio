"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { canUndoAgentCommand, useVdtStudioStore } from "@/components/vdt/vdt-store";
import { compatibleFillTargets, type BranchRow, type FileBranchReview } from "@/lib/file-branch-review";
import { cancelFileBranch, clearBranchQuestion, commitFileBranch, submitFileBranchReply, updateQuestion, useBranchQuestion } from "./file-branch-store";

export { submitFileBranchReply } from "./file-branch-store";

function quantity(value?: number, unit?: string) {
  return value === undefined ? "—" : [new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 }).format(value), unit].filter(Boolean).join(" ");
}

function Breakdown({ rows, title, total }: { rows: BranchRow[]; title: string; total: string }) {
  return <div className="min-w-0 rounded-md border border-line bg-white p-2">
    <div className="flex justify-between gap-2 font-semibold"><span>{title}</span><span>{total}</span></div>
    <ul className="mt-1 max-h-40 overflow-y-auto">{rows.map(item => <li key={item.id} className="flex justify-between gap-2 py-0.5">
      <span className="min-w-0 break-words">{item.path.join(" → ")}{item.inactive ? " · 0" : ""}
        {item.formula ? <small className="block break-all text-muted">{item.formula}</small> : null}</span>
      <span className="shrink-0">{quantity(item.value, item.unit)}</span>
    </li>)}</ul>
  </div>;
}

export function BranchComparison({ review, ru }: { review: FileBranchReview; ru: boolean }) {
  return <section data-testid="file-branch-comparison" className="space-y-2 text-xs leading-5 text-ink">
    <Breakdown rows={review.existing} title={ru ? "Сейчас" : "Current"} total={quantity(review.currentValue, review.targetUnit)} />
    <Breakdown rows={review.proposed} title={ru ? "Из файла" : "From file"} total={quantity(review.proposedValue, review.proposed[0]?.unit)} />
    {review.consumers.length ? <p>{ru ? "Пересчитаются" : "Recalculated"} · {review.consumers.join(", ")}</p> : null}
    {review.affectedOverrides ? <p className="text-amber-800">{ru
      ? `При замене или обнулении будут сняты сценарные значения в ветке (${review.affectedOverrides}). При заполнении меняются только связанные с выбором значения.`
      : `Replace and zero clear ${review.affectedOverrides} scenario overrides here. Fill clears only affected overrides.`}</p> : null}
    {review.issues.map(message => <p role="alert" className="text-red-700" key={message}>{message}</p>)}
  </section>;
}

export function FileBranchPanel() {
  const question = useBranchQuestion(state => state.question);
  return question ? <FileBranchQuestion key={question.review.id} question={question} /> : null;
}

export function FileBranchQuestion({ question }: { question: NonNullable<ReturnType<typeof useBranchQuestion.getState>["question"]> }) {
  const canUndo = useVdtStudioStore(state => state.agentCommandUndo?.runId === question.runId && canUndoAgentCommand(state));
  const undo = useVdtStudioStore(state => state.undoAgentCommand);
  const undone = useVdtStudioStore(state => state.agentCommandUndo?.runId === question.runId && state.agentCommandUndo?.status === "undone");
  const [answer, setAnswer] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.scrollIntoView?.({ block: "nearest" }); }, [question.phase, question.message]);
  const { review, ru, snapshot, phase, matches, filling } = question;
  const mapping = snapshot.incomingKpi!;
  const period = mapping.options.period;
  const saving = phase === "saving";
  const choose = (action: "zero" | "replace" | "fill") => void commitFileBranch(question, action);
  return <div ref={panel} className="mx-2 my-3 min-w-0 space-y-2 rounded-lg border border-line bg-slate-50 p-3 text-xs leading-5 text-ink"
    data-testid="file-branch-question" aria-live="polite">
    {phase === "asking" || saving ? <>
      {question.fromChat ? <h3 className="font-semibold break-words">{review.targetName} · {snapshot.file.fileName}</h3> :
      <h3 className="font-semibold">{ru
        ? `Удалить существующие ветки «${review.targetName}» и построить новые по «${snapshot.file.fileName}»?`
        : `Replace the existing branches of “${review.targetName}” with those from “${snapshot.file.fileName}”?`}</h3>}
      {question.fromChat ? null : <p>{ru ? "Можно оставить старые ветки с нулевым вкладом и добавить новые. Выбор сохранит дерево, предыдущая версия останется доступна."
        : "You can keep the old branches at zero and add new ones. Your choice saves this tree and retains the prior version."}</p>}
      <p className="break-words">{mapping.coverage.includedRows} / {mapping.coverage.totalRows} {ru ? "строк" : "rows"}
        {period && ` · ${period.start} – ${period.end}`}</p>
      {question.fromChat ? <details>
        <summary className="cursor-pointer">{ru ? "Как рассчитано" : "Calculation details"}</summary>
        <p className="break-words">{mapping.options.categoryColumns?.join(" → ")}
          {mapping.options.rowFilter && ` · ${mapping.options.rowFilter.column} = ${mapping.options.rowFilter.value}`} · {mapping.calculation}</p>
      </details> : <p className="break-words">{mapping.calculation}</p>}
      {question.fromChat ? <>
        <div className="font-semibold" data-testid="chat-branch-totals">
          {quantity(review.currentValue, review.targetUnit)} → {quantity(review.proposedValue, review.targetUnit)}
        </div>
        <ul>{review.proposed.filter(row => row.path.length === 1).slice(0, 4).map(row =>
          <li key={row.id} className="flex justify-between gap-2"><span className="break-words">{row.path[0]}</span>
            <span className="shrink-0">{quantity(row.value, row.unit)}</span></li>)}</ul>
        <details open={review.affectedOverrides > 0 || review.issues.length > 0}>
          <summary className="cursor-pointer font-medium">{ru ? "Сравнить все ветки" : "Compare all branches"}</summary>
          <BranchComparison review={review} ru={ru} />
        </details>
      </> : <BranchComparison review={review} ru={ru} />}
      {!review.issues.length ? <>
        {question.fromChat && !question.message && !filling && !saving ? <p className="font-medium">{ru
          ? "Заменить старые ветки новыми? Ответьте в чате «да» для замены или «оставь с нулями», чтобы сохранить старые и добавить новые."
          : "Replace the old branches? Reply “yes” to replace them or “keep at zero” to keep them and add the new ones."}</p> : null}
        <div className="flex flex-wrap gap-1">
          <Button size="sm" disabled={saving} data-testid="file-branch-replace" onClick={() => choose("replace")}>{ru ? "Заменить" : "Replace"}</Button>
          <Button size="sm" disabled={saving} data-testid="file-branch-zero" onClick={() => choose("zero")}>{ru ? "Оставить с нулём" : "Keep at zero"}</Button>
          {review.existing.some(row => row.leaf && !row.inactive) ? <Button size="sm" disabled={saving} data-testid="file-branch-fill"
            onClick={() => updateQuestion(question, { filling: !filling, message: undefined })}>{ru ? "Заполнить существующие" : "Fill existing"}</Button> : null}
        </div>
        {filling ? <fieldset disabled={saving} className="space-y-2">
          <legend>{ru ? "Обновятся только сопоставленные значения. Структура сохранится." : "Only matched inputs change. The structure stays intact."}</legend>
          {review.proposed.filter(row => row.leaf).map(row => <label className="block" key={row.id}>{row.path.join(" → ")} · {quantity(row.value, row.unit)}
            <select value={matches[row.id] ?? ""} className="block w-full min-w-0 rounded border border-line bg-white px-1 py-1"
              onChange={event => {
                const next = { ...matches };
                if (event.target.value) next[row.id] = event.target.value;
                else delete next[row.id];
                updateQuestion(question, { matches: next, message: undefined });
              }}>
              <option value="">{ru ? "Пропустить" : "Skip"}</option>
              {compatibleFillTargets(review, row).map(target => <option key={target.id} value={target.id}>
                {target.path.join(" → ")} · {quantity(target.value, target.unit)}
              </option>)}
            </select>
          </label>)}
          <Button size="sm" disabled={!Object.keys(matches).length} data-testid="file-branch-apply-fill" onClick={() => choose("fill")}>
            {ru ? "Сохранить выбранные значения" : "Save matched values"}
          </Button>
        </fieldset> : null}
        {!question.fromChat && <form className="flex gap-1" onSubmit={event => { event.preventDefault(); if (submitFileBranchReply(answer)) setAnswer(""); }}>
          <input className="w-full min-w-0 rounded-md border border-line bg-white px-2 py-1" disabled={saving}
            placeholder={ru ? "Ответить своими словами" : "Reply in your own words"} aria-label={ru ? "Ответ по ветке" : "Branch reply"}
            data-testid="file-branch-reply" value={answer} onChange={event => setAnswer(event.target.value)} />
          <Button type="submit" size="sm" disabled={!answer.trim() || saving}>{ru ? "Ответить" : "Reply"}</Button>
        </form>}
      </> : null}
      <Button size="sm" variant="ghost" disabled={saving} onClick={() => void cancelFileBranch(question)} data-testid="file-branch-cancel">
        {saving ? (ru ? "Сохранение…" : "Saving…") : (ru ? "Отмена" : "Cancel")}
      </Button>
    </> : null}
    {question.fromChat && question.reply && <p className="ml-auto w-fit max-w-full break-words rounded-lg bg-white px-2 py-1" data-testid="chat-branch-reply">{question.reply}</p>}
    {question.message ? <p role="status" className="break-words">{undone ? (ru ? "Изменение отменено" : "Change undone") : question.message}</p> : null}
    {phase === "saved" && !undone && question.savedAction === "zero" ? <details open>
      <summary className="cursor-pointer font-semibold">{ru ? "Обнулено по вашему выбору" : "Set to zero by your choice"}</summary>
      <ul className="max-h-40 overflow-y-auto">{review.existing.map(item => <li key={item.id} className="break-words">
        {item.path.join(" → ")} · {quantity(item.value, item.unit)} → {quantity(0, item.unit)}
      </li>)}</ul>
    </details> : null}
    {phase === "saved" && canUndo ? <Button size="sm" data-testid="file-branch-undo" onClick={() => void undo(question.runId)}>{ru ? "Отменить изменение" : "Undo import"}</Button> : null}
    {phase === "cancel_failed" ? <Button size="sm" data-testid="file-branch-retry-cancel" onClick={() => void cancelFileBranch(question)}>
      {ru ? "Повторить отмену" : "Retry cancellation"}
    </Button> : null}
    {phase !== "asking" && !saving ? <Button size="sm" variant="ghost" onClick={() => clearBranchQuestion()}>{ru ? "Закрыть" : "Dismiss"}</Button> : null}
  </div>;
}
