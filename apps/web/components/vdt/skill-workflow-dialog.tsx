"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Check, Download, LoaderCircle, RefreshCw, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { downloadBinaryFile } from "@/lib/download";
import { applyPublishedSkill, canReviewSelectedSkill, captureCurrentSkillAuthorRequest, publishedSkillPath, revalidateSkillWorkflowContext, skillContextIdentity, type SkillPublication } from "@/lib/skill-author-client";
import { skillContextRootKpi, skillRequest, skillsChanged, type SkillDocument, type VdtSkillContext } from "@/lib/skills-client";
import { applySkillChanges, initialSkillChanges, skillWorkflowSourceKey, type SkillUpdateChange, type SkillUpdateProposal } from "@/lib/skill-workflow";
import { useVdtStudioStore } from "./vdt-store";
import styles from "./skill-workflow-dialog.module.css";

const UNIVERSAL_SKILL_ID = "generic.logical_kpi_decomposition";
const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
type Mode = "create" | "update";
type Busy = "create" | "update" | "save" | "apply" | null;
interface Saved extends SkillPublication { key: string; applied: boolean }
const writing = (operation: Busy) => operation === "save" || operation === "apply";
interface NewDraft { key: string; raw: string; name: string; description: string; instructions: string; warnings: string[] }
interface UpdateDraft { key: string; proposal: SkillUpdateProposal; selected: string[] }
interface SkillAuthorPreparation { key: string; providerId: string; startedAt: number; timeoutMs: number }

export { captureSkillAuthorRequest, revalidateSkillWorkflowContext, skillContextIdentity } from "@/lib/skill-author-client";

export function formatSkillAuthorElapsed(elapsedMs: number): string {
  const seconds = Number.isFinite(elapsedMs) ? Math.max(0, Math.floor(elapsedMs / 1000)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function skillAuthorBudgetLabel(timeoutMs: number): string {
  const seconds = Math.ceil(timeoutMs / 1000);
  return seconds % 60 === 0 ? `${seconds / 60} ${seconds === 60 ? "minute" : "minutes"}` : `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
}

/** Observe elapsed wall time, including throttled/background intervals. This is
 * a display clock only: it never sets a client deadline or aborts a request. */
export function observeSkillAuthorElapsed(startedAt: number, onElapsed: (elapsedMs: number) => void): () => void {
  const tick = () => onElapsed(Math.max(0, Date.now() - startedAt));
  tick();
  const interval = setInterval(tick, 1000);
  return () => clearInterval(interval);
}

export function SkillAuthorWaiting({ operation, preparation, onCancel }: {
  operation: Mode; preparation: SkillAuthorPreparation; onCancel: () => void;
}) {
  const [elapsedMs, setElapsedMs] = useState(() => Math.max(0, Date.now() - preparation.startedAt));
  useEffect(() => observeSkillAuthorElapsed(preparation.startedAt, setElapsedMs), [preparation.startedAt]);
  return <div className={styles.waiting} data-testid="skill-author-waiting" data-provider-id={preparation.providerId}>
    <div className={styles.waitingMessage}>
      <div role="status"><span className={styles.pending}><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />{operation === "create" ? "Preparing a reusable skill…" : "Comparing the tree and skill…"}</span><p>This can take up to {skillAuthorBudgetLabel(preparation.timeoutMs)}.</p></div>
      <span className={styles.elapsed} role="timer" aria-live="off">Elapsed {formatSkillAuthorElapsed(elapsedMs)}</span>
    </div>
    <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel preparation</Button>
  </div>;
}

function scalar(raw: string, key: string): string {
  const value = raw.match(new RegExp(`^${key}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? "";
  try { const parsed = JSON.parse(value); return typeof parsed === "string" ? parsed : value; } catch { return value; }
}

export function skillDraftInstructions(raw: string): string {
  const match = raw.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!match) throw new Error("The draft needs skill metadata. Prepare the draft again.");
  return match[1]!.replace(/^\r?\n/, "");
}

/** Export a distinct portable identity; an authored user.draft ID is never reused. */
export function newSkillWorkingMarkdown(raw: string, name: string, description: string, instructions: string): string {
  const title = name.trim(), summary = description.trim();
  if (!title || title.length > 120 || /[\r\n]/.test(title)) throw new Error("Enter a skill name of 1–120 characters.");
  if (!summary || summary.length > 600 || /[\r\n]/.test(summary)) throw new Error("Enter a description of 1–600 characters.");
  if (instructions.trim().length < 20) throw new Error("Add the instructions to reuse with future trees.");
  const header = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!header) throw new Error("The draft needs skill metadata. Prepare the draft again.");
  const slug = title.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").trim().replace(/[\s_]+/g, "-").slice(0, 60);
  if (!slug) throw new Error("Use letters or numbers in the skill name.");
  const retained = header[1]!.replace(/^(?:id|version|name|title|description):[^\r\n]*(?:\r?\n|$)/gm, "").trim();
  const result = `---\nname: ${JSON.stringify(slug)}\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(summary)}\n${retained ? `${retained}\n` : ""}---\n\n${instructions.trim()}\n`;
  if (new TextEncoder().encode(result).length > 128 * 1024) throw new Error("A skill must be at most 128 KiB.");
  return result;
}

