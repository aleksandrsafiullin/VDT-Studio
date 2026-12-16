"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Check, ExternalLink, FolderOpen, LoaderCircle, Pencil, Plus, RefreshCw, Search, Sparkles, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { getVdtSkillContext, listSkills, skillRequest, skillsChanged, type SkillCard, type SkillDocument, type SkillFileLibrary } from "@/lib/skills-client";
import { filterLibraryCards, readSkillImport } from "@/lib/skill-markdown";
import { captureCurrentSkillAuthorRequest, revalidateSkillWorkflowContext } from "@/lib/skill-author-client";
import { skillWorkflowSourceKey } from "@/lib/skill-workflow";
import { useVdtStudioStore } from "./vdt-store";
import { SkillMarkdownDialog, type SkillEditorRequest } from "./skill-markdown-dialog";
import { newSkillWorkingMarkdown, skillDraftInstructions } from "./skill-workflow-dialog";
import styles from "./skills.module.css";

type Draft = { name: string; description: string; raw: string; warnings: string[]; sourceVdt: { projectId: string; vdtId: string; rootKpi: string } };
let retainedDraft: Draft | undefined;

export function SkillsPanel() {
  const [skills, setSkills] = useState<SkillCard[]>([]), [files, setFiles] = useState<SkillFileLibrary>(), [search, setSearch] = useState("");
  const [editor, setEditor] = useState<SkillEditorRequest>();
  const importPicker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | undefined>(() => retainedDraft), [busy, setBusy] = useState(false), [error, setError] = useState<string>(), [notice, setNotice] = useState<string>();
  const alive = useRef(true), busyRef = useRef(false), refreshRevision = useRef(0), signature = useRef(""), authorController = useRef<AbortController | null>(null);
  const project = useVdtStudioStore(state => state.project), workspace = useVdtStudioStore(state => state.workspace);
  const generating = useVdtStudioStore(state => state.isGenerating);
  const inVdt = Boolean(workspace.activeVdtId && typeof window !== "undefined" && window.location.pathname.startsWith("/projects/") && new URLSearchParams(window.location.search).get("vdt") === workspace.activeVdtId);
  useEffect(() => { retainedDraft = draft; }, [draft]);
  const refresh = useCallback(async () => {
    const revision = ++refreshRevision.current, result = await listSkills();
    if (!alive.current || revision !== refreshRevision.current) return;
    setSkills(result.skills); setFiles(result.files);
    const next = JSON.stringify([result.skills.map(skill => [skill.id, skill.version, skill.contentHash, skill.filePath]), result.files.issues]);
    if (signature.current !== next) { signature.current = next; skillsChanged(); }
    return result;
  }, []);
  useEffect(() => {
    alive.current = true;
    const reload = () => { if (!busyRef.current) void refresh().catch(failure => { if (alive.current) setError(failure.message); }); };
    reload(); window.addEventListener("focus", reload);
    const timer = setInterval(() => { if (document.visibilityState === "visible") reload(); }, 10_000);
    return () => { alive.current = false; authorController.current?.abort(); clearInterval(timer); window.removeEventListener("focus", reload); };
  }, [refresh]);
  const perform = async (operation: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined); setNotice(undefined);
    try { await operation(); } catch (failure) { if (alive.current) setError(failure instanceof Error ? failure.message : "Skill operation failed."); }
    finally { busyRef.current = false; if (alive.current) setBusy(false); }
  };
  const fileAction = (body: unknown) => skillRequest("/api/skills/files", body);
  const openDocument = (request: SkillEditorRequest) => {
    setError(undefined); setNotice(undefined); setEditor(request);
  };
  const importFile = (file: File) => perform(async () => {
    const contents = await readSkillImport(file);
    if (alive.current) openDocument({ kind: "import", file: contents });
  });
  const openSkill = (skill: SkillCard) => perform(async () => {
    await fileAction({ action: "open.skill", id: skill.id });
    if (alive.current) setNotice("Opened in your default application. Saved changes appear in this library automatically.");
  });
  const create = () => perform(async () => {
    if (!draft) return;
    const raw = newSkillWorkingMarkdown(draft.raw, draft.name, draft.description, skillDraftInstructions(draft.raw));
    const result = await skillRequest<{ skill: SkillDocument }>("/api/skills", { raw, sourceVdt: draft.sourceVdt });
    if (alive.current) { setDraft(undefined); setSearch(""); setNotice(`Created ${result.skill.filePath}. Continue writing the skill in your editor.`); }
    await refresh();
    await fileAction({ action: "open.skill", id: result.skill.id });
  });
  const fromVdt = () => perform(async () => {
    const state = useVdtStudioStore.getState();
    const { activeProjectId: projectId, activeVdtId: vdtId } = state.workspace;
    if (!inVdt || !projectId || !vdtId) return;
    const sourceKey = skillWorkflowSourceKey(state.project);
    const captured = captureCurrentSkillAuthorRequest(state, sourceKey);
    const rootKpi = state.project.graph.nodes.find(node => node.id === state.project.rootNodeId)?.name ?? state.project.name;
    const controller = new AbortController();
    authorController.current = controller;
    const stillCurrent = () => {
      const current = useVdtStudioStore.getState();
      if (!alive.current || controller.signal.aborted || !window.location.pathname.startsWith("/projects/")
        || new URLSearchParams(window.location.search).get("vdt") !== vdtId
        || current.workspace.activeProjectId !== projectId || current.workspace.activeVdtId !== vdtId
        || current.executionSettings !== state.executionSettings) return false;
      try {
        return skillWorkflowSourceKey(current.project) === sourceKey
          && JSON.stringify(captureCurrentSkillAuthorRequest(current, sourceKey).requestProvider) === JSON.stringify(captured.requestProvider);
      } catch { return false; }
    };
    try {
      const context = await getVdtSkillContext(projectId, vdtId, rootKpi);
      if (!stillCurrent()) throw new Error("The tree or execution selection changed. Prepare the draft again.");
      const result = await skillRequest<{ raw: string; warnings: string[] }>("/api/skills/from-vdt", {
        projectId, vdtId, project: { ...state.project, versions: [], scenarios: [], dataSources: [] },
        ...captured.requestProvider
      }, controller.signal);
      if (controller.signal.aborted) return;
      await revalidateSkillWorkflowContext({ projectId, vdtId, rootKpi, context, stillCurrent });
      if (stillCurrent()) setDraft({ name: scalar(result.raw, "title"), description: scalar(result.raw, "description"),
        raw: result.raw, warnings: result.warnings, sourceVdt: { projectId, vdtId, rootKpi } });
    } finally { if (authorController.current === controller) authorController.current = null; }
  });
  const canCreateFromVdt = Boolean(inVdt && project.graph.nodes.length > 1 && project.graph.nodes.length <= 80 && project.graph.nodes.find(node => node.id === project.rootNodeId)?.formula && !generating);
  const visible = filterLibraryCards(skills, search);
  return <section className={styles.panel} data-testid="skills-panel" aria-label="Skill library" aria-busy={busy}>
    <div className={styles.location}><FolderOpen size={20} className={styles.cardIcon} /><div><strong>Skills folder</strong><span title={files?.rootPath}>{files?.rootPath ?? "Loading folder…"}</span></div><Button size="sm" icon={<ExternalLink size={13} />} disabled={busy || !files} onClick={() => { void perform(async () => { await fileAction({ action: "open.folder", folder: "" }); }); }}>Open folder</Button></div>
    <p className={styles.intro}>Choose a skill to edit its Markdown here. You can also open the working file in your usual editor.</p>
    {error ? <div className={styles.error} role="alert">{error}</div> : null}
    {notice ? <div className={styles.notice} role="status"><Check size={14} />{notice}</div> : null}
    {busy ? <p role="status" className={styles.pending}><LoaderCircle size={14} className="animate-spin" />{authorController.current ? "Skill Author is preparing a draft…" : "Working…"}</p> : null}
    <div className={styles.actions}>
      <Button type="button" size="sm" variant="primary" icon={<Plus size={14} />} disabled={busy || !files} onClick={() => openDocument({ kind: "new" })}>New skill</Button>
      <Button type="button" size="sm" icon={<Upload size={14} />} disabled={busy || !files} onClick={() => importPicker.current?.click()}>Import Markdown</Button>
      <input hidden type="file" ref={importPicker} accept=".md,.markdown" aria-label="Choose a Markdown skill" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = "";
        if (file) void importFile(file);
      }} />
      {inVdt ? <Button size="sm" icon={<Sparkles size={14} />} disabled={busy || !files || !canCreateFromVdt || !!draft} title={canCreateFromVdt ? "Create a reusable skill from this VDT" : "A VDT with a root formula and 2–80 nodes is needed"} onClick={() => { void fromVdt(); }}>From this VDT</Button> : null}
    </div>
    {editor && <SkillMarkdownDialog request={editor} rootPath={files?.rootPath} onClose={() => {
      setEditor(undefined);
      void perform(async () => { await refresh(); });
    }} />}
    {draft ? <form className={styles.createForm} onSubmit={event => { event.preventDefault(); void create(); }} aria-label="Create skill">
      <div className={styles.formHeading}><strong>Skill from this VDT</strong><Button type="button" size="icon" variant="ghost" aria-label="Cancel skill creation" icon={<X size={14} />} disabled={busy} onClick={() => setDraft(undefined)} /></div>
      <Field label="Name"><TextInput aria-label="Skill name" autoFocus required maxLength={120} value={draft.name} disabled={busy} placeholder="e.g. Production efficiency" onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
      <Field label="Description"><TextInput aria-label="Skill description" required maxLength={600} value={draft.description} disabled={busy} placeholder="What should this skill help with?" onChange={event => setDraft({ ...draft, description: event.target.value })} /></Field>
      <p className={styles.intro}>Creates a folder with SKILL.md and opens it in your default application. Write and edit its instructions there.</p>
      {draft.warnings?.length ? <p className={styles.error}>{draft.warnings.join(" ")}</p> : null}
      <div className={styles.actions}><Button type="submit" size="sm" variant="primary" disabled={busy || !draft.name.trim() || !draft.description.trim()}>Create and open</Button><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(undefined)}>Cancel</Button></div>
    </form> : null}
    <div className={styles.libraryBar}><span className={styles.intro}>{skills.length} {skills.length === 1 ? "skill" : "skills"}</span><Button size="sm" variant="ghost" aria-label="Refresh skills from disk" disabled={busy} icon={<RefreshCw size={14} />} onClick={() => { void perform(async () => {
      const result = await refresh();
      if (result) setNotice(result.files.issues.length ? "Reloaded skills from disk. Check the files below." : "Reloaded skills from disk. No file issues reported.");
    }); }}>Refresh</Button></div>
    {files?.issues.length ? <details className={styles.fileIssues} open>
      <summary>{files.issues.length} {files.issues.length === 1 ? "file needs" : "files need"} attention</summary>
      {files.issues.map((issue, index) => <div key={index}>
        <span><strong>{issue.path}</strong><br />{issue.message}</span>
        <Button size="icon" variant="ghost" title="Open file to fix" aria-label={`Open ${issue.path}`} icon={<ExternalLink size={13} />} disabled={busy}
          onClick={() => { void perform(async () => { await fileAction({ action: "open.file", filePath: issue.path }); }); }} />
      </div>)}
    </details> : null}
    <div className={styles.search}><Search size={15} /><input aria-label="Search skills" placeholder="Search skills…" value={search} onChange={event => setSearch(event.target.value)} /></div>
    <div className={styles.catalog}>{visible.map(skill => {
      const issue = files?.issues.find(item => item.path === skill.filePath);
      return <div key={skill.id} className={styles.card}>
        <button type="button" className={styles.skillButton} data-testid="skill-library-card" disabled={busy || !!issue}
          aria-haspopup="dialog" onClick={() => openDocument({ kind: "library", skill })} title="Edit Markdown">
          <BookOpen size={17} className={styles.cardIcon} />
          <span className={styles.cardText}>
            <strong>{skill.title} · v{skill.version}</strong>
            {skill.description && <span>{skill.description}</span>}
            <small>{skill.filePath}</small>
            {issue && <span className={styles.error}>{issue.message}</span>}
          </span>
          <Pencil size={13} className={styles.cardIcon} />
        </button>
        <Button type="button" size="icon" variant="ghost" disabled={busy || !!issue} icon={<ExternalLink size={14} />}
          aria-label={`Open ${skill.title} in external editor`} title="Open in your default application" onClick={() => { void openSkill(skill); }} />
      </div>;
    })}</div>
    {!busy && !visible.length ? <div className={styles.empty}><FolderOpen size={25} /><strong>{search.trim() ? "No matching skills" : "Your skills folder is empty"}</strong><p>{search.trim() ? "Try another name or description." : "Create a new skill here, or add a folder with SKILL.md in your file manager."}</p></div> : null}
    <p className={styles.intro}>Changes saved on disk appear here automatically. Each VDT chooses from this same library in Context.</p>
  </section>;
}

function scalar(raw: string, key: string): string { const value = raw.match(new RegExp(`^${key}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? ""; try { const parsed = JSON.parse(value); return typeof parsed === "string" ? parsed : value; } catch { return value; } }
