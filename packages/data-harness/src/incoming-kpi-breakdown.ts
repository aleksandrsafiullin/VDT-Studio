import type { VdtChangeSet, VdtIncomingKpiLineage, VdtNode, VdtSemanticDatasetModel } from "@vdt-studio/vdt-core";
import { z } from "zod";
import { incomingKpiOverlap } from "./incoming-kpi-overlap";
import type { AnalyzeRawDatasetInput, DataTable } from "./index";
import {
  categoryPath, compileClassification, dateCandidates, DAY_MS, reportingDateColumn, selectIncomingRows, suggestClassification,
  suggestScope, transactionColumns, validCalendarDate, validPeriod, type IncomingRowExclusion
} from "./incoming-kpi-scope";

export const INCOMING_KPI_LIMITS = { maxDepth: 4, maxNodes: 200 } as const;

export interface IncomingKpiOptions {
  tableId?: string | undefined;
  categoryColumns?: string[] | undefined;
  /** A reviewed exact match. Explicit null clears the previous selection on replay. */
  rowFilter?: { column: string; value: string } | null | undefined;
  /** Used for an inclusive calendar filter on a dated extract. */
  dateColumn?: string | null | undefined;
  dateFormat?: VdtIncomingKpiLineage["dateFormat"];
  classification?: VdtIncomingKpiLineage["classification"] | null;
  eventIdColumn?: string | null | undefined;
  duration?: VdtIncomingKpiLineage["duration"] | undefined;
  numberFormat?: VdtIncomingKpiLineage["numberFormat"];
  normalization?: VdtIncomingKpiLineage["normalization"] | undefined;
  period?: VdtIncomingKpiLineage["period"] | null;
  missingCategoryPolicy?: "include_unknown" | undefined;
  clarificationAnswers?: Record<string, string> | undefined;
  confirmed?: boolean | undefined;
}

export const incomingKpiSuggestionSchema = z.object({
  classification: z.object({
    column: z.string().min(1).max(500),
    entries: z.array(z.object({ value: z.string().trim().min(1).max(2000), group: z.string().trim().max(200) }).strict()).max(INCOMING_KPI_LIMITS.maxNodes)
  }).strict().optional(),
  tableId: z.string().min(1).max(200).optional(),
  categoryColumns: z.array(z.string().min(1).max(500)).max(80).optional(),
  eventIdColumn: z.string().min(1).max(500).nullable().optional(),
  duration: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("column"), column: z.string().min(1).max(500), unit: z.enum(["seconds", "minutes", "hours", "days", "target"]) }),
    z.object({ mode: z.literal("timestamps"), startColumn: z.string().min(1).max(500), endColumn: z.string().min(1).max(500), format: z.enum(["iso", "excel_serial", "dmy", "mdy"]).optional(), timezoneOffsetMinutes: z.number().finite().int().min(-840).max(840).optional() })
  ]).optional(),
  numberFormat: z.enum(["decimal_dot", "decimal_comma"]).optional(),
  normalization: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("period_total") }),
    z.object({ mode: z.literal("per_day"), basis: z.enum(["calendar_days", "operating_days", "entity_days"]), denominator: z.number().finite().positive().optional() })
  ]).optional(),
  period: z.object({ start: z.string().max(40), end: z.string().max(40) }).optional(),
  missingCategoryPolicy: z.literal("include_unknown").optional(),
  clarificationAnswers: z.record(z.string(), z.string().max(4000)).optional(),
  confirmed: z.boolean().optional()
});

// A group proposal partitions the rows. Only a local review can approve the scope or narrow the subset.
const reviewedOptionsSchema = incomingKpiSuggestionSchema.extend({
  period: incomingKpiSuggestionSchema.shape.period.unwrap().nullable().optional(),
  dateColumn: z.string().min(1).max(500).nullable().optional(),
  dateFormat: z.enum(["iso", "excel_serial", "dmy", "mdy"]).optional(),
  classification: incomingKpiSuggestionSchema.shape.classification.unwrap().nullable().optional(),
  rowFilter: z.object({ column: z.string().min(1).max(500), value: z.string().trim().min(1).max(2000) }).strict().nullable().optional()
});

export const incomingKpiOptionsSchema: z.ZodType<IncomingKpiOptions> = reviewedOptionsSchema;

const lineageSchema = reviewedOptionsSchema.omit({
  categoryColumns: true, clarificationAnswers: true, confirmed: true
}).extend({
  schemaVersion: z.literal("incoming_kpi_lineage.v1"),
  excelDateSystem: z.enum(["1900", "1904"]).optional(),
  period: incomingKpiSuggestionSchema.shape.period,
  datasetId: z.string().min(1),
  contentHash: z.string().min(1),
  targetNodeId: z.string().min(1),
  tableId: z.string().min(1),
  path: z.array(z.object({ column: z.string().min(1), value: z.string() })).max(INCOMING_KPI_LIMITS.maxDepth),
  duration: reviewedOptionsSchema.shape.duration.unwrap(),
  normalization: reviewedOptionsSchema.shape.normalization.unwrap(),
  factor: z.number().finite().positive(),
  denominator: z.number().finite().positive(),
  unit: z.string().min(1),
  rowCount: z.number().int().positive(),
  totalRows: z.number().int().positive()
}).strict();

export interface IncomingKpiQuestion {
  id: string;
  field: string;
  message: string;
  required: true;
}

export interface IncomingKpiReview {
  targetNodeId: string;
  options: IncomingKpiOptions;
  questions: IncomingKpiQuestion[];
  hierarchy: Array<{
    nodeId: string;
    parentNodeId: string;
    name: string;
    depth: number;
    path: Array<{ column: string; value: string }>;
    baselineValue?: number | undefined;
    unit?: string | undefined;
    description: string;
  }>;
  coverage: { totalRows: number; includedRows: number; excludedRows: number; categoryCount: number; complete: boolean };
  calculation?: string | undefined;
  requiresScopeChoice?: true;
  suggestedRowFilter?: { column: string; value: string } | undefined;
  suggestedClassification?: VdtIncomingKpiLineage["classification"];
  dateCandidates?: string[] | undefined;
  spreadsheetDateColumns?: string[] | undefined;
  excludedPreview?: Array<{ dataRow: number; reason: "period" | "filter"; column: string; value: string; event?: string | undefined; operation?: string | undefined; amount?: string | undefined }> | undefined;
  negativePreview?: Array<{ dataRow: number; amount: number; operation?: string | undefined }> | undefined;
  summary?: { total: number; unit: string; negativeRows: number; negativeTotal: number } | undefined;
  blockingReasons: string[];
  requiresExplicitDuration?: true;
  clarifications?: Array<{ id: string; question: string; answer?: string | undefined }> | undefined;
}

