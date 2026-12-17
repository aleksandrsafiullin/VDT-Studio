import type { DataTable } from "@vdt-studio/data-harness";
import type { VdtIncomingKpiLineage } from "@vdt-studio/vdt-core";
import type { FileProofKpi } from "./file-proof";
import { DataApiError } from "./store";

export function unsupported(message: string): never {
  throw new DataApiError(message, 422, "DATA_VERIFICATION_UNSUPPORTED");
}

function columnName(table: DataTable, field: string) {
  let n = table.sourceColumns?.[table.columns.indexOf(field)];
  if (!n || !Number.isSafeInteger(n) || n > 16_384 || n < 1) unsupported("The original Excel column is unavailable.");
  let name = "";
  while (n) {
    n--;
    name = String.fromCharCode(65 + n % 26) + name;
    n = Math.floor(n / 26);
  }
  return name;
}

function reference(table: DataTable, field: string, start: number, end = start) {
  const first = table.sourceRows?.[start];
  const last = table.sourceRows?.[end];
  if (!first || !last || !Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > 1_048_576 ||
    !table.name || table.name.length > 31 || /[\x00-\x1f[\]\\/:?*]/.test(table.name) || /_x[0-9a-f]{4}_/i.test(table.name)) {
    unsupported("This source cannot be represented by unambiguous Excel addresses.");
  }
  const name = table.name.replace(/'/g, "''");
  const column = columnName(table, field);
  return `'${name}'!$${column}$${first}` + (end === start ? "" : `:$${column}$${last}`);
}

function scaled(expression: string, factor: number, denominator = 1) {
  if (!Number.isFinite(factor) || !Number.isFinite(denominator) || denominator <= 0) unsupported("Invalid unit conversion.");
  const conversion = factor === 1 ? "" : Number.isSafeInteger(1 / factor) && factor > 0 ? `/${1 / factor}` : `*${factor}`;
  return expression + conversion + (denominator === 1 ? "" : `/${denominator}`);
}

/** Return a range-based formula only when Excel can model the exact comparison
 * on the full table. Otherwise reference the reviewed physical cells directly. */
function rangeSum(table: DataTable, proof: FileProofKpi, field: string) {
  if (!table.numericColumns?.includes(field) || !table.sourceRows || !table.rows.length ||
      table.sourceRows.some((r, i) => r !== table.sourceRows![0]! + i)) return;
  const range = (column: string) => reference(table, column, 0, table.rows.length - 1);
  const recipe = proof.recipe!;
  const lineage = "incoming" in recipe ? recipe.incoming : undefined;
  const conditions: string[] = [];
  function oneOf(column: string, values: string[]) {
    if (!table.literalTextColumns?.includes(column) || !values.length || values.length > 32 ||
        values.some(v => !v || v.length > 240 || /[\x00-\x1f]| {2}|_x[0-9a-f]{4}_/i.test(v))) return false;
    const equalities = values.map(v => `--EXACT(TRIM(${range(column)}),"${v.replace(/"/g, '""')}")`);
    conditions.push(equalities.length === 1 ? equalities[0]! : `(${equalities.join("+")})`);
    return true;
  }
  const criteria = "metric" in recipe ? recipe.criteria ?? [] :
    [...(recipe.incoming.rowFilter ? [recipe.incoming.rowFilter] : []), ...recipe.incoming.path.slice(recipe.incoming.classification ? 1 : 0)];
  for (const { column, value } of criteria) if (!oneOf(column, [value])) return;
  if (lineage?.classification) {
    const column = lineage.classification.column;
    const reasons = new Set(proof.rowIndexes.map(index => table.rows[index]![column] ?? ""));
    if (!oneOf(column, [...reasons])) return;
  }
  if (lineage?.dateColumn && lineage.period) {
    const { dateColumn, dateFormat, period } = lineage;
    const dates = range(dateColumn);
    if (dateFormat === "iso" && table.literalTextColumns?.includes(dateColumn)) {
      const day = `LEFT(TRIM(${dates}),10)`;
      conditions.push(`--(${day}>="${period.start}")`, `--(${day}<="${period.end}")`);
    } else if (dateFormat === "excel_serial" && table.numericColumns.includes(dateColumn)) {
      const date = (value: string) => "DATE(" + value.split("-").map(Number).join(",") + ")";
      conditions.push(`--(${dates}>=${date(period.start)})`, `--(${dates}<${date(period.end)}+1)`);
    } else return;
  }
  const formula = conditions.length ? `SUMPRODUCT(${conditions.join(",")},${range(field)})` : `SUM(${range(field)})`;
  if (formula.length <= 6500) return formula;
}

function numericReference(table: DataTable, field: string, index: number, decimal = ".") {
  const ref = reference(table, field, index);
  return table.numericColumns?.includes(field) ? ref
    : `IF(ISNUMBER(${ref}),${ref},_xlfn.NUMBERVALUE(TRIM(${ref}),"${decimal}"," "))`;
}

// Convert the declared timestamp format to integer milliseconds. DATE and MID
// keep day/month order independent of Excel's display locale.
function timestamp(table: DataTable, column: string, index: number, duration: Extract<VdtIncomingKpiLineage["duration"], { mode: "timestamps" }>) {
  if (duration.format === "excel_serial") return `ROUND(${numericReference(table, column, index)}*86400000,0)`;
  const raw = table.rows[index]![column]!;
  const zone = /(Z|[+-]\d\d:\d\d)$/.exec(raw)?.[0];
  const parts = [...(zone ? raw.slice(0, -zone.length) : raw).matchAll(/\d+/g)];
  const target = `TRIM(${reference(table, column, index)})`;
  const read = (n: number) => {
    const part = parts[n];
    return part ? `--MID(${target},${part.index + 1},${part[0].length})` : "0";
  };
  const [year, month, day] = duration.format === "dmy" ? [2, 1, 0] as const : duration.format === "mdy" ? [2, 0, 1] as const : [0, 1, 2] as const;
  const offset = zone ? zone === "Z" ? 0 : (zone[0] === "+" ? 1 : -1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4))) : duration.timezoneOffsetMinutes!;
  if (!Number.isFinite(offset)) unsupported("An explicit time zone is required.");
  const millis = parts[6] ? `+${read(6)}*${10 ** (3 - parts[6][0].length)}` : "";
  return `(DATE(${read(year)},${read(month)},${read(day)})*86400000+(${read(3)}*60+${read(4)}-(${offset}))*60000+${read(5)}*1000${millis})`;
}

