import type { VdtIncomingKpiLineage } from "@vdt-studio/vdt-core";
import type { DataTable } from "./index";
import type { IncomingKpiOptions } from "./incoming-kpi-breakdown";

export const DAY_MS = 86_400_000;
export const UNCLASSIFIED = "Не классифицировано";
export type IncomingRowExclusion = { index: number; reason: "filter" | "period" | "category" };
type ColumnValue = { column: string; value: string };
type Row = DataTable["rows"][number];

export function validCalendarDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}

export function validPeriod(period: IncomingKpiOptions["period"]): period is NonNullable<IncomingKpiOptions["period"]> {
  return !!period && validCalendarDate(period.start) && validCalendarDate(period.end) && period.start <= period.end;
}

export function dateCandidates(table: DataTable): string[] {
  return table.columns.filter(column => {
    if (table.columnEncodings?.[column] === "excel_datetime" || /(?:^|[\s_.-])(?:date|datetime|дата)(?:$|[\s_.-])/iu.test(column)) return true;
    // Accept a column of actual calendar dates, never arbitrary numeric IDs.
    let seen = false;
    for (const row of table.rows) {
      const value = row[column]?.trim();
      if (!value) continue;
      if (!/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4})(?:$|[ T]\d{1,2}:\d{2})/u.test(value)) return false;
      seen = true;
    }
    return seen;
  });
}

