"use client";

import type { IncomingKpiOptions, IncomingKpiReview } from "@vdt-studio/data-harness";
import { Button } from "@/components/ui/button";

type ScopeFields = {
  review: IncomingKpiReview;
  options: IncomingKpiOptions;
  running: boolean;
  patch: (change: Partial<IncomingKpiOptions>) => void;
};

const INPUT = "mt-1 w-full min-w-0 rounded-md border border-line bg-white px-2 py-1.5 text-xs text-ink";
const displayValue = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });

export function TransactionScope({ options, review, running, patch }: ScopeFields) {
  const filter = review.suggestedRowFilter;
  if ((!filter && !review.requiresScopeChoice) || options.tableId !== review.options.tableId || options.rowFilter) return null;
  return (
    <div className="mt-2 space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950" data-testid="data-import-scope-choice">
      <p>{filter ? "Only some transactions match the KPI name." : "This ledger contains different accounts. Choose a column and value below to restrict the calculation."} Negative amounts, including returns, reduce the sum.</p>
      <div className="flex flex-wrap gap-2">
        {filter && <Button type="button" size="sm" disabled={running}
          onClick={() => patch({ rowFilter: filter, categoryColumns: options.categoryColumns?.filter(column => column !== filter.column) })}>
          Only {filter.column} = {filter.value}
        </Button>}
        <Button type="button" size="sm" disabled={running || options.rowFilter === null} onClick={() => patch({ rowFilter: null })}>
          {options.rowFilter === null ? "All transactions selected" : "Include all transactions"}
        </Button>
      </div>
    </div>
  );
}

export function CauseGroups({ options, review, running, patch }: ScopeFields) {
  const proposal = review.suggestedClassification;
  const selected = options.classification;
  if ((!proposal && !selected) || options.tableId !== review.options.tableId) return null;
  const levels = options.categoryColumns ?? [];
  // A provider may see only a sample. Make every remaining source cause editable as unclassified.
  const entries = [...(selected?.entries ?? [])];
  if (selected && proposal?.column === selected.column) {
    const assigned = new Set(entries.map(entry => entry.value.trim()));
    for (const { value } of proposal.entries) {
      if (!assigned.has(value)) entries.push({ value, group: "" });
    }
  }
  return (
    <div className="mt-3 border-t border-line pt-3 text-xs leading-5" data-testid="data-import-groups">
      {selected ? (
        <>
          <div className="flex items-center justify-between gap-2">
            <strong>Group by type before {selected.column}</strong>
            <Button type="button" size="sm" disabled={running} onClick={() => patch({ classification: null })}>Remove groups</Button>
          </div>
          <p className="mt-1 text-muted">Review each assignment. A blank type keeps the cause under “Не классифицировано”. Each row counts once.</p>
          <div className="mt-2 max-h-60 space-y-1 overflow-y-auto rounded-md border border-line bg-white p-2">
            {entries.map(({ value, group }, index) => (
              <label className="grid grid-cols-2 items-center gap-3" key={value + index}>
                <span className="break-words">{value}</span>
                <input className={INPUT} aria-label={"Type for " + value} list="incoming-type-values" maxLength={200}
                  value={group} disabled={running} placeholder="Не классифицировано"
                  onChange={event => patch({ classification: { ...selected, entries: entries.map((entry, i) =>
                    i === index ? { ...entry, group: event.target.value } : entry) } })} />
              </label>
            ))}
            <datalist id="incoming-type-values">
              {[...new Set(entries.map(entry => entry.group).filter(Boolean))].map(group => <option value={group} key={group} />)}
            </datalist>
          </div>
        </>
      ) : proposal ? (
        <>
          <p className="mb-1 text-muted">No type column was detected. You can review a suggested group for each value of {proposal.column}.</p>
          <Button type="button" size="sm" disabled={running}
            onClick={() => patch({ classification: proposal, categoryColumns: [proposal.column, ...levels.filter(level => level !== proposal.column)] })}>
            Review suggested groups
          </Button>
        </>
      ) : null}
    </div>
  );
}