export interface IncomingKpiBreakdown {
  review: IncomingKpiReview;
  additions: VdtChangeSet["additions"];
  updates: VdtChangeSet["updates"];
}

const DURATION_HOURS = { seconds: 1 / 3600, minutes: 1 / 60, hours: 1, days: 24, target: 1 };


/** Recognize exact event identity labels and refuse to preselect normalized duplicates. */
export function eventIdColumnCandidates(columns: readonly string[]): string[] {
  const exact = new Set(columns.filter(column => /^event[ _-]?id$/i.test(column)));
  return columns.filter(column => exact.has(column) || exact.has(column.replace(/_(?:[2-9]|[1-9]\d+)$/u, "")));
}

/** All arithmetic and partitions use complete local rows. Model suggestions never execute code. */
export function buildIncomingKpiBreakdown(
  input: AnalyzeRawDatasetInput,
  tables: DataTable[],
  model: VdtSemanticDatasetModel,
  sourceId: string,
  targetNodeId: string
): IncomingKpiBreakdown {
  const target = input.project.graph.nodes.find((node) => node.id === targetNodeId);
  const supplied = input.incomingKpiOptions ?? {};
  const inferred = inferIncomingOptions(tables, model, target);
  if (input.requireExplicitIncomingDuration) delete inferred.duration;
  const options: IncomingKpiOptions = structuredClone({ ...inferred, ...supplied });
  const questions: IncomingKpiQuestion[] = [];
  const blockingReasons: string[] = [];
  const ask = (field: string, message: string) => {
    if (!questions.some((question) => question.field === field)) questions.push({ id: `incoming_${field}`, field, message, required: true });
  };
  const table = tables.find((candidate) => candidate.tableId === options.tableId);
  if (table && options.eventIdColumn === undefined) {
    const candidates = eventIdColumnCandidates(table.columns);
    if (candidates.length === 1) options.eventIdColumn = candidates[0];
    if (candidates.length > 1) ask("eventIdColumn", "Choose which column identifies a unique event, or confirm that the source has no unique event ID.");
  }
  const excelEncoding = options.duration?.mode === "column" ? table?.columnEncodings?.[options.duration.column] : undefined;
  if (excelEncoding === "excel_duration_days" && options.duration?.mode === "column") {
    // Excel time/duration cells serialize as fractions of a day regardless of
    // their displayed hours/minutes or a model/user's suggested header unit.
    options.duration = { ...options.duration, unit: "days" };
  }
  const review: IncomingKpiReview = {
    targetNodeId, options, questions, hierarchy: [],
    ...(input.requireExplicitIncomingDuration ? { requiresExplicitDuration: true } : {}),
    coverage: { totalRows: table?.rows.length ?? 0, includedRows: 0, excludedRows: 0, categoryCount: 0, complete: false },
    blockingReasons
  };
  const result: IncomingKpiBreakdown = { review, additions: [], updates: [] };
  if (!target) blockingReasons.push("The selected KPI no longer exists. Select a KPI and analyze the file again.");
  if (!table) ask("tableId", "Choose the source table to use for this breakdown.");
  if (table?.layoutIssue) blockingReasons.push(table.layoutIssue);
  if (excelEncoding === "mixed_excel_duration") blockingReasons.push("The selected value column mixes Excel time/duration encodings with ordinary numeric or text cells. Export a consistent numeric duration unit before importing; no partial or guessed baseline will be calculated.");
  if (excelEncoding === "excel_datetime") blockingReasons.push("The selected value column contains Excel date/timestamp encodings. Choose start and end timestamp columns or export numeric durations in a consistent unit; date serials cannot be treated as ordinary values.");
  if (table?.truncated) blockingReasons.push(`Table "${table.name}" was truncated. Use a complete extract within the row and column limits; partial baselines are not calculated.`);
  if (target && (target.formula?.trim() || input.project.graph.edges.some((edge) => edge.sourceNodeId === targetNodeId))) {
    blockingReasons.push("The selected KPI already has a formula or incoming KPIs. Choose an undecomposed KPI; the existing decomposition will be preserved.");
  }
  // Keep the full retained table for identity checks, profiling and provenance.
  // The partition and its arithmetic must always use the same reviewed rows.
  const transactions = table && options.duration?.mode === "column" && options.duration.unit === "target" ? transactionColumns(table) : undefined;
  if (options.classification && !options.categoryColumns) options.categoryColumns = [options.classification.column];
  if (transactions?.mixed && transactions.segment && !options.categoryColumns) options.categoryColumns = [transactions.segment];
  const categoryColumns = options.categoryColumns ?? [];
  const classification = table ? compileClassification(table, options.classification) : {};
  if (classification.error) blockingReasons.push(classification.error);
  if (options.classification && options.classification.column !== categoryColumns[0]) {
    blockingReasons.push("The first category must be the source column whose values you grouped. Review the category order.");
  }
  if (table) {
    if (options.rowFilter) options.rowFilter = { column: options.rowFilter.column, value: options.rowFilter.value.trim() };
    if (target && options.duration?.mode === "column" && options.duration.unit === "target") {
      review.suggestedRowFilter = suggestScope(table, target.name);
      if (review.suggestedRowFilter || transactions?.mixed) {
        review.requiresScopeChoice = true;
        if (options.rowFilter === undefined) ask("rowFilter", "This file contains different kinds of transactions. Confirm which to include, or explicitly choose all rows.");
      }
    }
    review.suggestedClassification = suggestClassification(table, options);
    review.dateCandidates = dateCandidates(table);
    review.spreadsheetDateColumns = review.dateCandidates.filter(column => table.columnEncodings?.[column] === "excel_datetime");
    if (options.duration?.mode === "column" && options.dateColumn === undefined) {
      const inferredDate = reportingDateColumn(table, review.dateCandidates, options);
      if (inferredDate) options.dateColumn = inferredDate;
    }
    if (options.dateColumn && !options.dateFormat) {
      options.dateFormat = review.spreadsheetDateColumns.includes(options.dateColumn) ? "excel_serial" : "iso";
    }
    if (validPeriod(options.period) && options.duration?.mode === "column" && !options.dateColumn && review.dateCandidates.length) {
      ask("dateColumn", "Choose which date column determines the reporting period before calculating this KPI.");
    }
  }
  const selected = table ? selectIncomingRows(table, options) : undefined;
  const rows = selected?.indexes.map(index => table!.rows[index]!) ?? [];
  if (selected && table) {
    blockingReasons.push(...selected.errors);
    review.coverage.excludedRows = selected.excludedRows.length;
    review.excludedPreview = selected.excludedRows.slice(0, 50).map(({ index, reason }) => {
      const excludedByDate = reason === "period";
      const column = excludedByDate ? options.dateColumn! : options.rowFilter!.column;
      const row = table.rows[index]!;
      return {
        dataRow: index + 1, reason: excludedByDate ? "period" : "filter", column,
        value: (row[column] ?? "").slice(0, 200),
        event: options.eventIdColumn ? row[options.eventIdColumn]?.slice(0, 100) : undefined,
        operation: transactions?.operation ? row[transactions.operation]?.slice(0, 100) : undefined,
        amount: options.duration?.mode === "column" ? row[options.duration.column]?.slice(0, 100) : undefined
      };
    });
  }
  if (categoryColumns.length === 0) ask("categoryColumns", "Choose one or more category columns in parent-to-child order.");
  if (categoryColumns.length + (options.classification ? 1 : 0) > INCOMING_KPI_LIMITS.maxDepth) blockingReasons.push(`The breakdown exceeds ${INCOMING_KPI_LIMITS.maxDepth} category levels. Choose fewer category columns; no partial hierarchy will be created.`);
  if (new Set(categoryColumns).size !== categoryColumns.length) blockingReasons.push("Each category column must appear only once in the hierarchy.");
  if (table && categoryColumns.some((column) => !table.columns.includes(column))) blockingReasons.push("A selected category column does not exist in the chosen table.");
  if (categoryColumns.some((column) => rows.some((row) => (row[column] ?? "").length > 2000))) blockingReasons.push("A category value exceeds 2,000 characters. Use concise category labels in the source extract; no categories will be shortened or omitted.");
  if (!options.duration) ask("duration", input.requireExplicitIncomingDuration
    ? "Select an explicit duration mapping to calculate the breakdown."
    : "Choose an additive numeric value column in the KPI's base unit, a duration column and unit, or start and end timestamp columns.");
  if (table && options.duration) {
    const fields = options.duration.mode === "column" ? [options.duration.column] : [options.duration.startColumn, options.duration.endColumn];
    if (fields.some((field) => !table.columns.includes(field))) blockingReasons.push("A value, duration or timestamp column does not exist in the chosen table.");
    if (fields.some((field) => categoryColumns.includes(field))) blockingReasons.push("Value, duration and timestamp columns cannot also be category columns.");
    if (options.eventIdColumn && fields.includes(options.eventIdColumn)) {
      blockingReasons.push("The event ID column identifies rows and cannot also supply a value, duration or timestamp. Choose a different calculation column.");
    }
    if (options.duration.mode === "timestamps" && options.duration.startColumn === options.duration.endColumn) blockingReasons.push("Start and end must use different timestamp columns.");
    if (options.duration.mode === "timestamps" && !options.duration.format) ask("timestampFormat", "Confirm the timestamp format; ambiguous dates and Excel serial dates are not guessed.");
  }
  if (!options.normalization) ask("normalization", "Choose a period total or a per-day average, and confirm the denominator basis.");
  const perDay = options.normalization?.mode === "per_day" ? options.normalization : undefined;
  let denominator = 1;
  if (perDay) {
    if (!validPeriod(options.period)) {
      ask("period", "Confirm the inclusive start and end dates of the reporting period (YYYY-MM-DD).");
    }
    if (!Number.isFinite(perDay.denominator) || (perDay.denominator ?? 0) <= 0) {
      ask("denominator", "Confirm a positive denominator, including zero-event days. Choose calendar days, operating days, or entity-days explicitly.");
    } else {
      denominator = perDay.denominator!;
      if (perDay.basis === "calendar_days" && validPeriod(options.period)) {
        const calendarDays = (Date.parse(options.period.end) - Date.parse(options.period.start)) / DAY_MS + 1;
        if (denominator !== calendarDays) ask("denominator", `The inclusive calendar period contains ${calendarDays} days. Confirm that denominator or choose a different denominator basis.`);
      }
    }
  }
  if (options.period && !validPeriod(options.period)) {
    ask("period", "The reporting period must contain valid inclusive YYYY-MM-DD dates in chronological order.");
  }
  if (categoryColumns.some((column) => rows.some((row) => !(row[column] ?? "").trim())) && options.missingCategoryPolicy !== "include_unknown") {
    ask("missingCategoryPolicy", "Some category cells are blank. Confirm that these rows belong in an explicit Unspecified category.");
  }
  if (!options.confirmed) ask("confirmed", "Review and confirm the table, hierarchy order, event ID, calculation and reporting period before staging.");
  const validMapping = blockingReasons.length === 0;
  const eventIdIssues = table && options.eventIdColumn && !table.truncated && !table.layoutIssue
    ? checkEventIds(table, options.eventIdColumn)
    : [];
  blockingReasons.push(...eventIdIssues);
  if (!target || !table || !validMapping || categoryColumns.length === 0 || !options.duration || questions.some(q => ["dateColumn", "rowFilter", "period", "denominator"].includes(q.field))
    || (input.requireExplicitIncomingDuration && questions.length > 0)) return result;

  const { values, invalidRows, ambiguousNumbers, ambiguousTimestamps, outsidePeriodRows } =
    measureSourceRows(table, rows, { ...options, duration: options.duration }, target.unit);
  if (eventIdIssues.length === 0) {
    review.coverage.includedRows = rows.length - invalidRows;
    review.coverage.excludedRows = table.rows.length - review.coverage.includedRows;
  }
  if (ambiguousNumbers) ask("numberFormat", "Confirm decimal-dot or decimal-comma number format. Thousands separators and mixed numeric formats are not inferred.");
  if (ambiguousTimestamps) ask("timestampFormat", "Confirm the date format and timezone offset for timestamps without an explicit offset. Invalid dates and overnight rollover are not inferred.");
  if (invalidRows > 0) blockingReasons.push(`${invalidRows} of ${rows.length} rows have missing, invalid, negative or ambiguous duration values. Correct the file or mapping; no rows are silently excluded.`);
  if (outsidePeriodRows > 0) blockingReasons.push(`${outsidePeriodRows} events fall outside the confirmed extract period in the source's local calendar time. Choose the matching period or correct the extract. Events crossing the period boundary cannot be clipped automatically.`);
  if (table.rows.length === 0) blockingReasons.push("The selected table contains no data rows.");
  if (!blockingReasons.length && selected) {
    const overlap = incomingKpiOverlap(input.project, table,
      { targetNodeId, contentHash: input.file.contentHash, duration: options.duration }, selected.indexes, replayIncomingKpiRows);
    if (overlap) blockingReasons.push(overlap);
  }

  const outputUnit = resolveOutputUnit(target, options.normalization?.mode, options.duration.mode === "column" && options.duration.unit === "target");
  if (!outputUnit) ask("normalization", "The target KPI unit is incompatible with this additive calculation. Use the target base unit for numeric values or a compatible duration unit. Ratios, percentages and non-day rates require a separate calculation definition.");
  const factor = outputUnit?.factor ?? 1;
  const durationText = options.duration.mode === "column"
    ? options.duration.unit === "target"
      ? `SUM(${options.duration.column} [${target.unit?.split("/")[0]?.trim() || "target KPI base unit"}]); no unit conversion`
      : `SUM(${options.duration.column} [${options.duration.unit}]) converted to ${outputUnit?.label ?? "hours"} (factor ${DURATION_HOURS[options.duration.unit] * factor})`
    : `SUM((${options.duration.endColumn} - ${options.duration.startColumn}) / 3600000) hours converted to ${outputUnit?.label ?? "hours"} (factor ${factor}); timestamp format ${options.duration.format ?? "unconfirmed"}${options.duration.format === "excel_serial" ? `; Excel ${table.excelDateSystem ?? "1900"} date system` : ""}${options.duration.timezoneOffsetMinutes !== undefined ? `; UTC offset ${options.duration.timezoneOffsetMinutes} minutes` : ""}`;
  const scopes: string[] = [];
  if (options.rowFilter) scopes.push(`${options.rowFilter.column} = ${JSON.stringify(options.rowFilter.value)} (case-sensitive, trimmed)`);
  if (options.dateColumn && validPeriod(options.period)) {
    scopes.push(`${options.dateColumn} from ${options.period.start} to ${options.period.end} inclusive (${options.dateFormat})`);
  }
  const scope = scopes.length ? scopes.join(" and ") + ", " + rows.length + " of " + table.rows.length + " rows" : "all source rows";
  const dateNote = options.period && !options.dateColumn
    ? options.duration.mode === "column" ? ", no date column so the extract must already cover this period" : ", timestamp endpoints checked against the reporting period"
    : "";
  review.calculation = `${durationText}${perDay ? " / " + denominator + " " + perDay.basis : " (period total)"}${excelEncoding === "excel_duration_days" ? "; Excel duration encoding: serialized days across all relevant cells" : ""}; ${scope}${dateNote}${options.eventIdColumn && eventIdIssues.length === 0 ? "; unique event IDs checked in " + options.eventIdColumn : ""}`;
  if (blockingReasons.length > 0 || !outputUnit || !options.normalization) return result;
  const paths = new Map<string, { path: VdtIncomingKpiLineage["path"]; rows: number[]; parentKey: string }>();
  const children = new Map<string, string[]>();
  for (const [rowIndex, row] of rows.entries()) {
    const path: VdtIncomingKpiLineage["path"] = [];
    let parentKey = "";
    for (const part of categoryPath(row, categoryColumns, classification.mapped)) {
      path.push(part);
      const key = JSON.stringify(path);
      if (!paths.has(key)) {
        paths.set(key, { path: [...path], rows: [], parentKey });
        if (!children.has(parentKey)) children.set(parentKey, []);
        children.get(parentKey)!.push(key);
      }
      paths.get(key)!.rows.push(rowIndex);
      parentKey = key;
    }
  }
  review.coverage.categoryCount = paths.size;
  if (paths.size > INCOMING_KPI_LIMITS.maxNodes) {
    blockingReasons.push(`The complete hierarchy needs ${paths.size} KPIs, above the ${INCOMING_KPI_LIMITS.maxNodes} KPI limit. Choose fewer category columns or a grouped source extract; no categories will be omitted.`);
    return result;
  }
  if (!Number.isFinite(preciseSum(values) * factor / denominator) || [...paths.values()].some((branch) => !Number.isFinite(preciseSum(branch.rows.map((index) => values[index]!)) * factor / denominator))) {
    blockingReasons.push("The complete duration total exceeds the supported numeric range. Correct the source units or values; no partial hierarchy will be created.");
    return result;
  }
  const negative = values.filter(v => v < 0);
  review.summary = {
    total: round(preciseSum(values) * factor / denominator), unit: outputUnit.label,
    negativeRows: negative.length, negativeTotal: round(preciseSum(negative) * factor / denominator)
  };
  if (negative.length && selected) {
    review.negativePreview = [];
    for (const [i, value] of values.entries()) {
      if (value >= 0) continue;
      review.negativePreview.push({
        dataRow: selected.indexes[i]! + 1, amount: round(value * factor / denominator),
        operation: transactions?.operation ? rows[i]![transactions.operation]?.slice(0, 100) : undefined
      });
      if (review.negativePreview.length === 50) break;
    }
  }
  const lineage = {
    schemaVersion: "incoming_kpi_lineage.v1", datasetId: input.datasetId, contentHash: input.file.contentHash,
    targetNodeId, tableId: table.tableId, totalRows: table.rows.length,
    ...(options.eventIdColumn ? { eventIdColumn: options.eventIdColumn } : {}),
    ...(options.rowFilter ? { rowFilter: options.rowFilter } : {}),
    ...(options.dateColumn && options.period ? { dateColumn: options.dateColumn, dateFormat: options.dateFormat } : {}),
    ...(options.period ? { period: options.period } : {}),
    ...(options.missingCategoryPolicy ? { missingCategoryPolicy: options.missingCategoryPolicy } : {}),
    ...((options.dateColumn && options.period && options.dateFormat === "excel_serial"
      || options.duration.mode === "timestamps" && options.duration.format === "excel_serial")
      ? { excelDateSystem: table.excelDateSystem ?? "1900" } : {}),
    ...(options.classification ? { classification: options.classification } : {}),
    ...(options.duration.mode === "column" && table.numericColumns?.includes(options.duration.column)
      ? { numberFormat: "decimal_dot" } : options.numberFormat ? { numberFormat: options.numberFormat } : {}),
    duration: options.duration, normalization: options.normalization, denominator, unit: outputUnit.label,
    factor: options.duration.mode === "column" ? DURATION_HOURS[options.duration.unit] * factor : factor
  } satisfies Omit<VdtIncomingKpiLineage, "rowCount" | "path">;
  const usedIds = new Set(input.project.graph.nodes.map((node) => node.id));
  const idByKey = new Map<string, string>();
  for (const [key] of paths) {
    const base = `file_kpi_${stableId(`${input.datasetId}:${targetNodeId}:${key}`)}`;
    let nodeId = base;
    let suffix = 1;
    while (usedIds.has(nodeId)) nodeId = `${base}_${suffix++}`;
    usedIds.add(nodeId);
    idByKey.set(key, nodeId);
  }
  // A new cause may first occur after an event of another type. Keep each family together.
  const family = (parentKey: string): string[] => (children.get(parentKey) ?? []).flatMap(key => [key, ...family(key)]);
  for (const key of family("")) {
    const branch = paths.get(key)!;
    const nodeId = idByKey.get(key)!;
    const name = branch.path.at(-1)?.value || "Unspecified (blank)";
    const childIds = (children.get(key) ?? []).map(childKey => idByKey.get(childKey)!);
    const baselineValue = preciseSum(branch.rows.map((index) => values[index]!)) * factor / denominator;
    const filters = branch.path.slice(options.classification ? 1 : 0).map((part) => ({ column: part.column, operator: "equals" as const, value: part.value }));
    if (options.rowFilter && !filters.some(item => item.column === options.rowFilter?.column)) {
      filters.unshift({ column: options.rowFilter.column, value: options.rowFilter.value, operator: "equals" });
    }
    const description = describeSource(input, table, branch.path, review.calculation, options, branch.rows.length, table.rows.length);
    const parentNodeId = idByKey.get(branch.parentKey) ?? targetNodeId;
    result.additions.push({
      id: `add_${nodeId}`, nodeId, parentNodeId, relation: "formula_dependency",
      name, description, type: childIds.length ? "calculated" : "data_mapped", unit: outputUnit.label,
      baselineValue: round(baselineValue), valueStatus: "calculated",
      ...(childIds.length ? { formula: childIds.join(" + ") } : {}),
      valueSource: { sourceTier: "file", confidence: "high", note: description },
      aiConfidence: 0.9,
      aiRationale: `Complete, mutually exclusive partition by ${branch.path.map((part) => part.column).join(" > ")}.`,
      tags: ["data_discovery", "incoming_kpi", "incoming_kpi_breakdown"],
      dataMapping: {
        incomingKpi: { ...lineage, path: branch.path, rowCount: branch.rows.length },
        sourceId, tableId: table.tableId,
        field: options.duration.mode === "column" ? options.duration.column : options.duration.startColumn,
        aggregation: "sum", unit: outputUnit.label, transform: review.calculation,
        filters, dimensions: categoryColumns,
        confidence: 0.9,
        evidence: [{ type: "aggregation_result", message: description, strength: "strong" }]
      }
    });
    review.hierarchy.push({ nodeId, parentNodeId, name, depth: branch.path.length, path: branch.path, baselineValue: round(baselineValue), unit: outputUnit.label, description });
  }
  review.coverage.complete = invalidRows === 0;
  const rootChildren = result.additions.filter((addition) => addition.parentNodeId === targetNodeId);
  if (rootChildren.length) result.updates.push({
    id: `update_${targetNodeId}_incoming_formula`, nodeId: targetNodeId,
    patch: { type: targetNodeId === input.project.rootNodeId ? "root_kpi" : "calculated", formula: rootChildren.map((addition) => addition.nodeId).join(" + "), ...(target.unit !== outputUnit.label ? { unit: outputUnit.label } : {}), aiRationale: `Complete file breakdown from ${input.file.fileName}.` }
  });
  return result;
}