/** Calendar day as written in the original report. Never shift an explicit local day to the host's timezone. */
function readCalendarDate(raw: string, format: IncomingKpiOptions["dateFormat"], excelDateSystem: DataTable["excelDateSystem"]): string | undefined {
  const value = raw.trim();
  if (format === "excel_serial") {
    if (!/^\d+(?:\.\d+)?$/.test(value)) return undefined;
    const day = Math.floor(Number(value));
    if (day < (excelDateSystem === "1904" ? 0 : 61) || day > 2_958_465) return undefined;
    const iso = new Date((day - (excelDateSystem === "1904" ? 24_107 : 25_569)) * DAY_MS).toISOString().slice(0, 10);
    return validCalendarDate(iso) ? iso : undefined;
  }
  const match = /^(\S+?)(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/u.exec(value);
  if (!match) return undefined;
  let day = match[1]!;
  if (format === "dmy" || format === "mdy") {
    const parts = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/u.exec(day);
    if (!parts) return undefined;
    day = [parts[3], parts[format === "dmy" ? 2 : 1]!.padStart(2, "0"), parts[format === "dmy" ? 1 : 2]!.padStart(2, "0")].join("-");
  }
  return validCalendarDate(day) ? day : undefined;
}

/** Use an interval endpoint for recorded numeric durations only when either
 * endpoint selects exactly the same events. A boundary crossing needs review. */
export function reportingDateColumn(table: DataTable, candidates: string[], options: IncomingKpiOptions) {
  if (candidates.length === 1) return candidates[0];
  const { period, rowFilter } = options;
  if (candidates.length !== 2 || !validPeriod(period)) return undefined;
  const start = candidates.find(name => /^(start|begin|начало)(?:$|[ _-])/iu.test(name));
  const end = candidates.find(name => /^(end|finish|конец|окончание)(?:$|[ _-])/iu.test(name));
  if (!start || !end) return undefined;
  const day = (row: Row, column: string) => readCalendarDate(row[column] ?? "",
    options.dateFormat ?? (table.columnEncodings?.[column] === "excel_datetime" ? "excel_serial" : "iso"), table.excelDateSystem);
  for (const row of table.rows) {
    if (rowFilter && (row[rowFilter.column] ?? "").trim() !== rowFilter.value.trim()) continue;
    const a = day(row, start);
    const b = day(row, end);
    if (!a || !b || a > b) return undefined;
    if (b < period.start || a > period.end) continue;
    if (a < period.start || b > period.end) return undefined;
  }
  return start;
}

/** An exact source label can suggest a subset. The reviewer still decides whether all rows belong. */
export function suggestScope(table: DataTable, targetName: string): ColumnValue | undefined {
  const name = targetName.trim().toLowerCase();
  if (!name || name.length > 2000) return undefined;
  const matches: ColumnValue[] = [];
  for (const column of table.columns) {
    const candidates = new Set<string>();
    let other = false;
    for (const row of table.rows) {
      const value = row[column]?.trim();
      if (value && value.toLowerCase() === name) candidates.add(value);
      else other = true;
    }
    if (other && candidates.size === 1) matches.push({ column, value: [...candidates][0]! });
  }
  return matches.length === 1 ? matches[0] : undefined;
}

/** A mixed ledger needs a scope decision even if a name has no unique, exact source match. */
export function transactionColumns(table: DataTable) {
  const operation = table.columns.find(name => /^(?:операция|вид операции|тип операции|operation|transaction[ _]type)$/iu.test(name));
  const accounts = table.columns.filter(name => /^(?:статья|сч[ёе]т|вид дохода|account|account[ _]type|line[ _]item)$/iu.test(name));
  const mixed = operation && accounts.some(column => new Set(table.rows.map(row => row[column]?.trim())).size > 1);
  const segments = table.columns.filter(name => /^(?:сегмент|segment)$/iu.test(name));
  return { operation, mixed: Boolean(mixed), segment: segments.length === 1 ? segments[0] : undefined };
}

export function selectIncomingRows(table: DataTable, options: IncomingKpiOptions) {
  const indexes: number[] = [];
  const excludedRows: IncomingRowExclusion[] = [];
  const errors: string[] = [];
  const { rowFilter, period, dateColumn } = options;
  const dated = !!dateColumn && validPeriod(period);
  if (rowFilter && !table.columns.includes(rowFilter.column)) errors.push("The row filter column does not exist in the selected table.");
  if (rowFilter && !rowFilter.value.trim()) errors.push("Enter a nonblank row filter value or select all rows.");
  if (dateColumn && !table.columns.includes(dateColumn)) errors.push("The reporting date column does not exist in the selected table.");
  if (dated && table.xlsxDateColumns?.some(([column, encoding]) => column === dateColumn && encoding === "ambiguous_excel_dates")) {
    errors.push("The reporting column contains mixed Excel date formats. Use a column with consistent calendar dates.");
  }
  if (dated && options.duration?.mode === "column" && dateColumn === options.duration.column) {
    errors.push("The reporting date and value must come from different columns.");
  }
  const invalidDates: number[] = [];
  if (!errors.length) {
    for (const [index, row] of table.rows.entries()) {
      if (rowFilter && (row[rowFilter.column] ?? "").trim() !== rowFilter.value.trim()) {
        excludedRows.push({ index, reason: "filter" });
        continue;
      }
      if (dated) {
        const day = readCalendarDate(row[dateColumn] ?? "", options.dateFormat, table.excelDateSystem);
        if (!day) {
          invalidDates.push(index + 1);
          continue;
        }
        if (day < period.start || day > period.end) {
          excludedRows.push({ index, reason: "period" });
          continue;
        }
      }
      indexes.push(index);
    }
    if (invalidDates.length) {
      errors.push('Missing or invalid reporting dates in "' + dateColumn + '" on data rows ' + invalidDates.slice(0, 5).join(", ")
        + (invalidDates.length > 5 ? "…" : "") + ". Check the date column and format. No partial result was calculated.");
    } else if (table.rows.length && !indexes.length) {
      errors.push(dated ? "No rows match this filter and reporting period. Check the selected values and dates."
        : "No rows match this filter. Check the value and letter case or select all rows.");
    }
  }
  return { indexes, excludedRows, errors };
}

function explicitType(value: string): string {
  const label = value.toLowerCase();
  // Suggest an explicitly named plan status only. A machine part or fault does not imply it.
  if (/(^|[^\p{L}])(?:вне[ -]?планов\p{L}*|не[ -]?планов\p{L}*|аварийн\p{L}*)(?:$|[^\p{L}])/u.test(label)) return "Внеплановые";
  if (/(^|[^\p{L}])(?:ппр|планов\p{L}*)(?:$|[^\p{L}])/u.test(label)) return "Плановые";
  if (/\b(?:unplanned|unscheduled|not (?:planned|scheduled))\b/u.test(label)) return "Unplanned";
  if (/\b(?:planned|scheduled)\b/u.test(label)) return "Planned";
  return "";
}

export function suggestClassification(table: DataTable, options: IncomingKpiOptions) {
  const reasons = table.columns.filter(name => /^(?:(?:downtime|event)[ _])?(?:reason|cause|причина|причины)(?:$|[\s_-])/iu.test(name));
  const hasType = table.columns.some(name => /^(?:(?:downtime|event)[ _])?(?:type|kind|group|тип|вид|группа)(?:$|[\s_-])/iu.test(name));
  const measuresTime = options.duration?.mode === "timestamps" || options.duration?.mode === "column" && options.duration.unit !== "target";
  const singleCategory = measuresTime && options.categoryColumns?.length === 1 ? options.categoryColumns[0] : undefined;
  const column = options.classification?.column ?? (!hasType ? reasons.length === 1 ? reasons[0] : singleCategory : undefined);
  if (!column || !table.columns.includes(column)) return undefined;
  const values = new Set<string>();
  for (const row of table.rows) {
    const value = row[column]?.trim() ?? "";
    if (value.length > 2000) return undefined;
    if (value) values.add(value);
    if (values.size > 200) return undefined;
  }
  if (!values.size) return undefined;
  return { column, entries: [...values].map(value => ({ value, group: explicitType(value) })) };
}

export function compileClassification(table: DataTable, classification: IncomingKpiOptions["classification"]): {
  error?: string; mapped?: (row: Row) => ColumnValue;
} {
  if (!classification) return {};
  const { column, entries } = classification;
  if (!table.columns.includes(column)) return { error: "Choose a classification column from the selected table." };
  const source = new Set(table.rows.map(row => (row[column] ?? "").trim()));
  const groups = new Map<string, string>();
  for (const entry of entries) {
    const value = entry.value.trim();
    if (groups.has(value)) return { error: "Each cause must have just one group. Resolve the duplicated classification." };
    if (!value || !source.has(value)) return { error: "A mapped cause is absent from this source. Review the classification again." };
    groups.set(value, entry.group.trim());
  }
  return { mapped: row => ({ column: "Group of " + column, value: groups.get((row[column] ?? "").trim()) || UNCLASSIFIED }) };
}

export function categoryPath(row: Row, categoryColumns: string[], mapped?: (row: Row) => ColumnValue): VdtIncomingKpiLineage["path"] {
  const path = categoryColumns.map(column => ({ column, value: (row[column] ?? "").trim() }));
  if (mapped) path.unshift(mapped(row));
  return path;
}
