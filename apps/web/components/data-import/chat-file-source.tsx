"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FileSpreadsheet, Paperclip, X } from "lucide-react";
import {
  DATA_FILE_ACCEPT, canAnalyzeProjectFile, listProjectFiles, updateProjectFile, uploadProjectFile,
  type ProjectFileSource
} from "@/lib/project-files-client";
import {
  changeComposerSource, clearComposerSource, currentComposerSource, setComposerSource, subscribeComposerSource,
  type ComposerSource
} from "@/lib/composer-source";
import { Button } from "@/components/ui/button";

export function useComposerSource(projectId?: string, vdtId?: string) {
  // Keep a stale chip visible. The host will reject a detached source instead
  // of silently sending the same prompt with its source removed.
  return useSyncExternalStore(subscribeComposerSource, () => currentComposerSource(projectId, vdtId), () => undefined);
}

export function ComposerFileChip({ source, selected, disabled }: {
  source: ComposerSource;
  selected?: { id: string; name: string } | undefined;
  disabled: boolean;
}) {
  const pinned = source.targetNodeId;
  return <div className="mx-2 mb-1 rounded-lg border border-line p-2 text-xs" data-testid="agent-source-chip">
    <div className="flex items-center gap-1">
      <FileSpreadsheet size={14} aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate font-medium" title={source.displayName}>{source.displayName}</span>
      <button type="button" aria-label="Remove file from this message" disabled={disabled} onClick={() => clearComposerSource(source)}>
        <X size={15} />
      </button>
    </div>
    <select className="mt-1 w-full rounded border border-line p-1 text-xs" aria-label="Use attached file" disabled={disabled}
      value={source.intent === "ask" ? "ask" : pinned ? "target" : "build"}
      onChange={event => changeComposerSource(source, event.target.value === "ask" ? "ask" : "build",
        event.target.value === "target" ? selected?.id : undefined)}>
      <option value="ask">Discuss only · keep tree unchanged</option>
      <option value="build">Build the KPIs named in my message</option>
      {selected || pinned ? <option value="target" disabled={!selected}>
        {pinned && pinned !== selected?.id ? "Previous KPI · select again" : "Use only for " + selected?.name}
      </option> : null}
    </select>
    <p className="mt-1 text-muted">{pinned && pinned !== selected?.id ? "The selection changed. Confirm a new target before sending."
      : source.intent === "ask" ? "The agent can read this source. No tree changes."
        : "Specify the branch, period and units. Other branches keep their methodology."}</p>
    {pinned && pinned !== selected?.id && selected
      ? <button type="button" className="underline" disabled={disabled} onClick={() => changeComposerSource(source, "build", selected.id)}>Use {selected.name}</button> : null}
  </div>;
}

export function ChatFileChooser({ projectId, vdtId, close }: { projectId: string; vdtId: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | undefined>(undefined);
  const [files, setFiles] = useState<ProjectFileSource[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<"ask" | "build">("ask");
  useEffect(() => {
    const request = new AbortController();
    controller.current = request;
    const modal = dialog.current;
    modal?.showModal();
    void listProjectFiles(projectId, request.signal).then(next => {
      if (!request.signal.aborted) setFiles(next.filter(file => !file.archived && canAnalyzeProjectFile(file)));
    }).catch(failure => {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not list files.");
    });
    return () => { request.abort(); modal?.close(); };
  }, [projectId, vdtId]);
  async function choose(candidate: File | ProjectFileSource) {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || busy) return;
    setBusy(true);
    setError("");
    try {
      if (candidate instanceof File && !DATA_FILE_ACCEPT.split(",").some(ext => candidate.name.toLowerCase().endsWith(ext))) {
        throw new Error("Choose a supported table or workbook.");
      }
      const file = candidate instanceof File ? await uploadProjectFile(projectId, candidate, vdtId, signal) : candidate;
      if (!file.vdtIds.includes(vdtId)) {
        await updateProjectFile(projectId, file.datasetId, { action: "attach", vdtId }, signal);
      }
      if (!signal.aborted) {
        setComposerSource(projectId, vdtId, file, intent);
        close();
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof Error ? failure.message : "Could not attach this file.");
    } finally { if (!signal.aborted) setBusy(false); }
  }
  return <dialog ref={dialog} className="m-auto w-[min(460px,92vw)] rounded-xl bg-white p-5 text-ink shadow-xl backdrop:bg-black/25"
    aria-label="Attach a source to this conversation" onCancel={close} data-testid="agent-source-picker">
    <header className="flex items-center justify-between">
      <h2 className="text-base font-semibold">Attach a data file</h2>
      <Button type="button" variant="ghost" aria-label="Close source picker" onClick={close} icon={<X size={16} />} />
    </header>
    <p className="my-3 text-xs leading-5 text-muted">The original stays in project Files. Attaching it to this tree lets the selected agent read its data when you send a message.</p>
    <fieldset className="mb-4 space-y-2 text-sm" disabled={busy}>
      <legend className="mb-2 font-medium">For my next message</legend>
      <label className="flex items-center gap-2"><input type="radio" name="source-purpose" checked={intent === "ask"} onChange={() => setIntent("ask")} />Discuss the file without editing</label>
      <label className="flex items-center gap-2"><input type="radio" name="source-purpose" checked={intent === "build"} onChange={() => setIntent("build")} />Build a tree or update a branch</label>
    </fieldset>
    <label className="block text-sm font-medium">Upload from computer
      <input type="file" className="mt-1 block w-full rounded border border-line p-2 text-xs" disabled={busy} accept={DATA_FILE_ACCEPT}
        onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) void choose(file); }} />
    </label>
    <h3 className="mb-1 mt-4 text-sm font-medium">Reuse a project file</h3>
    <div className="max-h-56 overflow-y-auto">
      {files?.map(file => <button type="button" disabled={busy} key={file.datasetId} onClick={() => void choose(file)}
        className="flex w-full items-center gap-2 rounded p-2 text-left text-xs hover:bg-slate-100">
        <Paperclip size={14} aria-hidden="true" />
        <span className="min-w-0 flex-1 break-words">{file.displayName}</span>
        {file.vdtIds.includes(vdtId) && <span className="text-muted">Attached</span>}
      </button>)}
      {files?.length === 0 && <p className="text-xs text-muted">No supported data files in this project yet.</p>}
      {busy || (!files && !error) ? <p role="status" className="text-xs text-muted">{busy ? "Attaching…" : "Loading…"}</p> : null}
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  </dialog>;
}