function measureSourceRows(
  table: DataTable, rows: DataTable["rows"], options: IncomingKpiOptions & { duration: VdtIncomingKpiLineage["duration"] },
  targetUnit: string | undefined
) {
  const values: number[] = [];
  let invalidRows = 0;
  let ambiguousNumbers = false;
  let ambiguousTimestamps = false;
  let outsidePeriodRows = 0;
  for (const row of rows) {
    let hours: number | undefined;
    if (options.duration.mode === "column") {
      const parsed = parseDatasetNumber(row[options.duration.column] ?? "", table.numericColumns?.includes(options.duration.column) ? "decimal_dot" : options.numberFormat);
      ambiguousNumbers ||= parsed.ambiguous;
      hours = parsed.value === undefined ? undefined : parsed.value * DURATION_HOURS[options.duration.unit];
    } else {
      const start = parseTimestamp(row[options.duration.startColumn] ?? "", options.duration, table.excelDateSystem);
      const end = parseTimestamp(row[options.duration.endColumn] ?? "", options.duration, table.excelDateSystem);
      ambiguousTimestamps ||= start.ambiguous || end.ambiguous;
      if (start.value !== undefined && end.value !== undefined && end.value >= start.value) hours = (end.value - start.value) / 3_600_000;
      if (validPeriod(options.period) && start.value !== undefined && end.value !== undefined) {
        const startLocal = timestampLocalTime(start.value, row[options.duration.startColumn] ?? "", options.duration);
        const endLocal = timestampLocalTime(end.value, row[options.duration.endColumn] ?? "", options.duration);
        if (startLocal < Date.parse(options.period.start) || endLocal > Date.parse(options.period.end) + DAY_MS) outsidePeriodRows += 1;
      }
    }
    const additiveNumeric = options.duration.mode === "column" && options.duration.unit === "target" && !durationUnit(targetUnit?.split("/")[0]?.trim() ?? "");
    if (hours === undefined || !Number.isFinite(hours) || hours < 0 && !additiveNumeric) invalidRows += 1;
    values.push(hours ?? NaN);
  }
  return { values, invalidRows, ambiguousNumbers, ambiguousTimestamps, outsidePeriodRows };
}

