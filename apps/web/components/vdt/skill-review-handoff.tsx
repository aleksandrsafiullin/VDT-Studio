"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { SkillReviewHandoff } from "@/lib/editor-handoff";
import { editorHandoffView, type EditorHandoffAttempt } from "@/lib/editor-handoff-controller";
import { skillReviewMode } from "@/lib/skill-author-client";
import type { VdtSkillContext } from "@/lib/skills-client";
import { SkillWorkflowDialog } from "./skill-workflow-dialog";
import { useVdtStudioStore } from "./vdt-store";

interface ReviewRequest {
  key: string;
  feedback: string;
  trigger: RefObject<HTMLButtonElement | null>;
  createNew?: boolean;
  attempt?: EditorHandoffAttempt;
  selectionRevision?: number | null;
}

interface ReviewSession extends ReviewRequest {
  scope: string;
  open: boolean;
  edited?: boolean;
}

/** React preserves the actual draft in each keyed dialog. A different
 * request may displace an untouched preview, never an edited review. */
export function openSkillReview(sessions: readonly ReviewSession[], request: ReviewRequest, scope: string): ReviewSession[] {
  const retained = sessions.filter(session => session.scope === scope && session.key !== request.key && session.edited)
    .map(session => ({ ...session, open: false }));
  return [...retained, { ...request, scope, open: true }];
}

const ChatReview = createContext<{
  context: VdtSkillContext | undefined;
  disabled: boolean;
  drafts: ReviewSession[];
  show: (request: ReviewRequest) => void;
} | null>(null);

/** Only the current review has a visible dialog. Opening history does not
 * invoke a model, including when an earlier edited review is reopened. */
export function SkillChatReviewProvider({ children, scope, context, onOpenLibrary }: {
  children: ReactNode; scope: string; context: VdtSkillContext | undefined; onOpenLibrary: () => void;
}) {
  const generating = useVdtStudioStore(state => state.isGenerating);
  const [reviews, setReviews] = useState<ReviewSession[]>([]);
  const disabled = !context || Boolean(context.needsReselection) || generating;
  useEffect(() => { setReviews(current => current.filter(review => review.scope === scope)); }, [scope]);
  const drafts = reviews.filter(review => review.scope === scope && review.edited && !review.open && !review.attempt);
  return <ChatReview.Provider value={{ context, disabled, drafts, show: request => setReviews(current => openSkillReview(current, request, scope)) }}>
    {children}
    {reviews.filter(review => review.scope === scope).map(review => <SkillWorkflowDialog key={review.key} open={review.open}
      context={context} triggerRef={review.trigger} onOpenLibrary={onOpenLibrary}
      initialRequest={{ feedback: review.feedback, mode: skillReviewMode(context, review.createNew), prepare: Boolean(review.attempt) }}
      onOpenChange={(open, edited = false) => {
        if (!open) review.attempt?.cancel();
        setReviews(current => current.map(item => item === review ? { ...item, open, edited } : item));
      }}
      isCurrentOffer={review.attempt ? () => Boolean(review.attempt?.matchesOrigin(editorHandoffView(useVdtStudioStore.getState())))
        && (review.selectionRevision === null || review.selectionRevision === context?.selection?.revision) : undefined}
      onSaved={skill => {
        const view = editorHandoffView(useVdtStudioStore.getState());
        review.attempt?.complete(view, view, { kind: "skill_saved", skillId: skill.id, version: skill.version });
      }} />)}
  </ChatReview.Provider>;
}

export function SkillReviewHandoffButton({ id, handoff, instruction, start }: {
  id: string; handoff: SkillReviewHandoff; instruction: string | undefined; start: () => EditorHandoffAttempt | undefined;
}) {
  const ui = useContext(ChatReview);
  const trigger = useRef<HTMLButtonElement>(null);
  const context = ui?.context;
  if (!instruction) return <p role="alert">Reopen the original instruction or ask again in this tree.</p>;
  if (context && handoff.selectionRevision !== null && context.selection?.revision !== handoff.selectionRevision) {
    return <p role="alert">The selected skill has changed. Ask again with the current selection.</p>;
  }
  const mode = skillReviewMode(context, handoff.createNew);
  return <Button type="button" size="sm" variant="secondary" icon={<BookOpen size={14} />}
    ref={trigger} aria-haspopup="dialog" disabled={!ui || ui.disabled} data-testid="skill-review-handoff"
    onClick={() => {
      const attempt = start();
      if (ui && attempt) ui.show({ key: id, feedback: instruction, trigger, createNew: handoff.createNew,
        selectionRevision: handoff.selectionRevision, attempt });
    }}>{mode === "create" ? "Draft new skill from tree" : "Compare tree with skill"}</Button>;
}

export function ComposerSkillReview({ feedback, trigger, onOpen, className }: {
  feedback: string; trigger: RefObject<HTMLButtonElement | null>; onOpen: () => void; className: string | undefined;
}) {
  const ui = useContext(ChatReview);
  const key = "composer:" + feedback;
  const resume = ui?.drafts.some(draft => draft.key === key);
  return <>
    <button type="button" className={className} disabled={!ui || ui.disabled} aria-haspopup="dialog"
      data-testid="composer-skill-review" onClick={() => {
        onOpen();
        ui?.show({ key, feedback, trigger });
      }}><BookOpen size={16} aria-hidden="true" />{resume ? "Resume skill review" : feedback.trim() ? "Review skill with these notes" : "Review skill from tree"}</button>
    {ui?.drafts.filter(draft => draft.key !== key).map(draft => <button key={draft.key} type="button" className={className}
      disabled={ui.disabled} aria-haspopup="dialog" data-testid="resume-skill-review" onClick={() => {
        onOpen();
        ui.show({ key: draft.key, feedback: draft.feedback, trigger });
      }}><BookOpen size={16} aria-hidden="true" /><span className="truncate">Resume skill review · {draft.feedback.trim() || "Current tree"}</span></button>)}
  </>;
}
