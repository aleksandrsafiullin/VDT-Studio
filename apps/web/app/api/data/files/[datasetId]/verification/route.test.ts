import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runRawDataDiscovery, type IncomingKpiOptions } from "@vdt-studio/data-harness";
import { openVdtDatabase } from "@vdt-studio/storage";
import { applyChangeSet, EXCEL_MIME_TYPE, productionVolumeProject, type VdtProject } from "@vdt-studio/vdt-core";
import { cell, workbookParts } from "../../../../agent/runs/workbook-test-helpers";
import { buildFileProof, parseProofTables } from "../../../file-proof";
import { readDatasetFile, saveDatasetFile, type StoredDatasetFile } from "../../../store";
import { verificationWorkbook } from "../../../verification-sheet";
import { GET } from "./route";

const requireHarness = createRequire(createRequire(import.meta.url).resolve("@vdt-studio/data-harness"));
const XLSX = requireHarness("xlsx") as {
  utils: { book_new(): unknown; aoa_to_sheet(rows: unknown[][]): unknown; book_append_sheet(book: unknown, sheet: unknown, name: string): void };
  write(book: unknown, options: object): ArrayBuffer;
  read(bytes: Uint8Array, options: object): { SheetNames: string[]; Sheets: Record<string, Record<string, { v: number | string; f?: string }>> };
};
const projectId = "project_proof";
const vdtId = "vdt_proof";
const datasetId = "dataset_proof";
const revisionId = "revision_proof";
const uploadedAt = "2026-12-17T00:00:00.000Z";
const downtime = [
  ["event_id", "Дата", "Тип", "Причина", "Минуты"],
  ["E1", "2026-12-01", "Плановые", "ППР", 90], ["E2", "2026-12-01", "Внеплановые", "Гидравлика", 45],
  ["E3", "2026-12-01", "Плановые", "Осмотр", 60], ["E4", "2026-12-02", "Плановые", "ППР", 30],
  ["E5", "2026-12-02", "Внеплановые", "Гидравлика", 45], ["E6", "2026-12-02", "Внеплановые", "Электрика", 30]
];
const ledger = [
  ["ID", "Статья", "Операция", "Сегмент", "Сумма"],
  [1, "Выручка", "Продажа", "A", 120], [2, "Расход", "Аренда", "Офис", -70], [3, "Выручка", "Продажа", "B", 80],
  [4, "Выручка", "Возврат", "A", -20], [5, "Прочий доход", "Проценты", "Офис", 40], [6, "Выручка", "Продажа", "A", 50]
];
function source(bytes: Uint8Array, fileName = "События.xlsx"): StoredDatasetFile {
  return { datasetId, bytes, textPreview: "", metadata: {
    storageRef: datasetId, fileName, mimeType: EXCEL_MIME_TYPE, sizeBytes: bytes.length, uploadedAt, projectId, vdtId,
    contentHash: "sha256:" + createHash("sha256").update(bytes).digest("hex")
  } };
}

function workbook(rows: unknown[][], name = "Журнал", duplicate = false) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  if (duplicate) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Итог"], [{ t: "n", f: "2+2", v: 4 }]]), "Сверка VDT");
  return source(new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })));
}