/**
 * Replay on the complete parsed table. The caller checks the dataset owner, content hash and source
 * identity before opening this table. Do not infer a filter or unit from a node description here.
 */
export function replayIncomingKpiRows(table: DataTable, lineage: VdtIncomingKpiLineage) {
  const parsed = lineageSchema.safeParse(lineage);
  if (!parsed.success || table.truncated || table.layoutIssue || table.tableId !== lineage.tableId || table.rows.length !== lineage.totalRows) {
    throw new Error("The saved mapping or source table has changed. Review the file again.");
  }
  const plan = parsed.data;
  const { duration, normalization, period, denominator } = plan;
  const columns = plan.path.slice(plan.classification ? 1 : 0).map(part => part.column);
  const measures = duration.mode === "column" ? [duration.column] : [duration.startColumn, duration.endColumn];
  if (![...columns, ...measures].every(column => table.columns.includes(column)) || new Set(columns).size !== columns.length
    || measures.some(column => columns.includes(column) || column === plan.eventIdColumn)
    || (plan.eventIdColumn && checkEventIds(table, plan.eventIdColumn).length)) {
    throw new Error("The saved measurement, classification or event identity no longer matches this table.");
  }
  if (plan.excelDateSystem && plan.excelDateSystem !== (table.excelDateSystem ?? "1900")) {
    throw new Error("The source calendar differs from the saved Excel date system.");
  }
  if ((period && !validPeriod(period)) || (plan.dateColumn && (!period || !plan.dateFormat))
    || (normalization.mode === "period_total" ? denominator !== 1
      : !period || normalization.denominator !== denominator || (normalization.basis === "calendar_days"
        && denominator !== (Date.parse(period.end) - Date.parse(period.start)) / DAY_MS + 1))) {
    throw new Error("The saved period and denominator do not agree.");
  }
  const unit = resolveOutputUnit({ unit: plan.unit }, normalization.mode, duration.mode === "column" && duration.unit === "target");
  const rawScale = duration.mode === "column" ? DURATION_HOURS[duration.unit] : 1;
  if (!unit || unit.label !== plan.unit || plan.factor !== rawScale * unit.factor) {
    throw new Error("The saved unit conversion is inconsistent.");
  }
  if ((plan.classification && columns.length && columns[0] !== plan.classification.column)
    || (duration.mode === "timestamps" && (duration.startColumn === duration.endColumn || !duration.format))) {
    throw new Error("The saved measurement or classification order is invalid.");
  }
  const classification = compileClassification(table, plan.classification);
  if (classification.error) throw new Error(classification.error);
  const selected = selectIncomingRows(table, plan);
  if (selected.errors.length) throw new Error(selected.errors.join(" "));
  const rowIndexes: number[] = [];
  const excludedRows: IncomingRowExclusion[] = [...selected.excludedRows];
  for (const index of selected.indexes) {
    const path = categoryPath(table.rows[index]!, columns, classification.mapped);
    if (plan.path.every((part, i) => part.column === path[i]?.column && part.value === path[i]?.value)) rowIndexes.push(index);
    else excludedRows.push({ index, reason: "category" });
  }
  if (rowIndexes.length !== plan.rowCount) throw new Error("Source row coverage does not match the saved calculation.");
  const measured = measureSourceRows(table, rowIndexes.map(i => table.rows[i]!), plan, plan.unit);
  const total = preciseSum(measured.values) * unit.factor / denominator;
  if (measured.invalidRows || measured.outsidePeriodRows || !Number.isFinite(total)) {
    throw new Error("Source values no longer support a complete calculation.");
  }
  return {
    rowIndexes, values: measured.values.map(value => value * unit.factor / denominator),
    total: round(total), excludedRows: excludedRows.sort((a, b) => a.index - b.index)
  };
}