export function ReportingPeriod({ options, review, running, patch, columns }: ScopeFields & { columns: string[] }) {
  const { period, normalization, duration } = options;
  const perDay = normalization?.mode === "per_day" ? normalization : undefined;
  if (!perDay && !period) return null;
  const days = period ? (Date.parse(period.end) - Date.parse(period.start)) / 86_400_000 + 1 : 0;
  const column = options.dateColumn;
  const hasDates = options.tableId === review.options.tableId && Boolean(review.dateCandidates?.length);
  return (
    <div className="mt-3 space-y-2 rounded-md border border-line bg-white p-3 text-xs leading-5" data-testid="data-import-period">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="font-semibold">Reporting date column
          <select aria-label="Reporting date column" className={INPUT} value={column ?? ""} disabled={running}
            onChange={event => {
              const next = event.target.value;
              patch({ dateColumn: next || null, dateFormat: review.spreadsheetDateColumns?.includes(next) ? "excel_serial" : "iso" });
            }}>
            <option value="">{duration?.mode === "timestamps" ? "Check interval boundaries" : hasDates ? "Choose a date column" : "Source already covers the period"}</option>
            {columns.map(name => <option value={name} key={name}>{name}</option>)}
          </select>
        </label>
        {column ? <label className="font-semibold">Reporting date format
          <select aria-label="Reporting date format" className={INPUT} disabled={running} value={options.dateFormat ?? "iso"}
            onChange={event => patch({ dateFormat: event.target.value as IncomingKpiOptions["dateFormat"] })}>
            <option value="iso">ISO (YYYY-MM-DD)</option>
            <option value="excel_serial">Excel serial date</option>
            <option value="dmy">Day / month / year</option>
            <option value="mdy">Month / day / year</option>
          </select>
        </label> : null}
      </div>
      {column ? <p>Only rows whose {column} falls within the selected dates are counted. Both dates are inclusive in the source calendar.</p>
        : duration?.mode === "timestamps" ? <p>All selected intervals must fit within this period. Choose a date column to filter before checking intervals.</p>
        : <p className="font-medium text-amber-900">{hasDates ? "Select the date used to include rows in this period."
          : "No reporting date is selected. Confirm that the extract already covers this period. All matching rows will be counted."}</p>}
      {perDay && <p className="text-muted">Count days without events too. Overlapping events add up as equipment time. Use entity-days for an average per machine.</p>}
      {perDay?.basis === "calendar_days" && days > 0 && perDay.denominator !== days ? (
        <Button type="button" size="sm" disabled={running} onClick={() => patch({ normalization: { ...perDay, denominator: days } })}>
          Use {days} calendar {days === 1 ? "day" : "days"}
        </Button>
      ) : null}
    </div>
  );
}

export function ReviewedTotals({ review }: Pick<ScopeFields, "review">) {
  const { summary, excludedPreview, negativePreview } = review;
  return (
    <>
      {summary ? <p className="mt-2 text-sm font-semibold" data-testid="data-import-scope-total">
        Total {displayValue.format(summary.total)} {summary.unit}
        {summary.negativeRows > 0 ? <span className="block text-xs font-normal text-muted">
          Negative entries included in this total · {summary.negativeRows} ({displayValue.format(summary.negativeTotal)} {summary.unit})
        </span> : null}
      </p> : null}
      {negativePreview?.length ? <details className="mt-2 text-xs leading-5" data-testid="data-import-negative-rows">
        <summary className="cursor-pointer font-medium text-accent">Included deductions{negativePreview.length < (summary?.negativeRows ?? 0) ? " (first " + negativePreview.length + ")" : ""}</summary>
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-line p-2">
          {negativePreview.map(item => <li key={item.dataRow} className="break-words">
            Data row {item.dataRow}{item.operation ? " · " + item.operation : ""} · {displayValue.format(item.amount)} {summary?.unit}
          </li>)}
        </ul>
      </details> : null}
      {excludedPreview?.length ? <details className="mt-2 text-xs leading-5" data-testid="data-import-excluded">
        <summary className="cursor-pointer font-medium text-accent">Excluded rows{excludedPreview.length < review.coverage.excludedRows ? " (first " + excludedPreview.length + ")" : ""}</summary>
        <ul className="mt-1 max-h-48 overflow-y-auto rounded-md border border-line p-2">
          {excludedPreview.map(item => <li key={item.dataRow} className="break-words">
            Data row {item.dataRow}{item.event ? " · " + item.event : ""} · {item.column} = {item.value || "(blank)"}
            {item.operation ? " · " + item.operation : ""}{item.amount ? " · " + item.amount : ""} · {item.reason === "period" ? "Outside period" : "Does not match filter"}
          </li>)}
        </ul>
      </details> : null}
    </>
  );
}