export function SkillWorkflowChoices({ mode, canUpdate, suggested, onModeChange }: { mode: Mode; canUpdate: boolean; suggested?: boolean; onModeChange: (mode: Mode) => void }) {
  return <div className={styles.choices} role="group" aria-label="Skill operation">
    <Button type="button" size="sm" variant={mode === "create" ? "primary" : "secondary"} aria-pressed={mode === "create"} onClick={() => onModeChange("create")} icon={<Sparkles size={14} />}>Save as new skill</Button>
    <Button type="button" size="sm" variant={mode === "update" ? "primary" : "secondary"} aria-pressed={mode === "update"} disabled={!canUpdate} onClick={() => onModeChange("update")} icon={<RefreshCw size={14} />}>{suggested ? "Review suggested skill" : "Update used skill"}</Button>
  </div>;
}

export function SkillChangeReview({ change, selected, disabled, nodes, onSelected, onEdit, onViewNode }: {
  change: SkillUpdateChange; selected: boolean; disabled: boolean; nodes: { id: string; name: string }[];
  onSelected: (selected: boolean) => void; onEdit: (after: string) => void; onViewNode: (nodeId: string) => void;
}) {
  return <article className={styles.change} data-testid="skill-change" data-change-id={change.id}>
    <label className={styles.changeHeading}><input type="checkbox" checked={selected} disabled={disabled} onChange={event => onSelected(event.target.checked)} /><strong>{change.title}</strong><span>{change.kind === "topology" ? "Tree formulas" : change.kind}</span></label>
    <p className={styles.help}>{change.reason}</p>
    {change.nodeIds.length ? <div className={styles.nodeLinks} aria-label="Source tree nodes">{change.nodeIds.map(id => <button key={id} type="button" disabled={disabled} onClick={() => onViewNode(id)} title="View this node in the tree">{nodes.find(node => node.id === id)?.name ?? id}</button>)}</div> : null}
    <div className={styles.comparison}>
      <div><span className={styles.fieldLabel}>Current passage</span><pre>{change.before || "New instruction"}</pre></div>
      <Field label="Proposed passage"><TextArea aria-label={`Proposed passage: ${change.title}`} className={styles.passage} rows={5} value={change.after} maxLength={28_000} disabled={disabled || !selected} readOnly={change.kind === "topology"} onChange={event => onEdit(event.target.value)} /></Field>
    </div>
    {change.kind === "topology" ? <p className={styles.help}>Prepared from the tree’s validated formulas. Choose whether to include this change.</p> : null}
  </article>;
}

export function SkillVersionReview({ proposal, nodes, suggested }: {
  proposal: SkillUpdateProposal; nodes: { id: string; name: string; formula?: string | undefined }[]; suggested?: boolean;
}) {
  const { baseRaw, raw, target, evidenceNodeIds } = proposal;
  const noGuidance = !initialSkillChanges(proposal).length;
  return <>
    <p className={styles.help}>{proposal.summary}</p>
    {noGuidance ? <p className={styles.info} role="status">No change to the written guidance is recommended.
      {proposal.changes.length ? " The formula template below is optional and starts unchecked." : ""}</p> : null}
    {evidenceNodeIds?.length ? <div className={styles.nodeLinks} aria-label="Evidence from this tree">
      {evidenceNodeIds.map(id => {
        const node = nodes.find(item => item.id === id);
        return <span key={id}>{node?.name ?? id}{node?.formula ? " = " + node.formula : ""}</span>;
      })}
    </div> : null}
    <p className={styles.help}>Compared {suggested ? "suggested" : "selected"} v{target.baseVersion} with the current skill v{target.version}. Only the selected changes will be saved.</p>
    {baseRaw && baseRaw !== raw ? <details className={styles.preview} open={target.version !== target.baseVersion}>
      <summary>Compare the tree’s version with the library</summary>
      <div className={styles.comparison}>
        <div><span className={styles.fieldLabel}>Tree · v{target.baseVersion}</span><pre>{baseRaw}</pre></div>
        <div><span className={styles.fieldLabel}>Library · v{target.version}</span><pre>{raw}</pre></div>
      </div>
    </details> : null}
  </>;
}