function checkEventIds(table: DataTable, column: string): string[] {
  if (!table.columns.includes(column)) return ["The selected event ID column does not exist in the chosen table."];
  const firstRowById = new Map<string, number>();
  const repeatedRows: string[] = [];
  const missingRows: number[] = [];
  let repeats = 0;
  let missing = 0;
  for (const [index, row] of table.rows.entries()) {
    const id = (row[column] ?? "").trim();
    const rowNumber = index + 1;
    if (!id) {
      missing += 1;
      if (missingRows.length < 5) missingRows.push(rowNumber);
      continue;
    }
    const firstRow = firstRowById.get(id);
    if (firstRow === undefined) firstRowById.set(id, rowNumber);
    else {
      repeats += 1;
      if (repeatedRows.length < 5) repeatedRows.push(`${JSON.stringify(id.length > 100 ? `${id.slice(0, 100)}…` : id)} (data rows ${firstRow} and ${rowNumber})`);
    }
  }
  const issues: string[] = [];
  if (repeats) issues.push(`Duplicate event IDs in "${column}". ${repeats} repeated row${repeats === 1 ? "" : "s"} after the first occurrence: ${repeatedRows.join(", ")}. Review the repeated records and upload a corrected extract.`);
  if (missing) issues.push(`Missing event IDs in "${column}". ${missing} row${missing === 1 ? "" : "s"} without an ID (data rows ${missingRows.join(", ")}${missing > missingRows.length ? ", …" : ""}). Fill in the IDs in the source extract before staging.`);
  return issues;
}