type Helper = (name: string, formula: string) => string;

function fixedAggregate(table: DataTable, proof: FileProofKpi, op: "SUM" | "MAX" | "MIN", term: (index: number) => string, helper: Helper) {
  const parts: string[] = [];
  let count = 0;
  let batch: string[] = [];
  for (const index of proof.rowIndexes) {
    const next = term(index);
    if (count + next.length > 6400 || batch.length >= 200) {
      parts.push(helper(proof.name, `${op}(${batch.join(",")})`));
      batch = [];
      count = 0;
    }
    batch.push(next);
    count += next.length + 1;
  }
  if (!batch.length || table.truncated) unsupported("No complete measurements for verification.");
  if (!parts.length) return `${op}(${batch.join(",")})`;
  parts.push(helper(proof.name, `${op}(${batch.join(",")})`));
  return `${op}(${parts[0]}:${parts.at(-1)})`;
}

export function sourceFormula(table: DataTable, proof: FileProofKpi, helper: Helper) {
  const recipe = proof.recipe!;
  if ("incoming" in recipe) {
    const { duration, factor, denominator, numberFormat } = recipe.incoming;
    if (duration.mode === "column") {
      const range = rangeSum(table, proof, duration.column);
      const raw = range ?? fixedAggregate(table, proof, "SUM", i =>
        numericReference(table, duration.column, i, numberFormat === "decimal_comma" ? "," : "."), helper);
      return { value: scaled(raw, factor, denominator), fixed: !range };
    }
    const raw = fixedAggregate(table, proof, "SUM", i =>
      `(${timestamp(table, duration.endColumn, i, duration)}-${timestamp(table, duration.startColumn, i, duration)})/3600000`, helper);
    return { value: scaled(raw, factor, denominator), fixed: true };
  }
  const { metric } = recipe;
  const { column, operation } = metric;
  const range = column && operation === "sum" ? rangeSum(table, proof, column) : undefined;
  const aggregate = (field: string, op: "SUM" | "MIN" | "MAX" = "SUM") =>
    fixedAggregate(table, proof, op, i => numericReference(table, field, i), helper);
  let expression: string;
  if (operation === "count") {
    // The query counts matching records even if an individual metric field is empty.
    expression = fixedAggregate(table, proof, "SUM", i => `ROWS(${reference(table, table.columns[0]!, i)})`, helper);
  } else if (!column) unsupported("The saved measure has no source column.");
  else if (operation === "distinct_count") {
    if (proof.rowIndexes.length > 2500) unsupported("Use a smaller extract to verify a case-sensitive distinct count in Excel.");
    const cells = proof.rowIndexes.map(i => helper(proof.name, reference(table, column, i)));
    expression = fixedAggregate(table, proof, "SUM", index => {
      const cell = cells[proof.rowIndexes.indexOf(index)];
      return `--(SUMPRODUCT(--EXACT(${cell},${cells[0]}:${cell}))=1)`;
    }, helper);
  } else if (operation === "ratio_of_sums") {
    if (!metric.denominatorColumn) unsupported("The saved ratio has no denominator.");
    expression = `(${aggregate(column)}/${aggregate(metric.denominatorColumn)})`;
  } else if (operation === "avg") expression = `(${aggregate(column)}/${proof.rowIndexes.length})`;
  else expression = range ?? aggregate(column, operation === "max" ? "MAX" : operation === "min" ? "MIN" : "SUM");
  return { value: scaled(expression, metric.scale ?? 1), fixed: !range };
}
