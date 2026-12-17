import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { applyChangeSet, calculateGraph, productionVolumeProject, type VdtChangeSet } from "@vdt-studio/vdt-core";
import {
  parseRetainedDataset, reanalyzeDiscoveryWithUserEdits, replayIncomingKpiRows, runRawDataDiscovery,
  validateDiscoveryApply, type AnalyzeRawDatasetInput, type IncomingKpiOptions
} from "./index";

const journal = [
  ["event_id", "Дата", "Тип", "Причина", "Минуты"],
  ["E1", "2026-12-01", "Плановые", "ППР", 90],
  ["E2", "2026-12-01", "Внеплановые", "Гидравлика", 45],
  ["E3", "2026-12-01", "Плановые", "Осмотр", 60],
  ["E4", "2026-12-02", "Плановые", "ППР", 30],
  ["E5", "2026-12-02", "Внеплановые", "Гидравлика", 45],
  ["E6", "2026-12-02", "Внеплановые", "Электрика", 30]
];

const period = { start: "2026-12-01", end: "2026-12-02" };
const oneDay = { start: period.start, end: period.start };
const daily = (denominator: number) => ({ mode: "per_day", basis: "calendar_days", denominator } as const);
function input(rows: Array<Array<string | number>>, options: IncomingKpiOptions = {}, formattedDates = false): AnalyzeRawDatasetInput {
  const project = structuredClone(productionVolumeProject);
  const root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
  project.graph = { nodes: [{ ...root, formula: undefined, unit: "h/day", name: "Простои" }], edges: [] };
  project.scenarios = [];
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  if (formattedDates) {
    for (let row = 2; row <= rows.length; row++) sheet["B" + row].z = "yyyy-mm-dd";
  }
  XLSX.utils.book_append_sheet(book, sheet, "Журнал");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer;
  return {
    datasetId: "ds_filter", project, bytes,
    file: { fileName: "test.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sizeBytes: bytes.byteLength, storageRef: "ds_filter", contentHash: createHash("sha256").update(bytes).digest("hex"), uploadedAt: "2026-12-17T00:00:00Z" },
    entryContext: { purpose: "incoming_kpis", targetNodeId: root.id },
    incomingKpiOptions: {
      tableId: "sheet_1", categoryColumns: ["Тип", "Причина"], duration: { mode: "column", column: "Минуты", unit: "minutes" },
      normalization: daily(2), period, confirmed: true, ...options
    }
  };
}

function savedProject(source: AnalyzeRawDatasetInput, changes: VdtChangeSet) {
  const ids = new Set([...changes.additions, ...changes.updates, ...(changes.dataSourceChanges ?? [])].map(item => item.id));
  const applied = applyChangeSet(source.project, changes, ids);
  expect(applied.success).toBe(true);
  return JSON.parse(JSON.stringify(applied.project)) as typeof applied.project;
}

describe("reviewed incoming KPI row selection and replay", () => {
  it("orders each cause under its own parent, then traces PPR to events 1 and 4 after a round trip", async () => {
    const source = input(journal);
    const snapshot = await runRawDataDiscovery(source);
    expect(snapshot.status).toBe("waiting_review");
    expect(snapshot.incomingKpi?.hierarchy.map(entry => [entry.name, entry.baselineValue])).toEqual([
      ["Плановые", 1.5], ["ППР", 1], ["Осмотр", 0.5], ["Внеплановые", 1], ["Гидравлика", 0.75], ["Электрика", 0.25]
    ]);
    const project = savedProject(source, snapshot.changeSetPreview!);
    expect(calculateGraph(project).rootValue).toBe(2.5);
    const table = (await parseRetainedDataset(source)).tables[0]!;
    for (const node of project.graph.nodes.filter(node => node.dataMapping)) {
      const lineage = node.dataMapping!.incomingKpi!;
      expect(lineage).toMatchObject({ contentHash: source.file.contentHash, tableId: "sheet_1", datasetId: source.datasetId,
        dateColumn: "Дата", period, eventIdColumn: "event_id", denominator: 2, factor: 1 / 60, unit: "h/day" });
      const replay = replayIncomingKpiRows(table, lineage);
      expect(replay.total).toBe(node.baselineValue);
      if (node.name === "ППР") {
        expect(replay.rowIndexes.map(index => table.rows[index]!.event_id)).toEqual(["E1", "E4"]);
        expect(replay.values).toEqual([0.75, 0.25]);
        expect(() => replayIncomingKpiRows(table, { ...lineage, factor: 1 })).toThrow(/conversion/);
        expect(() => replayIncomingKpiRows(table, { ...lineage, denominator: 1 })).toThrow(/denominator/);
        expect(() => replayIncomingKpiRows(table, { ...lineage, rowCount: 1 })).toThrow(/coverage/);
      }
    }
  });

  it("filters by date before duration and division, including an Excel serial calendar", async () => {
    for (const nativeDates of [false, true]) {
      const rows = structuredClone(journal);
      for (const row of rows.slice(1)) {
        if (row[1] === period.end) row[4] = "out of scope";
        if (nativeDates) row[1] = Date.parse(String(row[1])) / 86_400_000 + 25_569;
      }
      const source = input(rows, { normalization: daily(1), period: oneDay }, nativeDates);
      const snapshot = await runRawDataDiscovery(source);
      expect(snapshot.status).toBe("waiting_review");
      expect(snapshot.incomingKpi?.options.dateFormat).toBe(nativeDates ? "excel_serial" : "iso");
      expect(snapshot.incomingKpi?.summary?.total).toBe(3.25);
      expect(snapshot.incomingKpi?.coverage).toMatchObject({ includedRows: 3, excludedRows: 3 });
      expect(snapshot.incomingKpi?.excludedPreview?.map(row => row.event)).toEqual(["E4", "E5", "E6"]);
      const project = savedProject(source, snapshot.changeSetPreview!);
      expect(24 - calculateGraph(project).rootValue!).toBe(20.75);
      const table = (await parseRetainedDataset(source)).tables[0]!;
      const lineage = project.graph.nodes.find(n => n.name === "ППР")!.dataMapping!.incomingKpi!;
      const replay = replayIncomingKpiRows(table, lineage);
      expect(replay.rowIndexes).toEqual([0]);
      if (nativeDates) {
        expect(lineage.excelDateSystem).toBe("1900");
        expect(() => replayIncomingKpiRows(table, { ...lineage, excelDateSystem: "1904" })).toThrow(/Excel date system/);
      }
      expect(replay.excludedRows.filter(r => r.reason === "period").map(r => r.index)).toEqual([3, 4, 5]);
    }
  });

  it("intersects an exact row filter and local date boundaries, preserving both exclusion reasons", async () => {
    const rows = structuredClone(journal);
    rows[1]![1] = "2026-12-01T00:30:00+05:00";
    rows[4]![1] = "2026-12-02T00:30:00+05:00";
    const source = input(rows, { normalization: daily(1), period: oneDay, categoryColumns: ["Причина"],
      rowFilter: { column: "Тип", value: "Плановые" } });
    const snapshot = await runRawDataDiscovery(source);
    expect(snapshot.incomingKpi?.summary?.total).toBe(2.5);
    expect(snapshot.incomingKpi?.coverage).toMatchObject({ includedRows: 2, excludedRows: 4 });
    expect(snapshot.incomingKpi?.excludedPreview?.map(row => [row.event, row.reason])).toEqual([
      ["E2", "filter"], ["E4", "period"], ["E5", "filter"], ["E6", "filter"]
    ]);
  });

  it("uses equivalent timestamp endpoints for recorded minutes and asks when a day splits an event", async () => {
    const rows = [
      ["Reason", "Start", "End", "Минуты"],
      ["Repair", "2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z", 60],
      ["Inspection", "2026-12-01T23:00:00Z", "2026-12-02T01:00:00Z", 120]
    ];
    const whole = await runRawDataDiscovery(input(rows, { categoryColumns: ["Reason"] }));
    expect(whole.incomingKpi?.options.dateColumn).toBe("Start");
    expect(whole.incomingKpi?.summary?.total).toBe(1.5);
    const firstDay = input(rows, { categoryColumns: ["Reason"], period: oneDay, normalization: daily(1) });
    const split = await runRawDataDiscovery(firstDay);
    expect(split.incomingKpi?.questions.some(q => q.field === "dateColumn")).toBe(true);
    expect(split.incomingKpi?.summary).toBeUndefined();
    const end = await reanalyzeDiscoveryWithUserEdits(firstDay, split, { incomingKpiOptions: { dateColumn: "End", confirmed: true } });
    expect(end.incomingKpi?.summary?.total).toBe(1);
  });

  it("does not guess ambiguous date columns, formats or missing event dates", async () => {
    const rows = [["Дата", "Дата заказа", "Причина", "Минуты"], ["01.12.2026", "2026-12-20", "ППР", 30]];
    const source = input(rows, { normalization: daily(1), period: oneDay, categoryColumns: ["Причина"] });
    const first = await runRawDataDiscovery(source);
    expect(first.incomingKpi?.questions.some(q => q.field === "dateColumn")).toBe(true);
    expect(first.changeSetPreview?.additions).toEqual([]);
    const wrong = await reanalyzeDiscoveryWithUserEdits(source, first, { incomingKpiOptions: { dateColumn: "Дата", confirmed: true } });
    expect(wrong.incomingKpi?.blockingReasons.join(" ")).toContain("invalid reporting dates");
    const corrected = await reanalyzeDiscoveryWithUserEdits(source, wrong, { incomingKpiOptions: { dateFormat: "dmy", confirmed: true } });
    expect(corrected.incomingKpi?.summary?.total).toBe(0.5);
    const mismatch = await reanalyzeDiscoveryWithUserEdits(source, corrected, { incomingKpiOptions: { dateColumn: "Дата заказа", confirmed: true } });
    expect(mismatch.incomingKpi?.blockingReasons.join(" ")).toMatch(/No rows/);
    expect(validateDiscoveryApply(mismatch).some(result => result.status === "error")).toBe(true);
    const clear = await reanalyzeDiscoveryWithUserEdits(source, mismatch, { incomingKpiOptions: {
      period: null, normalization: { mode: "period_total" }, confirmed: true
    } });
    expect(clear.incomingKpi?.options.period).toBeNull();
  });

  it("keeps duplicates visible even when the second event lies outside the reporting period", async () => {
    const rows = structuredClone(journal);
    rows[6]![0] = "E1";
    const snapshot = await runRawDataDiscovery(input(rows, { normalization: daily(1), period: oneDay }));
    expect(snapshot.incomingKpi?.blockingReasons.join(" ")).toContain('Duplicate event IDs');
    expect(snapshot.changeSetPreview?.additions).toEqual([]);
  });

  it("suggests a reviewed classification, keeps unknowns explicit and never counts a cause twice", async () => {
    const rows = journal.map(row => row.filter((_, index) => index !== 2));
    const source = input(rows, { categoryColumns: ["Причина"] });
    const snapshot = await runRawDataDiscovery(source);
    const suggestion = snapshot.incomingKpi!.suggestedClassification!;
    expect(suggestion.entries.find(item => item.value === "ППР")?.group).toBe("Плановые");
    expect(suggestion.entries.find(item => item.value === "Гидравлика")?.group).toBe("");
    expect(snapshot.incomingKpi?.options.classification).toBeUndefined();
    const confirmed = await reanalyzeDiscoveryWithUserEdits(source, snapshot, { incomingKpiOptions: {
      classification: { column: suggestion.column, entries: [
        { value: "ППР", group: "Плановые" }, { value: "Гидравлика", group: "Внеплановые" }
      ] }, confirmed: true
    } });
    expect(confirmed.status).toBe("waiting_review");
    const project = savedProject(source, confirmed.changeSetPreview!);
    expect(calculateGraph(project).rootValue).toBe(2.5);
    const table = (await parseRetainedDataset(source)).tables[0]!;
    const unclassified = project.graph.nodes.find(node => node.name === "Не классифицировано")!;
    expect(replayIncomingKpiRows(table, unclassified.dataMapping!.incomingKpi!).rowIndexes).toEqual([2, 5]);
    const duplicate = await reanalyzeDiscoveryWithUserEdits(source, snapshot, { incomingKpiOptions: {
      classification: { column: suggestion.column, entries: [
        { value: "ППР", group: "A" }, { value: " ППР ", group: "B" }
      ] }, confirmed: true
    } });
    expect(duplicate.incomingKpi?.blockingReasons.join(" ")).toContain("duplicated classification");
    expect(duplicate.changeSetPreview?.additions).toEqual([]);
  });

  it("retains an unconfirmed provider classification, fills unknown causes and keeps the audit through edits", async () => {
    const source = input(journal.map(row => row.filter((_, index) => index !== 2)), { categoryColumns: ["Причина"], confirmed: false });
    const classification = { column: "Причина", entries: [{ value: "ППР", group: "Maintenance" }] };
    const proposal = await runRawDataDiscovery({ ...source, provider: {
      async completeStructured(params) {
        const payload = params.input as { incomingKpiOptions?: IncomingKpiOptions };
        expect(payload.incomingKpiOptions?.classification).toBeUndefined();
        if (params.taskType === "data_agent_decision") return { type: "final_proposal", rationale: "Use the observed cause column." } as never;
        return {
          datasetId: source.datasetId,
          summary: { rowCount: 6, tableCount: 1, likelyDatasetKind: "events", confidence: 0.8, description: "Classify event causes." },
          incomingKpiOptions: { classification, confirmed: true, rowFilter: { column: "Причина", value: "ППР" } },
          columns: [], metricCandidates: [], assumptions: [], questionsForUser: [], warnings: []
        } as never;
      }
    } });
    expect(proposal.status).toBe("needs_user_input");
    expect(proposal.incomingKpi?.options.classification).toEqual(classification);
    expect(proposal.incomingKpi?.suggestedClassification?.entries).toHaveLength(4);
    expect(proposal.incomingKpi?.options.rowFilter).toBeUndefined();
    expect(proposal.incomingKpi?.options.confirmed).not.toBe(true);
    const reviewed = await reanalyzeDiscoveryWithUserEdits(source, proposal, { incomingKpiOptions: { confirmed: true } });
    expect(reviewed.status).toBe("waiting_review");
    expect(reviewed.incomingKpi?.summary?.total).toBe(2.5);
    const missing = reviewed.incomingKpi?.hierarchy.find(node => node.name === "Не классифицировано");
    expect(missing?.baselineValue).toBe(1.5);
    expect(reviewed.auditLog.filter(entry => entry.taskType).map(entry => entry.taskType)).toEqual([
      "data_agent_decision", "analyze_raw_dataset", "review_dataset_proposal"
    ]);
    expect(new Set(reviewed.auditLog.map(entry => entry.id)).size).toBe(reviewed.auditLog.length);
    expect(reviewed.auditLog.every((entry, i) => entry.step === i + 1)).toBe(true);
  });

  it("requests a policy for a mixed ledger without a matching label, then explains the return and excluded accounts", async () => {
    const source = input([
      ["ID", "Статья", "Операция", "Сегмент", "Сумма"],
      ["L01", "Выручка", "Продажа", "A", 120], ["L02", "Расход", "Аренда", "Офис", -70],
      ["L03", "Выручка", "Продажа", "B", 80], ["L04", "Выручка", "Возврат", "A", -20],
      ["L05", "Прочий доход", "Продажа актива", "Офис", 40], ["L06", "Выручка", "Продажа", "A", 50]
    ]);
    Object.assign(source.project.graph.nodes[0]!, { name: "Sales revenue", unit: "₸" });
    source.incomingKpiOptions = undefined;
    const initial = await runRawDataDiscovery(source);
    expect(initial.incomingKpi?.requiresScopeChoice).toBe(true);
    expect(initial.incomingKpi?.suggestedRowFilter).toBeUndefined();
    expect(initial.incomingKpi?.options.categoryColumns).toEqual(["Сегмент"]);
    expect(initial.incomingKpi?.summary).toBeUndefined();
    const preview = await reanalyzeDiscoveryWithUserEdits(source, initial, { incomingKpiOptions: {
      rowFilter: { column: "Статья", value: "Выручка" }, confirmed: true
    } });
    expect(preview.incomingKpi?.negativePreview).toEqual([{ dataRow: 4, operation: "Возврат", amount: -20 }]);
    expect(preview.incomingKpi?.excludedPreview?.map(row => [row.operation, row.amount])).toEqual([
      ["Аренда", "-70"], ["Продажа актива", "40"]
    ]);
    expect(preview.incomingKpi?.suggestedClassification).toBeUndefined();
    const project = savedProject(source, preview.changeSetPreview!);
    expect(calculateGraph(project).rootValue).toBe(230);
    const table = (await parseRetainedDataset(source)).tables[0]!;
    const segmentA = project.graph.nodes.find(node => node.name === "A")!;
    const replay = replayIncomingKpiRows(table, segmentA.dataMapping!.incomingKpi!);
    expect(replay.rowIndexes.map(index => table.rows[index]!.ID)).toEqual(["L01", "L04", "L06"]);
    expect(replay.total).toBe(150);
  });

  it("asks which transactions belong to revenue before calculating, retaining signed corrections and excluded rows", async () => {
    const source = input([
      ["Статья", "Сегмент", "Сумма"], ["Выручка", "A", 120], ["Аренда", "Офис", -70],
      ["Выручка", "B", 80], ["Выручка", "A", -20], ["Прочий доход", "Офис", 40], ["Выручка", "A", 50]
    ], { period: undefined, normalization: { mode: "period_total" }, duration: { mode: "column", column: "Сумма", unit: "target" }, categoryColumns: ["Сегмент"] });
    Object.assign(source.project.graph.nodes[0]!, { name: "Выручка", unit: "₸" });
    const initial = await runRawDataDiscovery(source);
    expect(initial.status).toBe("needs_user_input");
    expect(initial.changeSetPreview?.additions).toEqual([]);
    expect(initial.incomingKpi?.suggestedRowFilter).toEqual({ column: "Статья", value: "Выручка" });
    const selected = await reanalyzeDiscoveryWithUserEdits(source, initial, { incomingKpiOptions: { rowFilter: initial.incomingKpi?.suggestedRowFilter, confirmed: true } });
    expect(selected.incomingKpi?.summary).toEqual({ total: 230, unit: "₸", negativeRows: 1, negativeTotal: -20 });
    expect(selected.incomingKpi?.excludedPreview?.map(row => [row.value, row.amount])).toEqual([["Аренда", "-70"], ["Прочий доход", "40"]]);
    expect(selected.incomingKpi?.hierarchy.map(row => row.baselineValue)).toEqual([150, 80]);
    const all = await reanalyzeDiscoveryWithUserEdits(source, initial, { incomingKpiOptions: { rowFilter: null, confirmed: true } });
    expect(all.incomingKpi?.summary?.total).toBe(200);
  });
});