function inferIncomingOptions(tables: DataTable[], model: VdtSemanticDatasetModel, target: VdtNode | undefined): IncomingKpiOptions {
  const options: IncomingKpiOptions = {};
  const table = tables.length === 1 ? tables[0] : undefined;
  if (!table) return options;
  options.tableId = table.tableId;
  const columns = model.tables.find((candidate) => candidate.tableId === table.tableId)?.columns ?? [];
  const categories = columns.filter((column) => ["category", "status"].includes(column.logicalType) && !/date|time|equipment|asset|machine|дата|время|экскаватор|машин/i.test(column.columnName));
  if (categories.length === 1) options.categoryColumns = [categories[0]!.columnName];
  else if (categories.length > 1 && categories.length <= INCOMING_KPI_LIMITS.maxDepth) {
    const ordered = inferNestedCategoryOrder(table, categories.map((column) => column.columnName));
    if (ordered) options.categoryColumns = ordered;
  }
  const measures = columns.filter((column) => column.logicalType === "duration" || column.physicalType === "number" && (durationUnitFromHeader(column.columnName) || table.columnEncodings?.[column.columnName] === "excel_duration_days"));
  if (measures.length === 1) {
    const measure = measures[0]!;
    const excelDurationFormat = table.columnEncodings?.[measure.columnName] === "excel_duration_days";
    const unit = excelDurationFormat ? "days" : durationUnitFromHeader(measure.columnName);
    if (unit) options.duration = { mode: "column", column: measure.columnName, unit };
  }
  if (!options.duration) {
    const starts = columns.filter((column) => column.semanticRole === "event_start" || /^(start|begin|начало)/i.test(column.columnName));
    const ends = columns.filter((column) => column.semanticRole === "event_end" || /^(end|finish|окончание|конец)/i.test(column.columnName));
    if (starts.length === 1 && ends.length === 1) {
      const allIso = table.rows.every((row) => [starts[0]!.columnName, ends[0]!.columnName].every((column) => /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(row[column] ?? "")));
      options.duration = { mode: "timestamps", startColumn: starts[0]!.columnName, endColumn: ends[0]!.columnName, ...(allIso ? { format: "iso" } : {}) };
    }
  }
  if (!options.duration && target?.unit && !durationUnit(target.unit.split("/")[0]!.trim())) {
    const numeric = columns.filter((column) => column.physicalType === "number" && column.logicalType !== "identifier" && !/(^id$|_id$|code$|номер|код)/i.test(column.columnName));
    if (numeric.length === 1) options.duration = { mode: "column", column: numeric[0]!.columnName, unit: "target" };
  }
  if (!target || !/\/\s*(day|d|сут|день)|per\s*day|daily|в\s*сут|за\s*сут|в\s*день/i.test(`${target.unit ?? ""} ${target.name}`)) options.normalization = { mode: "period_total" };
  return options;
}

