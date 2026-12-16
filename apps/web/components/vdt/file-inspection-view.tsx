"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, FileSpreadsheet, RefreshCw } from "lucide-react";
import { EXCEL_MIME_TYPE } from "@vdt-studio/vdt-core";
import { Button } from "@/components/ui/button";
import { downloadBinaryFile, getExcelDownloadFilename } from "@/lib/download";
import { sourceEndpoint, type FileHistory, type InspectQuery, type SourceInspection, type SourceRef } from "@/lib/file-inspection";
import { SourceActivity, SourceRows, SourceSummary } from "./file-inspection-details";
import { openFileKpi } from "./file-navigation";
import { useVdtStudioStore } from "./vdt-store";

const tabs = { summary: "KPI summary", rows: "Source rows", activity: "Activity" };
type Tab = keyof typeof tabs;
type InspectionProps = {
  projectId: string;
  source: SourceRef;
  initialVdtId?: string | undefined;
  initialNodeId?: string | undefined;
  initialRevisionId?: string | undefined;
  onBack: () => void;
  onOpen?: (() => void) | undefined;
};

async function requestFile(url: string, signal: AbortSignal) {
  const response = await fetch(url, { cache: "no-store", signal });
  if (response.ok) return response;
  const result = await response.json().catch(() => undefined) as { error?: { message?: string } } | undefined;
  throw new Error(result?.error?.message ?? "Could not read the source file.");
}

function message(error: unknown) {
  return error instanceof Error ? error.message : "Could not review this file.";
}

/** Key both the response and any error to their original request. A slow
 * response from another tree must never fill the current summary or rows. */
function useFileResult<T>(url: string | undefined, refresh: number) {
  const [result, setResult] = useState<{ url: string; refresh: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    void requestFile(url, controller.signal)
      .then(response => response.json() as Promise<T>)
      .then(data => { if (!controller.signal.aborted) setResult({ url, refresh, data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ url, refresh, error: message(error) }); });
    return () => controller.abort();
  }, [url, refresh]);
  return url && result?.url === url && result.refresh === refresh ? result : undefined;
}

