"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, LoaderCircle, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getVdtSkillContext, listSkills, skillContextRootKpi, skillRequest, skillsChanged, type SkillCard, type VdtSkillContext } from "@/lib/skills-client";
import { useVdtStudioStore } from "./vdt-store";
import { SkillWorkflowDialog } from "./skill-workflow-dialog";
import styles from "./skills.module.css";
import workflowStyles from "./skill-workflow-dialog.module.css";

export function useSkillContext() {
  const projectId = useVdtStudioStore(state => state.workspace.activeProjectId);
  const vdtId = useVdtStudioStore(state => state.workspace.activeVdtId);
  const rootKpi = useVdtStudioStore(state => skillContextRootKpi(state.project, state.brief.rootKpi));
  const generating = useVdtStudioStore(state => state.isGenerating);
  // Selecting another version or changing the reason can keep the same skill ID.
  const runSelection = useVdtStudioStore(state => JSON.stringify(state.agentRun?.selectedSkills.map(
    ({ id, version, source, reason }) => [id, version, source, reason]
  )));
  const [skills, setSkills] = useState<SkillCard[]>([]), [context, setContext] = useState<VdtSkillContext>();
  const [error, setError] = useState<string>(), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const scope = `${projectId ?? ""}/${vdtId ?? ""}`, scopeRef = useRef(scope); scopeRef.current = scope;
  useEffect(() => { const changed = () => setRefresh(value => value + 1); window.addEventListener("vdt:skills-changed", changed); return () => window.removeEventListener("vdt:skills-changed", changed); }, []);
  useEffect(() => {
    let current = true;
    setContext(undefined); setError(undefined);
    if (!projectId || !vdtId) return;
    setBusy(true);
    const timer = setTimeout(() => {
      void Promise.all([listSkills(), getVdtSkillContext(projectId, vdtId, rootKpi)]).then(([catalog, selected]) => {
        if (current) { setSkills(catalog.skills); setContext(selected); }
      }).catch(failure => { if (current) setError(failure instanceof Error ? failure.message : "Skills could not be loaded."); })
        .finally(() => { if (current) setBusy(false); });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [projectId, vdtId, rootKpi, refresh, runSelection]);

  const change = async (value: string) => {
    if (!projectId || !vdtId || !context) return;
    const selected = skills.find(skill => `${skill.id}@${skill.version}` === value);
    if (!selected) return;
    const owner = scope;
    setBusy(true); setError(undefined);
    try {
      const result = await skillRequest<VdtSkillContext>("/api/skills/selection", { projectId, vdtId, skillId: selected.id, version: selected.version, expectedRevision: context.selection?.revision ?? 0 });
      if (scopeRef.current === owner) { setContext(result); skillsChanged(); }
    } catch (failure) { if (scopeRef.current === owner) setError(failure instanceof Error ? failure.message : "Skill could not be selected."); }
    finally { if (scopeRef.current === owner) setBusy(false); }
  };
  return { projectId, vdtId, scope, context, skills, busy, generating, error, change, retry: () => setRefresh(value => value + 1) };
}

type SkillContextState = ReturnType<typeof useSkillContext>;

export function SkillContextSummary({ context, error }: Pick<SkillContextState, "context" | "error">) {
  // A recovery response may contain a different, currently available card.
  // It cannot stand in for the pinned version.
  if (context?.needsReselection || (error && !context)) {
    return <span className={styles.skillWarning} data-testid="vdt-skill-summary">
      {context?.needsReselection ? "Choose a current skill" : "Could not load the skill"}
    </span>;
  }
  const skill = context?.skill;
  if (!skill) return null;
  const origin = skill.source === "auto" ? "Suggested by Root KPI" : skill.source === "user" ? "Selected by you" : "Selected by agent";
  return (
    <span className={styles.skillSummary} data-testid="vdt-skill-summary" data-source={skill.source}>
      <BookOpen size={13} aria-hidden="true" />
      <span className={styles.skillName}>Skill · {skill.title}</span>
      <span>v{skill.version}</span>
      <span className={styles.skillReason}>
        <strong>{origin}</strong>{skill.source !== "user" && skill.reason ? ` · ${skill.reason}` : null}
      </span>
    </span>
  );
}

export function SkillContextControl({ state, onManage }: { state: SkillContextState; onManage: () => void }) {
  const { projectId, vdtId, scope, context, skills, busy, generating, error, change, retry } = state;
  const [workflowScope, setWorkflowScope] = useState<string>();
  const workflowTrigger = useRef<HTMLButtonElement>(null);
  const selectedKey = context?.skill && !context.needsReselection ? `${context.skill.id}@${context.skill.version}` : "";
  return <div className={styles.contextControl} data-testid="vdt-skill-context">
    <div className={styles.contextHeading}><label htmlFor="vdt-context-skill">Skill</label><button type="button" onClick={onManage} className={styles.manageLink}><BookOpen size={12} /> Skills</button></div>
    <div className={styles.contextSelect}>
      <select id="vdt-context-skill" value={selectedKey} onChange={event => { void change(event.target.value); }} disabled={busy || generating || !context} aria-label="VDT skill" data-testid="vdt-skill-select">
        {!context ? <option value="">{busy ? "Finding a skill…" : "Choose a VDT to select a skill"}</option> : null}
        {context?.needsReselection ? <option value="" disabled>Choose a current skill…</option> : null}
        {context?.skill && !context.needsReselection && !skills.some(skill => `${skill.id}@${skill.version}` === selectedKey) ? <option value={selectedKey}>{context.skill.title} · v{context.skill.version} (pinned)</option> : null}
        {skills.map(skill => <option key={skill.id} value={`${skill.id}@${skill.version}`}>{skill.title} · v{skill.version}</option>)}
      </select>{busy ? <LoaderCircle className="animate-spin" size={13} /> : null}
    </div>
    {context?.needsReselection ? <p role="alert" className={styles.error}>{context.message ?? context.skill?.reason}</p> : null}
    {error ? <p role="alert" className={styles.error}>{error} <button type="button" onClick={retry}>Retry</button></p> : null}
    <Button type="button" ref={workflowTrigger} size="sm" className={workflowStyles.trigger} icon={<Sparkles size={13} />} disabled={!projectId || !vdtId || generating} aria-haspopup="dialog" aria-expanded={workflowScope === scope} data-testid="work-with-skills" onClick={() => setWorkflowScope(scope)}>Work with skills</Button>
    <SkillWorkflowDialog key={scope} open={workflowScope === scope} onOpenChange={next => setWorkflowScope(next ? scope : undefined)} context={context} triggerRef={workflowTrigger} onOpenLibrary={onManage} />
  </div>;
}
