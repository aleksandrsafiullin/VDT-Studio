"use client";

import { useEffect, useId, useRef, useState } from "react";
import { BookOpen, Download, ExternalLink, FolderOpen, Pencil, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { downloadBinaryFile, getVdtDownloadFilename } from "@/lib/download";
import { NEW_SKILL_MARKDOWN, skillRequest, skillsChanged, type SkillCard, type SkillDocument } from "@/lib/skills-client";
import { readTreeSkill, readWorkingSkill, saveSkillMarkdown, skillFileLocation, type SkillImport, type WorkingSkillDocument } from "@/lib/skill-markdown";
import { newSkillWorkingMarkdown, skillDraftInstructions } from "./skill-workflow-dialog";
import styles from "./skill-markdown-dialog.module.css";

export type SkillEditorRequest =
  | { kind: "tree"; skill: SkillCard; mode: "read" | "edit"; suggested?: boolean }
  | { kind: "library"; skill: SkillCard }
  | { kind: "new" }
  | { kind: "import"; file: SkillImport };

const message = (error: unknown) => error instanceof Error ? error.message : "Could not open the skill. Refresh the library.";

export function TreeSkillReader({ skill, suggested = false }: { skill: SkillDocument; suggested?: boolean }) {
  const [fullText, setFullText] = useState(false);
  return <>
    <div className={styles.line}>
      <strong>{suggested ? "Suggested version" : "Tree version"} · v{skill.version}</strong>
      <button type="button" aria-pressed={fullText} onClick={() => setFullText(value => !value)}>
        {fullText ? "Show instructions" : "Show full Markdown"}
      </button>
    </div>
    <pre className={styles.reader} tabIndex={0} data-testid="tree-skill-markdown">{fullText ? skill.raw : skillDraftInstructions(skill.raw)}</pre>
  </>;
}

export function SkillMarkdownDialog({ request, onClose, rootPath }: {
  request: SkillEditorRequest;
  onClose: () => void;
  rootPath?: string | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null), titleId = useId();
  const pin = request.kind === "tree" ? request.skill : undefined;
  const suggested = request.kind === "tree" && !!request.suggested;
  const card = request.kind === "library" ? request.skill : pin;
  const file = request.kind === "import" ? request.file : undefined;
  const [reading, setReading] = useState(request.kind === "tree" && request.mode === "read");
  const [pinned, setPinned] = useState<SkillDocument>();
  const [working, setWorking] = useState<WorkingSkillDocument>();
  const [text, setText] = useState(file?.text ?? "");
  const [name, setName] = useState(file?.name ?? ""), [description, setDescription] = useState("");
  const [busy, setBusy] = useState(Boolean(card)), active = useRef(Boolean(card));
  const [issue, setIssue] = useState<string>(), [pinIssue, setPinIssue] = useState<string>();
  const [notice, setNotice] = useState<string>(), [error, setError] = useState<string>();
  const [discard, setDiscard] = useState<"close" | "reload">();
  const creating = !card && !working;
  const needsHeader = creating && (request.kind === "new" || file?.name !== undefined);
  const dirty = text !== (working?.raw ?? file?.text ?? "") || (creating && (name !== (file?.name ?? "") || !!description));
  const folder = working?.rootPath ?? rootPath;
  const title = (reading ? pinned?.title : working?.title) ?? card?.title ?? (file ? "Import Markdown" : "New skill");
  const different = Boolean(pin && working && (pin.contentHash !== working.contentHash || pin.version !== working.version));

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    if (!card) return;
    let current = true;
    // A missing or invalid working file must never make a pinned tree unreadable.
    const immutable = pin && readTreeSkill(pin).then(result => {
      if (current) setPinned(result);
    }).catch(reason => { if (current) setPinIssue(message(reason)); });
    const latest = readWorkingSkill(card.id).then(document => {
      if (current) { setWorking(document); setText(document.raw); }
    }).catch(reason => { if (current) setIssue(message(reason)); });
    void Promise.all([immutable, latest]).then(() => {
      if (current) { active.current = false; setBusy(false); }
    });
    return () => { current = false; };
  }, [card, pin]);

  const perform = async (work: () => Promise<void>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true); setNotice(undefined); setError(undefined); setDiscard(undefined);
    try { await work(); }
    catch (failure) { setError(message(failure)); }
    finally { active.current = false; setBusy(false); }
  };

  const reload = () => perform(async () => {
    const id = working?.id ?? card?.id;
    if (!id) return;
    const next = await readWorkingSkill(id);
    setWorking(next); setText(next.raw); setIssue(undefined);
    setNotice(`Loaded v${next.version} from disk.`);
    skillsChanged();
  });

  const save = () => perform(async () => {
    if (!creating && !working) return;
    const raw = needsHeader ? newSkillWorkingMarkdown(NEW_SKILL_MARKDOWN, name, description, text) : text;
    const next = await saveSkillMarkdown(raw, working);
    setWorking(next); setText(next.raw); setIssue(undefined);
    setNotice(`Saved ${next.title} · v${next.version}. Tree selections are unchanged.`);
    skillsChanged();
  });

  const open = (action: "folder" | "editor") => perform(async () => {
    await skillRequest("/api/skills/files", action === "folder"
      ? { action: "open.folder", folder: "" }
      : { action: "open.skill", id: working!.id });
    if (action === "editor") setNotice("After saving in your external editor, use Reload from disk here.");
  });

  function confirm(action: "close" | "reload") {
    if (action === "close") onClose();
    else void reload();
  }

  function ask(action: "close" | "reload") {
    if (active.current) return;
    if (dirty) setDiscard(action);
    else confirm(action);
  }

  const actionsDisabled = busy || Boolean(discard);
  const canSave = !actionsDisabled && !reading && text.trim() && (creating || (working && dirty))
    && (!needsHeader || (name.trim() && description.trim()));

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId} data-testid="skill-markdown-dialog"
    onInput={() => setNotice(undefined)}
    onKeyDown={event => { if (event.key === "Escape" || event.key === "Tab") event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); if (discard) setDiscard(undefined); else ask("close"); }}>
    <header className={styles.header}>
      <div>
        <span className={styles.caption}><BookOpen size={14} /> Skill library</span>
        <h2 id={titleId}>{title}</h2>
      </div>
      <Button type="button" size="icon" variant="ghost" aria-label="Close Markdown" disabled={actionsDisabled}
        icon={<X size={16} />} onClick={() => ask("close")} />
    </header>
    <div className={styles.body}>
      {folder && <div className={styles.path}>
        <code>{working ? skillFileLocation(folder, working.filePath) : folder}</code>
        <Button type="button" size="sm" variant="ghost" disabled={actionsDisabled} icon={<FolderOpen size={14} />}
          onClick={() => { void open("folder"); }}>Open folder</Button>
      </div>}
      {pin && <div className={styles.row} role="group" aria-label="Skill document">
        <Button type="button" size="sm" variant={reading ? "primary" : "secondary"} disabled={actionsDisabled}
          aria-pressed={reading} icon={<BookOpen size={13} />} onClick={() => setReading(true)}>{suggested ? "Suggestion" : "Tree"} · v{pin.version}</Button>
        <Button type="button" size="sm" variant={reading ? "secondary" : "primary"} disabled={actionsDisabled || !working}
          aria-pressed={!reading} icon={<Pencil size={13} />} onClick={() => setReading(false)}>
          Edit library{working ? ` · v${working.version}` : ""}{!creating && dirty ? " (unsaved)" : ""}
        </Button>
      </div>}
      {different && <p className={styles.note}>{suggested ? "Context suggests" : "The tree uses"} v{pin!.version}. The library has v{working!.version}. Choose a different version in Context to change this tree.</p>}
      {issue && <p role="alert" className={styles.error}>{issue}</p>}
      {reading && pinIssue && <p role="alert" className={styles.error}>{pinIssue}</p>}
      {reading && pinned && <TreeSkillReader skill={pinned} suggested={suggested} />}
      {!reading && (working || creating) && <>
        {file && creating && <p className={styles.note}>Review <strong>{file.filename}</strong> before adding it to your library. The original file stays unchanged.</p>}
        {needsHeader && <div className={styles.fields}>
          <Field label="Name"><TextInput aria-label="Skill name" value={name} maxLength={120} disabled={actionsDisabled}
            placeholder="e.g. Excavation" onChange={event => setName(event.target.value)} /></Field>
          <Field label="Description"><TextInput aria-label="Skill description" value={description} maxLength={600} disabled={actionsDisabled}
            placeholder="When should the agent use this method?" onChange={event => setDescription(event.target.value)} /></Field>
        </div>}
        <div className={styles.line}>
          <label htmlFor={`${titleId}-raw`}>{working ? `Library · v${working.version}` : needsHeader ? "Instructions" : "File contents"} · Markdown{dirty && " (unsaved)"}</label>
          <span>{new TextEncoder().encode(text).length.toLocaleString()} bytes</span>
        </div>
        <TextArea id={`${titleId}-raw`} className={styles.source} value={text} disabled={actionsDisabled} spellCheck={false}
          rows={14} data-testid="skill-markdown-source" onChange={event => setText(event.target.value)}
          placeholder="Describe the KPIs, formulas, units and checks to use. Keep actual project values out of the skill." />
        <p className={styles.help}>{working ? "Leave the id and name unchanged. Save to create a library version. Existing trees keep their selected versions."
          : needsHeader ? "The name and description will become the YAML header of a new SKILL.md package."
            : "The YAML header needs a unique name and a description or a complete VDT skill definition."}</p>
      </>}
    </div>
    <footer className={styles.footer}>
      {busy && <p role="status" className={styles.help}>Working…</p>}
      {notice && <p role="status" className={styles.notice}>{notice}</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {discard ? <div className={styles.row}>
        <span role="alert">Discard your unsaved changes?</span>
        <Button type="button" size="sm" onClick={() => setDiscard(undefined)}>Keep editing</Button>
        <Button type="button" size="sm" variant="danger" onClick={() => confirm(discard)}>{discard === "close" ? "Discard and close" : "Discard and reload"}</Button>
      </div> : <div className={styles.row}>
        {!creating && <Button type="button" size="sm" variant="ghost" icon={<RefreshCw size={13} />} disabled={busy}
          onClick={() => ask("reload")}>Reload from disk</Button>}
        {working && <Button type="button" size="sm" variant="ghost" icon={<ExternalLink size={13} />} disabled={busy}
          onClick={() => { void open("editor"); }}>Open in editor</Button>}
        {dirty && !creating && <Button type="button" size="sm" variant="ghost" icon={<Download size={13} />} disabled={busy}
          onClick={() => downloadBinaryFile(getVdtDownloadFilename(title, "md"), new TextEncoder().encode(text), "text/markdown")}>Download draft</Button>}
        <span className={styles.spacer} />
        <Button type="button" size="sm" disabled={busy} onClick={() => ask("close")}>Close</Button>
        {!reading && <Button type="button" size="sm" variant="primary" disabled={!canSave} onClick={() => { void save(); }}>
          {creating ? file ? "Import skill" : "Create skill" : "Save new version"}
        </Button>}
      </div>}
    </footer>
  </dialog>;
}