function inferNestedCategoryOrder(table: DataTable, columns: string[]): string[] | undefined {
  const uniqueCounts = new Map(columns.map((column) => [column, new Set(table.rows.map((row) => (row[column] ?? "").trim())).size]));
  const ordered = [...columns].sort((a, b) => uniqueCounts.get(a)! - uniqueCounts.get(b)!);
  for (let index = 1; index < ordered.length; index += 1) {
    if (uniqueCounts.get(ordered[index - 1]!) === uniqueCounts.get(ordered[index]!)) return undefined;
    const parentByChild = new Map<string, string>();
    for (const row of table.rows) {
      const parent = (row[ordered[index - 1]!] ?? "").trim();
      const child = (row[ordered[index]!] ?? "").trim();
      if (parentByChild.has(child) && parentByChild.get(child) !== parent) return undefined;
      parentByChild.set(child, parent);
    }
  }
  return ordered;
}

function durationUnit(unit: string): "seconds" | "minutes" | "hours" | "days" | undefined {
  if (/^(s|sec|secs|second|seconds|сек|секунд|секунда|секунды)$/i.test(unit)) return "seconds";
  if (/^(m|min|mins|minute|minutes|мин|минут|минута|минуты)$/i.test(unit)) return "minutes";
  if (/^(h|hr|hrs|hour|hours|ч|час|часа|часов|часы)$/i.test(unit)) return "hours";
  if (/^(d|day|days|сутки|суток|день|дня|дней)$/i.test(unit)) return "days";
  return undefined;
}

/** Recognize exact source unit declarations without the heuristic used for local suggestions. */
export function declaredDurationUnitFromHeader(header: string): ReturnType<typeof durationUnit> | "ambiguous" {
  const label = header.normalize("NFKC").trim();
  const groups = /(?:\(([^()]*)\)|\[([^\[\]]*)\])/gu;
  const matches = [...label.matchAll(groups)];
  const declarations = matches.map(match => (match[1] ?? match[2])!.trim());
  const bare = label.replace(groups, " ").trim();
  const words = bare.match(/[\p{L}]+/gu) ?? [];
  const readUnit = (token: string) => {
    const value = token.replace(/\.$/u, "");
    // "m" may be metres or minutes. A second duration declaration cannot disambiguate it.
    if (/^m$/iu.test(value)) return "ambiguous" as const;
    return durationUnit(/^с$/iu.test(value) ? "sec" : value);
  };
  const compound = /\/|\bper\b/iu;
  const bareCompound = /([\p{L}]+\s*(?:\/|\s+per\s+)\s*[\p{L}]+)\.?$/iu.exec(bare)?.[1] ?? "";
  if ([...declarations, bareCompound].some(declaration => {
    if (!compound.test(declaration)) return false;
    const components = declaration.match(/[\p{L}]+/gu)?.filter(token => !/^per$/iu.test(token)) ?? [];
    return components.length > 1 && components.every(token => {
      const value = readUnit(token);
      return value !== undefined && value !== "ambiguous";
    });
  })) return "ambiguous";

  const hints = new Set([...declarations, ...words.filter((word, index) => word.length > 1 || index === words.length - 1)]
    .map(readUnit).filter(unit => unit !== undefined));
  if (hints.size > 1) return "ambiguous";
  if (compound.test(label)) return undefined;

  const last = matches.at(-1);
  const terminal = last && last.index + last[0].length === label.length ? declarations.at(-1)
    : /[()[\]]/u.test(label) ? undefined : /(?:^|[\s_-])([\p{L}]{2,})\.?$/u.exec(label)?.[1];
  const unit = terminal ? readUnit(terminal) : undefined;
  return unit === "ambiguous" ? undefined : unit;
}

function durationUnitFromHeader(header: string): "seconds" | "minutes" | "hours" | "days" | undefined {
  if (/second|\bsecs?\b|сек/i.test(header)) return "seconds";
  if (/minute|\bmins?\b|мин/i.test(header)) return "minutes";
  if (/hour|\bhrs?\b|час|\(h\)/i.test(header)) return "hours";
  if (/\bdays?\b|сут|дней/i.test(header)) return "days";
  return undefined;
}

