import { ArrowUpRight, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SOURCE_PAGE_SIZE, type FileHistory, type FileRowScope, type SourceInspection, type SourceKpi } from "@/lib/file-inspection";

const reason = {
  included: "Included",
  category: "Other category",
  period: "Outside period",
  filter: "Filtered out"
};
const kindLabel = { source: "Source", subtotal: "Subtotal", dependent: "Calculated" };
const heading = "border-b border-line bg-slate-50 px-3 py-2 font-medium text-muted";
const select = "max-w-full rounded-lg border border-line bg-white px-2 py-1.5 text-xs text-ink";
const number = (value: number | null) => value === null ? "—" : value.toLocaleString(undefined, { maximumSignificantDigits: 15 });
const sheetLabel = (data: SourceInspection, kpi: SourceKpi) => data.tables.find(table => table.tableId === kpi.tableId)?.name;
type Navigation = {
  data: SourceInspection;
  openKpi: (nodeId: string) => void;
  openLabel: string;
  busy: boolean;
};

function Calculation({ kpi }: { kpi: SourceKpi }) {
  if (kpi.issue) return <p className="mt-1 text-amber-800">{kpi.issue}</p>;
  return (
    <details className="mt-1 break-words text-xs leading-5 text-muted">
      <summary className="cursor-pointer text-accent">How this was calculated</summary>
      <p>{kpi.calculation}</p>
      <ol className="list-decimal pl-4">{kpi.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
    </details>
  );
}

export function SourceSummary({ data, rows, openKpi, openLabel, busy }: Navigation & { rows: (kpi: SourceKpi) => void }) {
  if (!data.kpis.length) return <p className="rounded-lg border border-dashed border-line p-5 text-sm text-muted">
    {data.tree ? "No saved KPI calculations use this file in the selected tree. You can still review the source rows and activity." : "Select a linked tree to check its saved KPI values against this file."}
  </p>;
  return (
    <div className="space-y-2">
      <p className="text-xs leading-5 text-muted">Differences show the recalculated value minus the saved value. Open a row count to check which records contributed.</p>
      <div className="overflow-auto rounded-lg border border-line">
        <table aria-label="KPI reconciliation" className="w-full text-right text-xs tabular-nums">
          <thead><tr>{["KPI", "Unit", "Saved", "Recalculated", "Difference", "Source rows", "Tree"].map(label =>
            <th key={label} scope="col" className={heading + " whitespace-nowrap first:text-left"}>{label}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">
            {data.kpis.map(kpi => (
              <tr key={kpi.nodeId} className="align-top">
                <th scope="row" className="min-w-44 max-w-xs break-words px-3 py-3 text-left font-normal">
                  <span className="font-medium text-ink">{kpi.name}</span>
                  <div className="mt-1 text-muted">{[kindLabel[kpi.kind], sheetLabel(data, kpi)].filter(Boolean).join(" · ")}</div>
                  <Calculation kpi={kpi} />
                </th>
                <td className="px-3 py-3">{kpi.unit}</td>
                <td className="px-3 py-3">{number(kpi.savedValue)}</td>
                <td className="px-3 py-3">{number(kpi.calculatedValue)}</td>
                <td className={kpi.difference ? "bg-amber-50 px-3 py-3 font-medium text-amber-900" : "px-3 py-3"}>{number(kpi.difference)}</td>
                <td className="whitespace-nowrap p-1.5">
                  {kpi.tableId && !kpi.issue
                    ? <Button size="sm" variant="ghost" className="text-accent" aria-label={`View source rows for ${kpi.name}`} icon={<Rows3 size={13} />} onClick={() => rows(kpi)}>{kpi.included} of {kpi.total}</Button>
                    : "—"}
                </td>
                <td className="whitespace-nowrap p-1.5">
                  <Button size="sm" disabled={busy} onClick={() => openKpi(kpi.nodeId)} aria-label={`${openLabel} · ${kpi.name}`} icon={<ArrowUpRight size={13} />}>{openLabel}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

type RowQuery = { tableId?: string | undefined; nodeId?: string | undefined; scope?: FileRowScope; offset?: number };
export function SourceRows({ data, navigate, openKpi, openLabel, busy }: Navigation & { navigate: (query: RowQuery) => void }) {
  const { page, tables, kpis } = data;
  const { offset, total } = page;
  const kpi = kpis.find(item => item.nodeId === page.nodeId);
  const turnPage = (value: number) => navigate({ nodeId: page.nodeId, tableId: page.tableId, scope: page.scope, offset: value });
  return (
    <section aria-label="Source data" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className={select} aria-label="Sheet or table" value={page.tableId} onChange={event => navigate({ tableId: event.target.value })}>
          {tables.map(table => <option key={table.tableId} value={table.tableId}>{table.name} · {table.rowCount} rows</option>)}
        </select>
        {kpis.length > 0 && <select className={select} aria-label="Trace a KPI" value={page.nodeId ?? ""}
          onChange={event => navigate(event.target.value ? { nodeId: event.target.value } : { tableId: page.tableId })}>
          <option value="">All source rows</option>
          {kpis.filter(item => item.tableId && !item.issue).map(item => <option key={item.nodeId} value={item.nodeId}>{item.name} · {sheetLabel(data, item)}</option>)}
        </select>}
        {kpi && <>
          <select className={select} aria-label="Row filter" value={page.scope} onChange={event => navigate({ nodeId: kpi.nodeId, scope: event.target.value as FileRowScope })}>
            <option value="included">Included ({kpi.included})</option>
            <option value="excluded">Excluded ({kpi.total - kpi.included})</option>
            <option value="all">All with reasons ({kpi.total})</option>
          </select>
          <Button size="sm" disabled={busy} onClick={() => openKpi(kpi.nodeId)} icon={<ArrowUpRight size={13} />}>{openLabel}</Button>
        </>}
      </div>
      {kpi && <div className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-ink">
        <strong>{kpi.name}</strong> · Saved {number(kpi.savedValue)} {kpi.unit} · Recalculated {number(kpi.calculatedValue)} {kpi.unit} · Difference {number(kpi.difference)}
        <Calculation kpi={kpi} />
      </div>}
      <div className="max-h-[45vh] overflow-auto rounded-lg border border-line">
        <table className="w-full text-left text-xs" aria-label="Original file rows">
          <thead className="sticky top-0"><tr>
            <th scope="col" className={heading}>Row</th>
            {kpi && <th scope="col" className={heading}>Selection</th>}
            {page.columns.map(column => <th key={column} scope="col" className={heading}>{column}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-line">
            {page.rows.map(row => (
              <tr key={row.number} className="align-top hover:bg-slate-50">
                <th scope="row" className="px-3 py-2 font-normal tabular-nums text-muted">{row.number}</th>
                {row.status && <td className={row.status === "included" ? "whitespace-nowrap px-3 py-2 text-emerald-800" : "whitespace-nowrap px-3 py-2 text-muted"}>{reason[row.status]}</td>}
                {row.cells.map((value, index) => <td key={index} className="min-w-20 max-w-xs whitespace-pre-wrap break-words px-3 py-2 text-ink">{value}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!total && <p className="p-4 text-sm text-muted">No rows match this selection.</p>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted" role="status">{total ? `${offset + 1}–${offset + page.rows.length} of ${total}` : "0 rows"}</span>
        <Button size="sm" disabled={!offset} onClick={() => turnPage(Math.max(0, offset - SOURCE_PAGE_SIZE))}>Previous</Button>
        <Button size="sm" disabled={offset + page.rows.length >= total} onClick={() => turnPage(offset + SOURCE_PAGE_SIZE)}>Next</Button>
      </div>
    </section>
  );
}

export function SourceActivity({ data, history }: { data: SourceInspection; history?: FileHistory | undefined }) {
  return (
    <section className="space-y-3 text-xs leading-5 text-muted" aria-label="File activity">
      <p>Import previews and agent operations are listed separately from the saved values in KPI summary. {history?.truncated && "Showing recent operations only."}</p>
      {data.tree && data.kpis.length > 0 && <details className="rounded-lg border border-line p-3">
        <summary className="cursor-pointer font-medium text-ink">Saved calculations · version {data.tree.revisionNo} · {new Date(data.tree.createdAt).toLocaleString()}</summary>
        {data.kpis.filter(kpi => kpi.kind === "source").map(kpi => (
          <div key={kpi.nodeId} className="mt-2 break-words">
            <strong>{kpi.name}</strong> · {sheetLabel(data, kpi)} · {kpi.included} of {kpi.total} rows · {kpi.unit}
            <Calculation kpi={kpi} />
          </div>
        ))}
      </details>}
      {data.tree && !history?.actions.length && <p>No recorded operations for this tree and file version.</p>}
      <ol className="divide-y divide-line rounded-lg border border-line">
        {history?.actions.map((action, index) => (
          <li key={index} className="break-words px-3 py-2">
            <span className="font-medium text-ink">{action.actor} · {action.title}</span>
            <time className="ml-2" dateTime={action.at}>{new Date(action.at).toLocaleString()}</time>
            <p>{action.detail}</p>
            {action.decision && <details><summary className="cursor-pointer">Revision ID</summary><code>{action.decision.revisionId}</code></details>}
            {action.steps.length > 0 && <ol className="list-decimal pl-4">{action.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>}
          </li>
        ))}
        <li className="break-words px-3 py-2">
          <span className="font-medium text-ink">Uploaded {data.file.name}</span>
          <time className="ml-2" dateTime={data.file.uploadedAt}>{new Date(data.file.uploadedAt).toLocaleString()}</time>
        </li>
      </ol>
    </section>
  );
}