export function FileInspectionView({ projectId, source, initialVdtId, initialNodeId, initialRevisionId, onBack, onOpen }: InspectionProps) {
  const base = { projectId, hash: source.hash };
  const [query, setQuery] = useState<InspectQuery>({ ...base, vdtId: initialVdtId, revisionId: initialRevisionId, nodeId: initialNodeId });
  const [tab, setTab] = useState<Tab>(initialVdtId && !initialNodeId ? "summary" : "rows");
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const operation = useRef<AbortController | undefined>(undefined);
  const workspace = useVdtStudioStore(state => state.workspace);
  const editing = workspace.activePanel === "vdt" && workspace.activeProjectId === projectId ? workspace.activeVdtId : undefined;
  const result = useFileResult<SourceInspection>(sourceEndpoint(source.datasetId, "inspect", query), refresh);
  const data = result?.data;
  const tree = data?.tree;
  const pinned = { ...base, vdtId: tree?.vdtId, revisionId: tree?.revisionId };
  const activity = useFileResult<FileHistory>(tab === "activity" && tree ? sourceEndpoint(source.datasetId, "history", pinned) : undefined, refresh);
  const exportable = data && tree && /\.xlsx$/i.test(data.file.name) && data.kpis.some(kpi => kpi.kind === "source" && !kpi.issue)
    && data.trees.some(item => item.vdtId === tree.vdtId && item.attached);
  useEffect(() => () => operation.current?.abort(), []);

  async function perform(work: (signal: AbortSignal) => Promise<void>) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError(undefined);
    try { await work(controller.signal); }
    catch (caught) { if (!controller.signal.aborted) setError(message(caught)); }
    finally {
      operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  function load(next: InspectQuery, panel: Tab) {
    if (operation.current && panel !== tab) return;
    setError(undefined);
    setQuery(next);
    setTab(panel);
    setRefresh(value => value + 1);
  }
  function openKpi(nodeId: string) {
    if (tree) void perform(async signal => {
      await openFileKpi(projectId, tree, nodeId);
      if (!signal.aborted) onOpen?.();
    });
  }
  function verifyWorkbook() {
    if (data && tree && exportable) void perform(async signal => {
      const response = await requestFile(sourceEndpoint(source.datasetId, "verification", pinned), signal);
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (signal.aborted) return;
      const filename = getExcelDownloadFilename(`${data.file.name.replace(/\.xlsx$/i, "")} - VDT ${tree.revisionNo}`);
      downloadBinaryFile(filename, bytes, EXCEL_MIME_TYPE);
    });
  }
  function saveAndReview() {
    void perform(async signal => {
      const state = useVdtStudioStore.getState();
      if (state.workspace.activeProjectId !== projectId || state.workspace.activeVdtId !== query.vdtId ||
          state.workspace.activePanel !== "vdt" || state.isGenerating || state.workspace.isLoading) {
        throw new Error("Please finish editing the selected tree before saving.");
      }
      if (!await state.saveActiveWorkspaceVdt()) {
        throw new Error(useVdtStudioStore.getState().workspace.error ?? "The tree could not be saved.");
      }
      const saved = useVdtStudioStore.getState().workspace;
      if (!signal.aborted && saved.activeProjectId === projectId && saved.activeVdtId === query.vdtId) {
        load({ ...query, revisionId: saved.draftRevisionBase?.expectedHead.activeRevisionId ?? undefined, offset: 0 }, tab);
      }
    });
  }
  const navigation = {
    openKpi,
    openLabel: editing && editing !== tree?.vdtId ? "Save & open KPI" : "Show KPI",
    busy
  };
  return (
    <section className="min-w-0 space-y-4 text-sm text-ink" aria-label="File details" data-testid="source-inspection">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" icon={<ArrowLeft size={14} />} onClick={onBack}>{initialNodeId ? "Back to tree" : "Back to files"}</Button>
        <h3 className="min-w-40 flex-1 break-words text-base font-semibold">{source.name}</h3>
        {data && <a href={data.file.download} download className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-accent hover:underline"><Download size={14} />Download original</a>}
        {exportable && <Button size="sm" disabled={busy} icon={<FileSpreadsheet size={14} />} onClick={verifyWorkbook} data-testid="source-verification">Download verification copy</Button>}
      </div>
      {error && <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-xs text-red-800">{error}</p>}
      {result?.error && <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
        <p role="alert">{result.error}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={() => load({ ...base, vdtId: query.vdtId }, query.vdtId ? "summary" : "rows")}>Reload file</Button>
          {query.vdtId && <Button size="sm" disabled={busy} onClick={() => load(base, "rows")}>View original rows</Button>}
          {editing && editing === query.vdtId && <Button size="sm" disabled={busy} onClick={saveAndReview}>Save tree & review</Button>}
        </div>
      </div>}
      {!result && <p role="status" className="py-6 text-sm text-muted">Reading the saved source…</p>}
      {data && <>
        <div className="space-y-2 rounded-lg border border-line bg-slate-50 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="min-w-0 text-xs font-medium">Tree
              <select className="ml-2 max-w-[80%] rounded-md border border-line bg-white p-1.5" value={tree?.vdtId ?? ""} disabled={busy}
                onChange={event => load({ ...base, vdtId: event.target.value || undefined }, event.target.value ? "summary" : "rows")}>
                <option value="">Original file only</option>
                {data.trees.map(item => <option key={item.vdtId} value={item.vdtId}>{item.name}{item.attached ? "" : " · detached"}</option>)}
              </select>
            </label>
            {tree && <span className="text-xs text-muted">Saved version {tree.revisionNo} · {new Date(tree.createdAt).toLocaleString()}</span>}
            <Button size="sm" variant="ghost" disabled={busy} icon={<RefreshCw size={13} />} onClick={() => load({ ...query, revisionId: undefined }, tab)}>Refresh</Button>
            {editing && editing === tree?.vdtId && <Button size="sm" disabled={busy} onClick={saveAndReview}>Save tree & review</Button>}
          </div>
          <details className="break-all text-xs leading-5 text-muted">
            <summary className="cursor-pointer">Source {data.file.hash.slice(7, 19)} · Uploaded {new Date(data.file.uploadedAt).toLocaleString()}</summary>
            <p>Original · {data.file.name}</p>
            <p>{data.file.hash}</p>
            {tree && <p>Tree revision · {tree.revisionId}</p>}
          </details>
          {tree && <p className="text-xs text-muted">This summary uses the saved tree. Save any recent edits to include them.</p>}
        </div>
        <nav className="flex flex-wrap gap-2" aria-label="File sections">{(Object.keys(tabs) as Tab[]).map(item =>
          <Button key={item} size="sm" variant={tab === item ? "primary" : "ghost"} aria-pressed={item === tab} disabled={busy} onClick={() => setTab(item)}>{tabs[item]}</Button>)}
        </nav>
        {tab === "summary" && <SourceSummary {...navigation} data={data} rows={kpi => load({ ...pinned, nodeId: kpi.nodeId }, "rows")} />}
        {tab === "rows" && <SourceRows {...navigation} data={data} navigate={next => load({ ...pinned, ...next }, "rows")} />}
        {tab === "activity" && (activity?.error ? <p role="alert">{activity.error}</p> : tree && !activity
          ? <p role="status">Reading file activity…</p>
          : <SourceActivity data={data} history={activity?.data} />)}
      </>}
    </section>
  );
}