function resolveOutputUnit(target: Pick<VdtNode, "unit">, normalization: string | undefined, numericInTargetUnit: boolean): { label: string; factor: number } | undefined {
  const label = target.unit?.trim();
  if (!label && numericInTargetUnit) return undefined;
  if (!label) return normalization === "per_day" ? { label: "h/day", factor: 1 } : { label: "hour", factor: 1 };
  const base = label.split("/")[0]!.trim();
  const unit = durationUnit(base);
  if (!unit && !numericInTargetUnit) return undefined;
  if (numericInTargetUnit && /%|percent|ratio|fraction|процент|доля/i.test(label)) return undefined;
  const hasRate = label.includes("/");
  if (hasRate && !/\/\s*(day|days|d|сут|сутки|суток|день|дней)\s*$/i.test(label)) return undefined;
  if (hasRate && normalization !== "per_day") return undefined;
  return { label: normalization === "per_day" ? (hasRate ? label : `${label}/day`) : label, factor: numericInTargetUnit ? 1 : 1 / DURATION_HOURS[unit!] };
}

export function parseDatasetNumber(value: string, format?: IncomingKpiOptions["numberFormat"]): { value?: number; ambiguous: boolean } {
  const trimmed = value.trim();
  if (!trimmed) return { ambiguous: false };
  if (!format && /,|\s/.test(trimmed)) return { ambiguous: true };
  if (!format && /^[+-]?\d{1,3}\.\d{3}$/.test(trimmed)) return { ambiguous: true };
  const pattern = format === "decimal_comma" ? /^[+-]?\d+(?:,\d+)?$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  if (!pattern.test(trimmed)) return { ambiguous: false };
  const number = Number(format === "decimal_comma" ? trimmed.replace(",", ".") : trimmed);
  return Number.isFinite(number) ? { value: number, ambiguous: false } : { ambiguous: false };
}

function parseTimestamp(value: string, options: Extract<NonNullable<IncomingKpiOptions["duration"]>, { mode: "timestamps" }>, excelDateSystem: DataTable["excelDateSystem"]): { value?: number; ambiguous: boolean } {
  if (!value.trim()) return { ambiguous: false };
  if (!options.format) return { ambiguous: true };
  if (options.format === "excel_serial") {
    if (!/^\d+(?:\.\d+)?$/.test(value.trim())) return { ambiguous: false };
    const serial = Number(value);
    if (serial < (excelDateSystem === "1904" ? 0 : 61) || !Number.isFinite(serial)) return { ambiguous: false };
    if (options.timezoneOffsetMinutes === undefined) return { ambiguous: true };
    return { value: Math.round((serial - (excelDateSystem === "1904" ? 24107 : 25569)) * DAY_MS) - options.timezoneOffsetMinutes * 60_000, ambiguous: false };
  }
  let iso = value.trim();
  if (options.format === "dmy" || options.format === "mdy") {
    const match = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})[ T](\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(iso);
    if (!match) return { ambiguous: false };
    const month = options.format === "dmy" ? match[2]! : match[1]!;
    const day = options.format === "dmy" ? match[1]! : match[2]!;
    iso = `${match[3]}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T${match[4]!.padStart(2, "0")}:${match[5]}:${match[6] ?? "00"}`;
  }
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?(Z|[+-]\d\d:\d\d)?$/.exec(iso);
  if (!match || !validCalendarDate(match[1]!) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4] ?? 0) > 59) return { ambiguous: false };
  if (!match[6] && (options.timezoneOffsetMinutes === undefined || !Number.isFinite(options.timezoneOffsetMinutes) || Math.abs(options.timezoneOffsetMinutes) > 840)) return { ambiguous: true };
  const normalized = iso.replace(" ", "T");
  const milliseconds = Date.parse(match[6] ? normalized : `${normalized}Z`) - (match[6] ? 0 : options.timezoneOffsetMinutes! * 60_000);
  return Number.isFinite(milliseconds) ? { value: milliseconds, ambiguous: false } : { ambiguous: false };
}

function timestampLocalTime(milliseconds: number, original: string, options: Extract<NonNullable<IncomingKpiOptions["duration"]>, { mode: "timestamps" }>): number {
  const zone = /(Z|([+-])(\d\d):(\d\d))$/.exec(original.trim());
  const offset = zone ? zone[1] === "Z" ? 0 : (zone[2] === "-" ? -1 : 1) * (Number(zone[3]) * 60 + Number(zone[4])) : options.timezoneOffsetMinutes ?? 0;
  return milliseconds + offset * 60_000;
}

function describeSource(input: AnalyzeRawDatasetInput, table: DataTable, path: Array<{ column: string; value: string }>, calculation: string, options: IncomingKpiOptions, rows: number, totalRows: number): string {
  const duration = options.duration!;
  const columns = duration.mode === "column" ? duration.column : `${duration.startColumn}, ${duration.endColumn}`;
  const period = options.period ? `${options.period.start}–${options.period.end} inclusive` : "reporting period not specified (period total)";
  return `Source: ${input.file.fileName}; table: ${table.name} (${table.tableId}); columns: ${columns}; categories: ${path.map((part) => `${part.column} = ${part.value || "Unspecified [blank]"}`).join(" > ")}; calculation: ${calculation}; period: ${period}; rows: ${rows}/${totalRows}; dataset: ${input.file.contentHash}; stored source: ${input.file.storageRef}${input.file.sourceUrl ? `; source download: ${input.file.sourceUrl}` : ""}.`;
}

function stableId(value: string): string {
  let hash = 2166136261;
  let second = 5381;
  for (let index = 0; index < value.length; index += 1) { hash = Math.imul(hash ^ value.charCodeAt(index), 16777619); second = Math.imul(second, 33) ^ value.charCodeAt(index); }
  return `${(hash >>> 0).toString(36)}_${(second >>> 0).toString(36)}`;
}

function preciseSum(values: number[]): number {
  let sum = 0;
  let compensation = 0;
  for (const value of values) { const adjusted = value - compensation; const next = sum + adjusted; compensation = (next - sum) - adjusted; sum = next; }
  return sum;
}

function round(value: number): number { return Number(value.toPrecision(15)); }
