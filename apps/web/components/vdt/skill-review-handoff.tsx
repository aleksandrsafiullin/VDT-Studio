"use client";

import { createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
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

const ChatReview = createContext<{
  context: VdtSkillContext | undefined;
  disabled: boolean;
  show: (request: ReviewRequest) => void;
} | null>(null);

/** One dialog per active chat. History rendering alone never invokes a model,
 * and the dialog remains mounted when its originating button becomes a receipt. */
export function SkillChatReviewProvider({ children, scope, context, onOpenLibrary }: {
  children: ReactNode; scope: string; context: VdtSkillContext | undefined; onOpenLibrary: () => void;
}) {
  const generating = useVdtStudioStore(state => state.isGenerating);
  const [review, setReview] = useState<(ReviewRequest & { scope: string; open: boolean })>();
  const disabled = !context || Boolean(context.needsReselection) || generating;
  return <ChatReview.Provider value={{ context, disabled, show: request => setReview({ ...request, scope, open: true }) }}>
    {children}
    {review && review.scope === scope ? <SkillWorkflowDialog key={review.key} open={review.open}
      context={context} triggerRef={review.trigger} onOpenLibrary={onOpenLibrary}
      initialRequest={{ feedback: review.feedback, mode: skillReviewMode(context, review.createNew), prepare: Boolean(review.attempt) }}
      onOpenChange={open => {
        if (!open) review.attempt?.cancel();
        setReview({ ...review, open });
      }}
      isCurrentOffer={review.attempt ? () => Boolean(review.attempt?.matchesOrigin(editorHandoffView(useVdtStudioStore.getState())))
        && (review.selectionRevision === null || review.selectionRevision === context?.selection?.revision) : undefined}
      onSaved={skill => {
        const view = editorHandoffView(useVdtStudioStore.getState());
        review.attempt?.complete(view, view, { kind: "skill_saved", skillId: skill.id, version: skill.version });
      }} /> : null}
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
  return <button type="button" className={className} disabled={!ui || ui.disabled} aria-haspopup="dialog"
    data-testid="composer-skill-review" onClick={() => {
      onOpen();
      ui?.show({ key: "composer:" + feedback, feedback, trigger });
    }}><BookOpen size={16} aria-hidden="true" />{feedback.trim() ? "Review skill with these notes" : "Review skill from tree"}</button>;
}