export function SkillSavedNotice({ saved, current }: { saved: SkillPublication & { applied: boolean }; current: boolean }) {
  return <section className={styles.saved} role="status" data-testid="skill-saved">
    <strong>Saved “{saved.skill.title}” as version {saved.skill.version}</strong>
    <code>{publishedSkillPath(saved)}</code>
    <p>{saved.applied ? "Selected for this tree. Its formulas and inputs are unchanged."
      : current ? "This tree keeps its selected version unless you switch below."
      : "Check the current selection in Context before switching."} Other trees keep their own versions.</p>
  </section>;
}

interface SkillWorkflowDialogProps {
  open: boolean;
  onOpenChange: (open: boolean, edited?: boolean) => void;
  context?: VdtSkillContext | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  onOpenLibrary: () => void;
  initialRequest?: { feedback: string; mode: Mode; prepare: boolean };
  isCurrentOffer?: (() => boolean) | undefined;
  onSaved?: (skill: SkillDocument) => void;
}

export function SkillWorkflowDialog({ open, onOpenChange, context, triggerRef, onOpenLibrary, initialRequest, isCurrentOffer, onSaved }: SkillWorkflowDialogProps) {
  const project = useVdtStudioStore(state => state.project);
  const workspace = useVdtStudioStore(state => state.workspace);
  const generating = useVdtStudioStore(state => state.isGenerating);
  const [mode, setMode] = useState<Mode>(initialRequest?.mode ?? "create");
  const [creation, setCreation] = useState<NewDraft>();
  const [update, setUpdate] = useState<UpdateDraft>();
  const [feedback, setFeedback] = useState(initialRequest?.feedback ?? "");
  const [saved, setSaved] = useState<Saved>();
  const [previousEdits, setPreviousEdits] = useState<string>();
  const edited = useRef({ create: false, update: false, notes: false, previous: false });
  const launchRequest = useRef(initialRequest?.prepare);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [knownSourceKey, setKnownSourceKey] = useState<string>();
  const [preparation, setPreparation] = useState<SkillAuthorPreparation>();
  const dialogRef = useRef<HTMLDivElement>(null), mounted = useRef(true);
  const controllerRef = useRef<AbortController | null>(null), sequenceRef = useRef(0), busyRef = useRef<Busy>(null);
  const contextRef = useRef(context); contextRef.current = context;
  const openRef = useRef(open); openRef.current = open;
  const titleId = useId(), descriptionId = useId();
  const scope = `${workspace.activeProjectId ?? ""}/${workspace.activeVdtId ?? ""}`;
  const source = useMemo(() => { try { return { key: skillWorkflowSourceKey(project), error: undefined }; } catch (failure) { return { key: "", error: failure instanceof Error ? failure.message : "This tree cannot become a skill yet." }; } }, [project]);
  const key = `${scope}:${source.key}:${skillContextIdentity(context)}`;
  const currentKeyRef = useRef(key); currentKeyRef.current = key;
  const selectedSkill = context?.skill;
  const suggested = selectedSkill?.source === "auto";
  const universal = selectedSkill?.id === UNIVERSAL_SKILL_ID;
  const canUpdate = canReviewSelectedSkill(context);
  const activeDraftKey = mode === "create" ? creation?.key : update?.key;
  const stale = Boolean(activeDraftKey && (activeDraftKey !== key || knownSourceKey && knownSourceKey !== key));
  const locked = Boolean(busy || generating);
  const canPrepare = Boolean(workspace.activeProjectId && workspace.activeVdtId && context && !context.needsReselection &&
    feedback.length <= 4000 && !source.error && !locked && (mode === "create" || canUpdate));

  const newMarkdown = useMemo(() => {
    if (!creation) return { raw: "", error: undefined };
    try { return { raw: newSkillWorkingMarkdown(creation.raw, creation.name, creation.description, creation.instructions), error: undefined }; }
    catch (failure) { return { raw: "", error: failure instanceof Error ? failure.message : "Review the new skill." }; }
  }, [creation]);
  const accepted = useMemo(() => {
    if (!update) return { raw: "", count: 0, error: undefined };
    const changes = update.proposal.changes.filter(change => update.selected.includes(change.id));
    try { return { raw: applySkillChanges(update.proposal.raw, changes), count: changes.length, error: undefined }; }
    catch (failure) { return { raw: "", count: changes.length, error: failure instanceof Error ? failure.message : "Review the proposed changes." }; }
  }, [update]);

  const stopPreparation = useCallback(() => {
    if (writing(busyRef.current)) return;
    sequenceRef.current++; controllerRef.current?.abort(); controllerRef.current = null; busyRef.current = null; setBusy(null); setPreparation(undefined);
  }, []);
  const close = useCallback(() => {
    if (writing(busyRef.current)) return;
    stopPreparation(); onOpenChange(false, Object.values(edited.current).some(Boolean));
    setSaved(undefined);
    requestAnimationFrame(() => triggerRef?.current?.focus());
  }, [onOpenChange, stopPreparation, triggerRef]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; controllerRef.current?.abort(); }; }, []);
  useEffect(() => {
    if (knownSourceKey && knownSourceKey !== key && !writing(busyRef.current)) {
      if (busyRef.current) setNotice("The tree or selected skill changed. Prepare the draft again from the current Context.");
      stopPreparation();
    }
  }, [key, knownSourceKey, stopPreparation]);
  useEffect(() => { if (!open && !writing(busyRef.current)) stopPreparation(); }, [open, stopPreparation]);
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus());
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const items = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => item.offsetParent !== null || item === document.activeElement);
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) { event.preventDefault(); dialogRef.current.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", handleKey);
    return () => { cancelAnimationFrame(focusFrame); document.body.style.overflow = previousOverflow; document.removeEventListener("keydown", handleKey); };
  }, [open, close]);

  const perform = async (operation: Exclude<Busy, null>, task: (signal: AbortSignal, stillCurrent: () => boolean) => Promise<void>) => {
    if (busyRef.current || generating) return;
    const capturedKey = currentKeyRef.current, sequence = ++sequenceRef.current, controller = new AbortController();
    controllerRef.current = controller; busyRef.current = operation; setBusy(operation); setPreparation(undefined); setError(undefined); setNotice(undefined); setKnownSourceKey(capturedKey);
    const stillCurrent = () => {
      if (!mounted.current || !openRef.current || controller.signal.aborted || sequenceRef.current !== sequence || currentKeyRef.current !== capturedKey) return false;
      const live = useVdtStudioStore.getState();
      try {
        return `${live.workspace.activeProjectId ?? ""}/${live.workspace.activeVdtId ?? ""}:${skillWorkflowSourceKey(live.project)}:${skillContextIdentity(contextRef.current)}` === capturedKey;
      } catch { return false; }
    };
    try {
      if (operation !== "apply" && isCurrentOffer && !isCurrentOffer()) throw new Error("This review belongs to an earlier tree. Start a new review from the current tree.");
      await task(controller.signal, stillCurrent);
    }
    catch (failure) {
      if (mounted.current && sequenceRef.current === sequence && !controller.signal.aborted) setError(failure instanceof Error ? failure.message : "The skill operation could not complete. Your draft is still here.");
    } finally {
      if (sequenceRef.current === sequence) { controllerRef.current = null; busyRef.current = null; if (mounted.current) { setBusy(null); setPreparation(undefined); } }
    }
  };

  const checkSelection = async (stillCurrent: () => boolean) => {
    const state = useVdtStudioStore.getState(), currentContext = contextRef.current;
    if (!state.workspace.activeProjectId || !state.workspace.activeVdtId) throw new Error("Open a tree to work with its skill.");
    return revalidateSkillWorkflowContext({ projectId: state.workspace.activeProjectId, vdtId: state.workspace.activeVdtId,
      rootKpi: skillContextRootKpi(state.project, state.brief.rootKpi), context: currentContext, stillCurrent });
  };

  const prepare = () => perform(mode, async (signal, stillCurrent) => {
    const capturedKey = currentKeyRef.current, state = useVdtStudioStore.getState();
    const captured = captureCurrentSkillAuthorRequest(state, capturedKey);
    const stillSelected = () => {
      const current = useVdtStudioStore.getState();
      if (!stillCurrent() || current.executionSettings !== state.executionSettings) return false;
      try {
        return JSON.stringify(captureCurrentSkillAuthorRequest(current, capturedKey).requestProvider)
          === JSON.stringify(captured.requestProvider);
      } catch { return false; }
    };
    setPreparation(captured.preparation);
    const fresh = await checkSelection(stillSelected);
    if (!stillSelected()) return;
    const input = { projectId: state.workspace.activeProjectId, vdtId: state.workspace.activeVdtId,
      project: { ...state.project, versions: [], scenarios: [], dataSources: [] },
      ...captured.requestProvider,
      ...(feedback.trim() ? { feedback: feedback.trim() } : {}) };
    if (mode === "create") {
      const result = await skillRequest<{ raw: string; warnings: string[] }>("/api/skills/from-vdt", input, signal);
      await checkSelection(stillSelected);
      if (stillSelected()) {
        if (edited.current.create && creation) {
          edited.current.previous = true;
          setPreviousEdits(newMarkdown.raw || creation.instructions);
        }
        edited.current[mode] = false;
        setCreation({ key: capturedKey, raw: result.raw, name: scalar(result.raw, "title") || scalar(result.raw, "name"), description: scalar(result.raw, "description"), instructions: skillDraftInstructions(result.raw), warnings: result.warnings });
      }
    } else {
      if (!fresh?.skill || !fresh.selection || fresh.skill.id === UNIVERSAL_SKILL_ID) throw new Error("Choose a thematic skill in Context before preparing an update.");
      const result = await skillRequest<{ proposal: SkillUpdateProposal }>("/api/skills/update-from-vdt", { ...input,
        base: { id: fresh.skill.id, version: fresh.skill.version, contentHash: fresh.skill.contentHash }, selectionRevision: fresh.selection.revision }, signal);
      await checkSelection(stillSelected);
      if (stillSelected()) {
        if (edited.current.update && update) {
          edited.current.previous = true;
          setPreviousEdits(update.proposal.changes.filter(change => change.kind !== "topology").map(change => change.after).join("\n\n"));
        }
        edited.current[mode] = false;
        setUpdate({ key: capturedKey, proposal: result.proposal, selected: initialSkillChanges(result.proposal) });
      }
    }
  });

  const prepareRef = useRef(prepare); prepareRef.current = prepare;
  // Only a deliberate click on a chat offer sets launchRequest. Defer one
  // tick so React's StrictMode setup/cleanup replay never starts two calls.
  useEffect(() => {
    if (!open || !launchRequest.current || !canPrepare) return;
    const timer = setTimeout(() => {
      launchRequest.current = false;
      void prepareRef.current();
    }, 0);
    return () => clearTimeout(timer);
  }, [open, canPrepare]);

  const save = () => perform("save", async (signal, stillCurrent) => {
    if (stale) throw new Error("The tree or selected skill changed. Prepare a new draft before saving.");
    const state = useVdtStudioStore.getState();
    await checkSelection(stillCurrent);
    if (!stillCurrent()) return;
    const rootKpi = state.project.graph.nodes.find(node => node.id === state.project.rootNodeId)?.name ?? state.project.name;
    let result: SkillPublication;
    if (mode === "create") {
      if (!creation || newMarkdown.error) throw new Error(newMarkdown.error ?? "Prepare a new skill first.");
      result = await skillRequest<SkillPublication>("/api/skills", { raw: newMarkdown.raw,
        sourceVdt: { projectId: state.workspace.activeProjectId, vdtId: state.workspace.activeVdtId, rootKpi } }, signal);
    } else {
      if (!update || accepted.error || !accepted.count) throw new Error(accepted.error ?? "Choose at least one change to save.");
      result = await skillRequest<SkillPublication>("/api/skills/update", { projectId: state.workspace.activeProjectId, vdtId: state.workspace.activeVdtId, target: update.proposal.target, raw: accepted.raw }, signal);
    }
    if (stillCurrent()) {
      if (mode === "create") setCreation(undefined);
      else setUpdate(undefined);
      edited.current[mode] = false;
      edited.current.notes = false;
      edited.current.previous = false;
      setPreviousEdits(undefined);
      setSaved({ ...result, key, applied: false });
      setKnownSourceKey(undefined);
      onSaved?.(result.skill);
    }
    skillsChanged();
  });

  const apply = () => perform("apply", async (signal, stillCurrent) => {
    const { activeProjectId: projectId, activeVdtId: vdtId } = workspace;
    if (!saved || saved.key !== key || !projectId || !vdtId) throw new Error("Check the current tree and selection in Context.");
    await applyPublishedSkill({ projectId, vdtId, rootKpi: skillContextRootKpi(project), skill: saved.skill,
      context, stillCurrent, signal });
    if (stillCurrent()) setSaved({ ...saved, applied: true });
    skillsChanged();
  });

  const chooseChanges = (selected: string[]) => {
    edited.current.update = true;
    setUpdate(current => current && { ...current, selected });
  };
  const editChange = (id: string, after: string) => setUpdate(current => current ? { ...current, proposal: { ...current.proposal,
    changes: current.proposal.changes.map(change => change.id === id && change.kind !== "topology" ? { ...change, after,
      kind: change.before ? after ? "replace" : "remove" : "add" } : change) } } : current);
  const warnings = mode === "create" ? creation?.warnings : update?.proposal.warnings;
  if (!open || typeof document === "undefined") return null;

  return createPortal(<div className={styles.overlay}>
    <div className={styles.backdrop} aria-hidden="true" onClick={close} />
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1} className={styles.dialog} data-testid="skill-workflow-dialog">
      <header className={styles.header}><div><div className={styles.eyebrow}><BookOpen size={15} /> Reusable modelling guidance</div><h2 id={titleId}>Work with skills</h2><p id={descriptionId}>Turn this tree into guidance for future trees, or propose improvements to its selected skill.</p></div><Button type="button" size="icon" variant="ghost" aria-label="Close skill workflow" disabled={writing(busy)} icon={<X size={18} />} onClick={close} /></header>
      <div className={styles.content}>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {saved ? <SkillSavedNotice saved={saved} current={saved.key === key} /> : <>
        <SkillWorkflowChoices mode={mode} canUpdate={canUpdate && !locked} suggested={suggested} onModeChange={next => { if (!locked) { setMode(next); setError(undefined); setNotice(undefined); } }} />
        <div className={styles.context}><strong>{project.graph.nodes.find(node => node.id === project.rootNodeId)?.name ?? project.name}</strong><span>{selectedSkill ? `${selectedSkill.title} · ${suggested ? "suggested" : "selected"} v${selectedSkill.version}` : "No skill selected"}</span></div>
        {universal ? <p className={styles.info}>This tree uses the universal skill. Save a new thematic skill to reuse what you developed for this topic.</p> : !canUpdate ? <p className={styles.help}>A thematic skill selected in Context is needed to prepare an update.</p> : null}
        {source.error ? <p className={styles.info}>{source.error}</p> : null}
        {generating ? <p className={styles.info}>Wait for the tree’s current agent run to finish before preparing or saving a skill.</p> : null}
        {stale ? <p className={styles.info} role="alert">The tree or selected skill changed after this draft was prepared. Your edits are retained; prepare it again before saving.</p> : null}
        {notice ? <p className={styles.notice} role="status"><Check size={15} />{notice}</p> : null}
        <Field label={initialRequest ? "Notes from chat" : "Authoring notes"} hint="Describe reusable rules. Leave out site values, filenames and report rows."><TextArea aria-label="Skill authoring notes" rows={2} value={feedback} maxLength={4000} disabled={locked} onChange={event => { edited.current.notes = event.target.value !== (initialRequest?.feedback ?? ""); setFeedback(event.target.value); }} /></Field>
        {feedback.length > 4000 ? <p className={styles.error} role="alert">Shorten the notes to 4,000 characters to prepare this review.</p> : null}
        {previousEdits ? <details className={styles.preview}><summary>Your edits from the previous review</summary><pre>{previousEdits}</pre></details> : null}
        <div className={styles.prepare}><Button type="button" size="sm" disabled={!canPrepare} onClick={() => { void prepare(); }} icon={<Sparkles size={14} />}>{mode === "create" ? creation ? "Prepare new draft again" : "Prepare new skill" : update ? "Compare again" : "Compare tree with skill"}</Button></div>
        {(busy === "create" || busy === "update") && preparation && preparation.key === key ? <SkillAuthorWaiting operation={busy} preparation={preparation} onCancel={stopPreparation} /> : null}
        {warnings?.length ? <ul className={styles.warnings}>{warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}
        {mode === "create" && creation ? <section className={styles.review} aria-label="New skill review">
          <div className={styles.reviewHeading}><h3>Review the new skill</h3><span>Unsaved draft</span></div>
          <div className={styles.metadata}><Field label="Skill name"><TextInput aria-label="New skill name" value={creation.name} maxLength={120} disabled={locked} onChange={event => { edited.current[mode] = true; setCreation({ ...creation, name: event.target.value }); }} /></Field><Field label="Description"><TextInput aria-label="New skill description" value={creation.description} maxLength={600} disabled={locked} onChange={event => { edited.current[mode] = true; setCreation({ ...creation, description: event.target.value }); }} /></Field></div>
          <Field label="Skill instructions" hint="Review the scope, assumptions, formulas and checks before reusing this method."><TextArea aria-label="New skill instructions" className={styles.instructions} rows={15} maxLength={120_000} value={creation.instructions} disabled={locked} onChange={event => { edited.current[mode] = true; setCreation({ ...creation, instructions: event.target.value }); }} /></Field>
          {newMarkdown.error ? <p className={styles.error} role="alert">{newMarkdown.error}</p> : <details className={styles.preview}><summary>Preview SKILL.md</summary><pre>{newMarkdown.raw}</pre></details>}
        </section> : null}
        {mode === "update" && update ? <section className={styles.review} aria-label="Skill update review">
          <div className={styles.reviewHeading}><h3>Review proposed changes</h3><span>{accepted.count} selected</span></div>
          <SkillVersionReview proposal={update.proposal} nodes={project.graph.nodes} suggested={suggested} />
          {update.proposal.changes.length ? <div className={styles.selectionActions}><Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => chooseChanges(update.proposal.changes.map(change => change.id))}>Select all</Button><Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => chooseChanges([])}>Clear selection</Button></div> : null}
          {update.proposal.changes.map(change => <SkillChangeReview key={change.id} change={change} selected={update.selected.includes(change.id)} disabled={locked} nodes={project.graph.nodes} onSelected={selected => chooseChanges(selected ? [...update.selected, change.id] : update.selected.filter(id => id !== change.id))} onEdit={after => { edited.current[mode] = true; editChange(change.id, after); }} onViewNode={nodeId => { useVdtStudioStore.getState().selectNode(nodeId); setNotice(`Selected “${project.graph.nodes.find(node => node.id === nodeId)?.name ?? nodeId}” in the tree. Your review remains open.`); }} />)}
          {accepted.error ? <p className={styles.error} role="alert">{accepted.error}</p> : <details className={styles.preview}><summary>Preview skill with selected changes</summary><pre>{accepted.raw}</pre></details>}
        </section> : null}
        </>}
      </div>
      <footer className={styles.footer}>
        <Button type="button" size="sm" variant="ghost" disabled={locked} icon={<BookOpen size={14} />} onClick={() => { close(); onOpenLibrary(); }}>Skill library</Button>
        <div className={styles.footerActions}>
          {saved ? <>
            <Button type="button" size="sm" disabled={locked} onClick={close}>{saved.applied || saved.key !== key ? "Done" : "Keep current version"}</Button>
            {!saved.applied ? <Button type="button" variant="primary" size="sm" disabled={locked || saved.key !== key}
              onClick={() => { void apply(); }}>{busy === "apply" ? "Switching…" : `Use v${saved.skill.version} for this tree`}</Button> : null}
          </> : <>
          {mode === "create" && creation ? <Button type="button" size="sm" disabled={locked || stale || Boolean(newMarkdown.error)} icon={<Download size={14} />} onClick={() => { try { downloadBinaryFile("SKILL.md", new TextEncoder().encode(newMarkdown.raw), "text/markdown;charset=utf-8"); setNotice("Downloaded SKILL.md. The library is unchanged."); } catch (failure) { setError(failure instanceof Error ? failure.message : "The skill could not be downloaded."); } }}>Download SKILL.md</Button> : null}
          <Button type="button" size="sm" variant="primary" disabled={locked || stale || (mode === "create" ? !creation || Boolean(newMarkdown.error) : !update || Boolean(accepted.error) || !accepted.count)} icon={busy === "save" ? <LoaderCircle size={14} className="animate-spin" /> : <Check size={14} />} onClick={() => { void save(); }}>{busy === "save" ? "Saving…" : mode === "create" ? "Save to library" : "Save selected changes"}</Button>
          </>}
        </div>
      </footer>
    </div>
  </div>, document.body);
}