async function saved(file: StoredDatasetFile, revenue = false, edits: IncomingKpiOptions = {}) {
  const project = structuredClone(productionVolumeProject);
  project.id = "graph_proof";
  project.scenarios = [];
  project.versions = [];
  project.dataSources = [];
  project.rootNodeId = revenue ? "revenue" : "work";
  const common = { status: "accepted" as const, aiGenerated: false, createdAt: uploadedAt, updatedAt: uploadedAt };
  project.graph = revenue ? {
    nodes: [{ ...common, type: "root_kpi", id: "revenue", name: "Выручка", unit: "₸" }], edges: []
  } : {
    nodes: [
      { ...common, type: "root_kpi", id: "work", name: "Работа", formula: "24 - loss", unit: "h/day" },
      { ...common, type: "input", id: "loss", name: "Простои", unit: "h/day" }
    ],
    edges: [{ id: "edge_work", sourceNodeId: "work", targetNodeId: "loss", relation: "formula_dependency", aiGenerated: false }]
  };
  const options: IncomingKpiOptions = revenue ? {
    categoryColumns: ["Сегмент"], rowFilter: { column: "Статья", value: "Выручка" },
    duration: { mode: "column", column: "Сумма", unit: "target" }, normalization: { mode: "period_total" }
  } : {
    categoryColumns: ["Тип", "Причина"], eventIdColumn: "event_id", duration: { mode: "column", column: "Минуты", unit: "minutes" },
    dateColumn: "Дата", dateFormat: "iso", period: { start: "2026-12-01", end: "2026-12-02" },
    normalization: { mode: "per_day", basis: "calendar_days", denominator: 2 }
  };
  const snapshot = await runRawDataDiscovery({
    datasetId, file: file.metadata, bytes: file.bytes, project,
    entryContext: { source: "node_file_action", targetNodeId: revenue ? "revenue" : "loss", purpose: "incoming_kpis" },
    incomingKpiOptions: { tableId: "sheet_1", confirmed: true, ...options, ...edits }
  });
  expect(snapshot.status, JSON.stringify(snapshot.incomingKpi?.blockingReasons)).toBe("waiting_review");
  const change = snapshot.changeSetPreview!;
  const all = new Set([...change.additions, ...change.updates, ...change.deletions, ...change.edgeChanges,
    ...(change.dataSourceChanges ?? []), ...(change.dataMappingChanges ?? []), ...(change.taxonomyChanges ?? [])].map(e => e.id));
  const applied = applyChangeSet(project, change, all);
  expect(applied.success).toBe(true);
  return { project: applied.project, name: project.name, revisionId, revisionNo: 1, createdAt: uploadedAt };
}

async function download(file: StoredDatasetFile, project: VdtProject) {
  const dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "vdt-proof-")));
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  try {
    const database = openVdtDatabase(dataDir, { dataDir });
    try {
      database.createProject({ id: projectId, name: "Test" });
      database.createVdt({ id: vdtId, projectId, rootKpi: "Результат", name: "Модель" });
      database.saveVdtRevision({ id: revisionId, projectId, vdtId, revisionNo: 1, source: "user", project });
    } finally { database.close(); }
    const owner = { projectId, vdtId, dataDir };
    await saveDatasetFile(file, owner);
    globalThis.__vdtDataApiStore = undefined;
    const request = (params = {}, headers = {}) => {
      const query = new URLSearchParams({ projectId, vdtId, hash: file.metadata.contentHash, revisionId, ...params });
      return GET(new Request("http://localhost:3000/api/data/files/" + datasetId + "/verification?" + query, { headers }), { params: Promise.resolve({ datasetId }) });
    };
    expect((await request({}, { origin: "https://another.example" })).status).toBe(403);
    expect((await request({ revisionId: "revision_old" })).status).toBe(409);
    expect((await request({ hash: "sha256:" + "0".repeat(64) })).status).toBe(409);
    expect((await request({ vdtId: "vdt_another" })).status).toBe(404);
    const response = await request();
    expect(response.status, response.ok ? "" : await response.clone().text()).toBe(200);
    expect(response.headers.get("content-type")).toBe(EXCEL_MIME_TYPE);
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const retained = await readDatasetFile(datasetId, owner);
    expect(Buffer.from(retained!.bytes).equals(Buffer.from(file.bytes))).toBe(true);
    return new Uint8Array(await response.arrayBuffer());
  } finally {
    globalThis.__vdtDataApiStore = undefined;
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  }
}

describe("file-backed XLSX verification", () => {
  it("reopens the saved tree, attaches a live sheet, and retains every existing formula and original byte", async () => {
    const file = workbook(downtime, "Журнал 'А' 1", true);
    const { project } = await saved(file);
    const trace = buildFileProof(file, await parseProofTables(file), project);
    expect(trace.find(p => p.name === "ППР")).toMatchObject({ rowIndexes: [0, 3], calculatedValue: 1, savedValue: 1, difference: 0 });
    expect(trace.find(p => p.name === "Простои")).toMatchObject({ rowIndexes: [0, 1, 2, 3, 4, 5], calculatedValue: 2.5, savedValue: 2.5 });
    const copy = await download(file, project);
    const original = workbookParts(file.bytes);
    const parts = workbookParts(copy);
    for (const key of ["xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]) expect(parts[key]).toBe(original[key]);
    const book = XLSX.read(copy, { type: "array" });
    expect(book.SheetNames).toEqual(["Журнал 'А' 1", "Сверка VDT", "Сверка VDT 2"]);
    expect(book.Sheets["Сверка VDT"]!.A2!.f).toBe("2+2");
    const proof = book.Sheets["Сверка VDT 2"]!;
    const ppr = 5 + trace.findIndex(p => p.name === "ППР");
    expect(proof["D" + ppr]!.f).toContain("'Журнал ''А'' 1'!$E$2:$E$7");
    expect(proof["D" + ppr]!.f).toContain("2026-12-02");
    expect(proof["D" + ppr]!.f).toContain("/60/2");
    expect(proof["C" + ppr]!.v).toContain("2, 5");
    expect(proof.A2!.v).toContain(file.metadata.contentHash);
    expect(proof.D5!.f).toContain("D6");
    expect(proof.D5!.v).toBe(21.5);
    expect(proof.E5!.v).toBe(21.5);
    expect(proof.F5!.f).toContain("D5-E5");
  });

  it("filters before normalizing one day and replays a confirmed reason classification", async () => {
    const file = workbook(downtime);
    const revision = await saved(file, false, {
      period: { start: "2026-12-01", end: "2026-12-01" }, normalization: { mode: "per_day", basis: "calendar_days", denominator: 1 },
      categoryColumns: ["Причина"], classification: { column: "Причина", entries: [
        { value: "ППР", group: "Плановые" }, { value: "Осмотр", group: "Плановые" },
        { value: "Гидравлика", group: "Внеплановые" }, { value: "Электрика", group: "Внеплановые" }
      ] }
    });
    const trace = buildFileProof(file, await parseProofTables(file), revision.project);
    expect(trace.find(p => p.name === "Работа")).toMatchObject({ rowIndexes: [0, 1, 2], calculatedValue: 20.75, savedValue: 20.75 });
    const part = workbookParts(await verificationWorkbook(file, revision))["xl/worksheets/vdt-verification.xml"]!;
    expect(cell(part, "D5").value).toBe(20.75);
    const formula = cell(part, "D" + (5 + trace.findIndex(p => p.name === "Плановые"))).formula;
    expect(formula).toContain("ППР");
    expect(formula).toContain("Осмотр");
    expect(formula).not.toContain("2026-12-02");
  });

  it("includes returns, excludes other accounts and reveals a drift in the saved tree", async () => {
    const file = workbook(ledger, "Проводки");
    const revision = await saved(file, true);
    const a = revision.project.graph.nodes.find(n => n.name === "A")!;
    a.baselineValue = 145;
    a.value = 145;
    const trace = buildFileProof(file, await parseProofTables(file), revision.project);
    expect(trace[0]).toMatchObject({ rowIndexes: [0, 2, 3, 5], calculatedValue: 230, savedValue: 225, difference: 5 });
    expect(trace.find(p => p.name === "A")).toMatchObject({ rowIndexes: [0, 3, 5], calculatedValue: 150, difference: 5 });
    const part = workbookParts(await verificationWorkbook(file, revision))["xl/worksheets/vdt-verification.xml"]!;
    expect(cell(part, "D5").value).toBe(230);
    expect(cell(part, "E5").value).toBe(225);
    expect(cell(part, "F5").value).toBe(5);
    expect(part).toContain("Выручка");
    expect(part).toContain("SUMPRODUCT");
    expect(part).toContain("$B$2:$B$7");
    expect(part).toContain("$E$2:$E$7");
  });

  it("refuses unverified mappings and unsupported original formats", async () => {
    const file = workbook(ledger);
    const revision = await saved(file, true);
    const a = revision.project.graph.nodes.find(n => n.name === "A")!;
    a.dataMapping!.incomingKpi!.contentHash = "sha256:" + "1".repeat(64);
    const trace = buildFileProof(file, await parseProofTables(file), revision.project);
    expect(trace.find(p => p.name === "A")?.calculatedValue).toBeNull();
    await expect(verificationWorkbook(file, revision)).rejects.toMatchObject({ code: "DATA_VERIFICATION_UNSUPPORTED" });
    await expect(verificationWorkbook(source(file.bytes, "legacy.xls"), revision)).rejects.toMatchObject({ code: "DATA_VERIFICATION_UNSUPPORTED" });
  });

  it("replays materialized agent queries against full source rows and binds the original query digest", async () => {
    const file = workbook(ledger);
    const revision = await saved(file, true);
    const node = revision.project.graph.nodes.find(n => n.name === "A")!;
    const query = {
      datasetId, tableId: "sheet_1", groupBy: ["Сегмент"], filters: [{ column: "Статья", equals: "Выручка" }],
      metrics: [{ name: "amount", operation: "sum", column: "Сумма", scale: 2 }]
    };
    const note = { contentHash: file.metadata.contentHash, query, group: ["A"], metric: "amount", totalRows: 6, matchedRows: 4 };
    delete node.dataMapping;
    node.valueSource = {
      sourceTier: "uploaded_data", catalogRef: datasetId + ":sha256:" + createHash("sha256").update(JSON.stringify(query)).digest("hex"),
      note: JSON.stringify(note)
    };
    node.baselineValue = 300;
    const tables = await parseProofTables(file);
    const trace = buildFileProof(file, tables, revision.project);
    expect(trace.find(p => p.name === "A")).toMatchObject({ calculatedValue: 300, savedValue: 300, rowIndexes: [0, 3, 5] });
    const book = XLSX.read(await verificationWorkbook(file, revision), { type: "array" });
    expect(book.Sheets["Сверка VDT"]!.D6!.f).toContain(")*2");
    query.metrics[0]!.scale = 3;
    node.valueSource.note = JSON.stringify(note);
    expect(buildFileProof(file, tables, revision.project).find(p => p.name === "A")?.issue).toBeDefined();
  });

  it("isolates a retained zero branch and treats formula-looking labels as plain text", async () => {
    const file = workbook([ledger[0]!, ledger[1]!, [], ...ledger.slice(2)]);
    const revision = await saved(file, true);
    const graph = revision.project.graph;
    const target = graph.nodes[0]!;
    const name = '=HYPERLINK("https://example.invalid","x")';
    graph.nodes.push({ id: "old", type: "input", name, baselineValue: 50, unit: "₸", status: "edited", aiGenerated: false,
      tags: ["file_inactive"], createdAt: uploadedAt, updatedAt: uploadedAt });
    target.formula += " + old";
    const trace = buildFileProof(file, await parseProofTables(file), revision.project);
    expect(trace[0]).toMatchObject({ calculatedValue: 230, savedValue: 280, difference: -50 });
    expect(trace.map(p => p.nodeId)).not.toContain("old");
    const sheet = XLSX.read(await verificationWorkbook(file, revision), { type: "array" }).Sheets["Сверка VDT"]!;
    expect(sheet.A8!.v).toBe(name);
    expect(sheet.A8!.f).toBeUndefined();
    expect(sheet.D8!.f).toBe("0");
    expect(sheet.D6!.f).toContain("$E$2");
    expect(sheet.D6!.f).toContain("$E$6");
    expect(sheet.D6!.f).toContain("$E$8");
    expect(sheet.D6!.f).not.toContain("$E$4");
    expect(sheet.G6!.v).toContain("зафиксирован");
  });
});
