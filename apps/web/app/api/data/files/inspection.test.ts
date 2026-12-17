import { mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openVdtDatabase, SqliteVdtDatabase } from "@vdt-studio/storage";
import { applyChangeSet, calculateGraph, EXCEL_MIME_TYPE, productionVolumeProject, type VdtProject } from "@vdt-studio/vdt-core";
import type { DataDiscoveryRunSnapshot } from "@vdt-studio/data-harness";
import type { ProjectFileSource } from "@/lib/project-files-client";
import { suggestedFillMatches, type BranchSnapshot } from "@/lib/file-branch-review";
import { fileSourcesForNode, sourceEndpoint, type FileHistory, type InspectQuery, type SourceInspection } from "@/lib/file-inspection";
import { POST as discover } from "../discovery/runs/route";
import { POST as reconcile } from "../discovery/runs/[runId]/reconcile/route";
import { POST as cancel } from "../discovery/runs/[runId]/cancel/route";
import { GET as history } from "./[datasetId]/history/route";
import { GET as inspect } from "./[datasetId]/inspect/route";
import { GET as verify } from "./[datasetId]/verification/route";
import { GET as download, PATCH as update } from "./[datasetId]/route";
import { POST as upload } from "./route";

const projectId = "project_file_reader";
const csv = [
  "event_id,Дата,Тип,Причина,Минуты",
  "E1,2026-12-01,Плановые,ППР,90",
  "E2,2026-12-01,Внеплановые,Гидравлика,45",
  "E3,2026-12-01,Плановые,Осмотр,60",
  "E4,2026-12-02,Плановые,ППР,30",
  "E5,2026-12-02,Внеплановые,Гидравлика,45",
  "E6,2026-12-02,Внеплановые,Электрика,30"
].join("\n");
const first = "two_days";
const second = "one_day";
const origin = "http://localhost:3000";
let dataDir: string;
let source: ProjectFileSource;

function storage<T>(run: (db: ReturnType<typeof openVdtDatabase>) => T): T {
  const db = openVdtDatabase(dataDir, { dataDir });
  try { return run(db); } finally { db.close(); }
}

async function uploaded(content: string | ArrayBuffer, name = "Простои.csv") {
  const form = new FormData();
  form.set("projectId", projectId);
  form.set("file", new File([content], name, { type: typeof content === "string" ? "text/csv" : EXCEL_MIME_TYPE }));
  const response = await upload(new Request(origin + "/api/data/files", { method: "POST", body: form }));
  expect(response.status).toBe(200);
  return await response.json() as ProjectFileSource;
}
const params = () => ({ params: Promise.resolve({ datasetId: source.datasetId }) });
function request(query: Partial<InspectQuery> = {}, path: "inspect" | "history" = "inspect") {
  return new Request(origin + sourceEndpoint(source.datasetId, path, { projectId, hash: source.file.contentHash, ...query }));
}
async function read(query: Partial<InspectQuery> = {}) {
  const response = await inspect(request(query), params());
  const result = await response.json() as SourceInspection;
  expect(response.status, JSON.stringify(result)).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return result;
}
async function change(action: "attach" | "detach" | "archive", vdtId?: string) {
  const endpoint = origin + "/api/data/files/" + source.datasetId + "?projectId=" + projectId;
  const response = await update(new Request(endpoint, { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, vdtId }) }), params());
  expect(response.status).toBe(200);
}

function draft(vdtId: string): VdtProject {
  const project = structuredClone(productionVolumeProject);
  project.id = "graph_" + vdtId;
  const root = project.graph.nodes.find(node => node.id === project.rootNodeId)!;
  root.name = "Простои";
  root.unit = "h/day";
  root.formula = undefined;
  project.graph = { nodes: [root], edges: [] };
  project.scenarios = [];
  project.dataSources = [];
  return project;
}

async function mapAndSave(vdtId: string, days: 1 | 2 | "ledger") {
  const project = draft(vdtId);
  const revenue = days === "ledger";
  if (revenue) Object.assign(project.graph.nodes[0]!, { name: "Выручка", unit: "₸" });
  storage(db => {
    db.createVdt({ id: vdtId, projectId, name: revenue ? "Revenue" : `Downtime · ${days}d`, rootKpi: project.graph.nodes[0]!.name });
    db.saveVdtRevision({ id: "base_" + vdtId, projectId, vdtId, revisionNo: 1, source: "user", project });
  });
  await change("attach", vdtId);
  const response = await discover(new Request(origin + "/api/data/discovery/runs", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      projectId, vdtId, datasetId: source.datasetId, project,
      entryContext: { source: "node_file_action", targetNodeId: project.rootNodeId, purpose: "incoming_kpis" },
      incomingKpiOptions: revenue ? {
        tableId: "sheet_1", categoryColumns: ["Сегмент"], rowFilter: { column: "Статья", value: "Выручка" },
        duration: { mode: "column", column: "Сумма", unit: "target" }, normalization: { mode: "period_total" }, confirmed: true
      } : {
        tableId: source.file.fileName.endsWith(".xlsx") ? "sheet_1" : "table_1", categoryColumns: ["Тип", "Причина"], dateColumn: "Дата",
        duration: { mode: "column", column: "Минуты", unit: "minutes" },
        normalization: { mode: "per_day", basis: "calendar_days", denominator: days },
        period: { start: "2026-12-01", end: days === 1 ? "2026-12-01" : "2026-12-02" }, confirmed: true
      }
    })
  }));
  const result = await response.json() as { snapshot: DataDiscoveryRunSnapshot };
  expect(response.status, JSON.stringify(result).slice(0, 500)).toBe(200);
  const edits = result.snapshot.changeSetPreview;
  if (!edits) throw new Error(JSON.stringify(result.snapshot.warnings));
  const ids = new Set([
    ...edits.additions, ...edits.updates, ...edits.deletions, ...edits.edgeChanges,
    ...(edits.dataSourceChanges ?? []), ...(edits.dataMappingChanges ?? []), ...(edits.taxonomyChanges ?? [])
  ].map(item => item.id));
  const applied = applyChangeSet(project, edits, ids);
  expect(applied.success).toBe(true);
  const saved = applied.project;
  storage(db => db.saveVdtRevision({
    id: "rev_" + vdtId, projectId, vdtId, revisionNo: 2, parentRevisionId: "base_" + vdtId, source: "user", project: saved
  }));
  return saved;
}

async function previewExistingBranch() {
  const project = draft(first);
  const root = project.graph.nodes[0]!;
  root.formula = "hydraulic + electric";
  root.unit = "h";
  for (const [id, name] of [["hydraulic", "Гидравлика"], ["electric", "Электрика"]] as const) {
    project.graph.nodes.push({ id, type: "input", name, unit: "h", baselineValue: 5, status: "accepted",
      aiGenerated: false, createdAt: root.createdAt, updatedAt: root.updatedAt });
    project.graph.edges.push({ id: "edge_" + id, sourceNodeId: root.id, targetNodeId: id, relation: "formula_dependency", aiGenerated: false });
  }
  storage(db => {
    db.createVdt({ id: first, projectId, name: "Equipment", rootKpi: root.name });
    db.saveVdtRevision({ id: "initial", projectId, vdtId: first, revisionNo: 1, source: "user", project });
  });
  await change("attach", first);
  const post = (body: object) => new Request(origin + "/api/data/discovery/runs", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId, vdtId: first, project, ...body })
  });
  const preview = await discover(post({
    datasetId: source.datasetId, entryContext: { targetNodeId: root.id, purpose: "incoming_kpis" },
    incomingKpiOptions: { tableId: "table_1", categoryColumns: ["Причина"], eventIdColumn: "event_id",
      duration: { mode: "column", column: "Минуты", unit: "minutes" }, normalization: { mode: "period_total" },
      rowFilter: { column: "Тип", value: "Внеплановые" }, confirmed: true }
  }));
  const { snapshot } = await preview.json() as { snapshot: BranchSnapshot };
  expect(snapshot.status).toBe("waiting_review");
  const review = snapshot.fileBranch!;
  const context = { params: Promise.resolve({ runId: snapshot.runId }) };
  return { project, post, context, review };
}

async function activity(revisionId: string) {
  globalThis.__vdtDataApiStore = undefined;
  const response = await history(request({ vdtId: first, revisionId }, "history"), params());
  const body = await response.json() as FileHistory;
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.actions;
}

describe("retained file inspection and recorded activity", { timeout: 30_000 }, () => {
  beforeEach(async () => {
    dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "source-inspection-")));
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", dataDir);
    storage(db => {
      db.createProject({ id: projectId, name: "Operations" });
      db.createProject({ id: "other_project", name: "Different project" });
    });
    source = await uploaded(csv);
  });
  afterEach(async () => {
    globalThis.__vdtDataApiStore = undefined;
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("opens original rows before any tree exists, downloads identical bytes and pages without exposing more rows", async () => {
    globalThis.__vdtDataApiStore = undefined;
    const raw = await read();
    expect(raw.trees).toEqual([]);
    expect(raw.tree).toBeUndefined();
    expect(raw.page.total).toBe(6);
    expect(raw.page.rows[0]).toEqual({ number: 2, cells: ["E1", "2026-12-01", "Плановые", "ППР", "90"] });
    const original = await download(new Request(origin + raw.file.download), params());
    expect(await original.text()).toBe(csv);
    source = await uploaded("id,value\n" + Array.from({ length: 29 }, (_, i) => "row" + i + "," + i).join("\n"));
    expect((await read()).page.rows).toHaveLength(25);
    const next = await read({ offset: 25 });
    expect(next.page.rows.map(row => row.number)).toEqual([27, 28, 29, 30]);
    expect((await inspect(request({ offset: -1 }), params())).status).toBe(400);
    expect((await inspect(request({ hash: "other" }), params())).status).toBe(409);
    expect((await inspect(request({ projectId: "other_project" }), params())).status).toBe(404);
    expect((await inspect(request({ scope: "included" }), params())).status).toBe(400);
    const remote = request();
    remote.headers.set("origin", "https://outside.invalid");
    expect((await inspect(remote, params())).status).toBe(403);
  });

  it("reopens the same bytes in two saved trees without mixing periods and follows ППР to E1 and E4", async () => {
    const two = await mapAndSave(first, 2);
    const one = await mapAndSave(second, 1);
    globalThis.__vdtDataApiStore = undefined;
    expect(calculateGraph(two).rootValue).toBe(2.5);
    expect(calculateGraph(one).rootValue).toBe(3.25);
    const a = await read({ vdtId: first });
    expect(a.tree).toMatchObject({ revisionId: "rev_two_days", revisionNo: 2 });
    expect(a.trees.map(item => item.vdtId).sort()).toEqual([second, first]);
    expect(a.kpis.find(kpi => kpi.name === "Простои")).toMatchObject({ calculatedValue: 2.5, savedValue: 2.5, difference: 0, included: 6 });
    const ppr = a.kpis.find(kpi => kpi.name === "ППР")!;
    expect(ppr).toMatchObject({ savedValue: 1, calculatedValue: 1, included: 2, total: 6 });
    expect(ppr.steps.join(" ")).toContain("2026-12-02");
    expect(JSON.stringify(ppr)).not.toMatch(/rowIndexes|recipe|excludedRows/);
    for (const id of [two.rootNodeId, ppr.nodeId]) {
      expect(fileSourcesForNode(two, id)).toEqual([{ datasetId: source.datasetId, name: source.file.fileName, hash: source.file.contentHash }]);
    }
    const rows = await read({ vdtId: first, nodeId: ppr.nodeId, revisionId: a.tree!.revisionId });
    expect(rows.page.rows.map(row => [row.number, row.cells[0], row.status])).toEqual([[2, "E1", "included"], [5, "E4", "included"]]);
    const b = await read({ vdtId: second });
    expect(b.kpis.find(kpi => kpi.name === "Простои")).toMatchObject({ calculatedValue: 3.25, savedValue: 3.25, included: 3 });
    const day = await read({ vdtId: second, nodeId: b.kpis.find(kpi => kpi.name === "ППР")!.nodeId, scope: "excluded" });
    expect(day.page.rows.map(row => row.status)).toEqual(["category", "category", "period", "period", "period"]);
    expect((await inspect(request({ vdtId: first, revisionId: b.tree!.revisionId }), params())).status).toBe(409);
    expect((await inspect(request({ vdtId: first, nodeId: "absent" }), params())).status).toBe(409);
    await change("detach", second);
    await change("archive");
    expect((await read({ vdtId: second })).trees).toContainEqual(expect.objectContaining({ vdtId: second, attached: false }));
    storage(db => db.saveVdtRevision({ id: "changed", projectId, vdtId: first, revisionNo: 3, parentRevisionId: "rev_two_days", source: "user", project: two }));
    expect((await inspect(request({ vdtId: first, revisionId: a.tree!.revisionId }), params())).status).toBe(409);
    expect((await history(request({ vdtId: first, revisionId: a.tree!.revisionId }, "history"), params())).status).toBe(409);
  });

  it("opens both Excel sheets, traces sales and returns, excludes rent and other income and downloads a separate verification copy", async () => {
    const xlsx = createRequire(createRequire(import.meta.url).resolve("@vdt-studio/data-harness"))("xlsx") as {
      utils: { book_new(): unknown; aoa_to_sheet(rows: unknown[][]): unknown; book_append_sheet(book: unknown, sheet: unknown, name: string): void };
      write(book: unknown, options: object): ArrayBuffer;
    };
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([
      ["ID", "Статья", "Операция", "Сегмент", "Сумма"],
      ["L01", "Выручка", "Продажа", "A", 120], ["L02", "Расход", "Аренда", "Офис", -70],
      ["L03", "Выручка", "Продажа", "B", 80], ["L04", "Выручка", "Возврат", "A", -20],
      ["L05", "Прочий доход", "Продажа актива", "Офис", 40], ["L06", "Выручка", "Продажа", "A", 50]
    ]), "Проводки");
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([["Code", "Name"], ["a", "Separate sheet"]]), "Справочник");
    const bytes = xlsx.write(wb, { type: "array", bookType: "xlsx" });
    source = await uploaded(bytes, "Проводки.xlsx");
    const vdtId = "revenue";
    const project = await mapAndSave(vdtId, "ledger");
    globalThis.__vdtDataApiStore = undefined;
    const data = await read({ vdtId, nodeId: project.rootNodeId });
    expect(data.tables.map(item => item.name)).toEqual(["Проводки", "Справочник"]);
    expect((await read({ tableId: "sheet_2" })).page.rows[0]?.cells[1]).toBe("Separate sheet");
    expect(data.kpis.find(kpi => kpi.name === "Выручка")).toMatchObject({ savedValue: 230, calculatedValue: 230, difference: 0, included: 4, total: 6 });
    expect(data.page.rows.map(item => item.cells[0])).toEqual(["L01", "L03", "L04", "L06"]);
    const removed = await read({ vdtId, nodeId: project.rootNodeId, scope: "excluded" });
    expect(removed.page.rows.map(row => [row.cells[0], row.status])).toEqual([["L02", "filter"], ["L05", "filter"]]);
    const path = sourceEndpoint(source.datasetId, "verification", {
      projectId, vdtId, revisionId: data.tree!.revisionId, hash: data.file.hash
    });
    const copy = await verify(new Request(origin + path), params());
    expect(copy.status).toBe(200);
    expect(copy.headers.get("content-type")).toBe(EXCEL_MIME_TYPE);
    expect((await copy.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const original = await download(new Request(origin + data.file.download), params());
    expect(new Uint8Array(await original.arrayBuffer())).toEqual(new Uint8Array(bytes));
  });

  it.each([
    ["replace", "Replaced existing branches"],
    ["zero", "Kept existing branches at zero"],
    ["fill", "Updated matched KPI values"]
  ])("records the %s decision at its own revision even after another save", async (action, title) => {
    const { post, review, context } = await previewExistingBranch();
    expect(await activity("initial")).toEqual([expect.objectContaining({ title: expect.stringContaining("Awaiting your decision") })]);
    const accepted = await reconcile(post({ base: review.base, decision: {
      reviewId: review.id, action, ...(action === "fill" ? { matches: suggestedFillMatches(review) } : {})
    } }), context);
    const result = await accepted.json();
    expect(accepted.status, JSON.stringify(result.error)).toBe(201);
    const { revision } = result;
    expect(revision.calculation).toMatchObject({ schemaVersion: "file_branch_result.v1", action, reviewId: review.id,
      contentHash: source.file.contentHash, datasetId: source.datasetId, targetNodeId: review.targetNodeId });
    const expected = { actor: "User", title: expect.stringContaining(title), detail: "Applied in saved version 2",
      at: revision.createdAt, steps: [], decision: { action, revisionId: revision.id, revisionNo: 2 } };
    const saved = await activity(revision.id);
    expect(saved).toContainEqual(expected);
    expect(JSON.stringify(saved)).not.toMatch(/waiting review|Awaiting your decision/i);
    storage(db => {
      const key = "file-branch:" + review.id;
      expect(db.getCommittedRevisionByKey("other_project", first, key)).toBeNull();
      expect(db.getCommittedRevisionByKey(projectId, second, key)).toBeNull();
      expect(db.getCommittedRevisionByKey(projectId, first, key + "-other")).toBeNull();
      db.saveVdtRevision({ projectId, vdtId: first, revisionNo: 3, id: "later", source: "user",
        parentRevisionId: revision.id, project: { ...result.project, versions: [] } });
    });
    expect(await activity("later")).toContainEqual(expected);
  });

  it("reports cancellation independently of a pending question and does not infer acceptance from the revision summary", async () => {
    const { post, review, context, project } = await previewExistingBranch();
    expect((await cancel(post({ reviewId: review.id }), context)).status).toBe(200);
    storage(db => db.saveVdtRevision({ projectId, vdtId: first, revisionNo: 2, id: "unrelated", source: "user", project,
      parentRevisionId: "initial", summary: "File import · replace · " + review.targetName }));
    const actions = await activity("unrelated");
    expect(actions).toEqual([expect.objectContaining({ title: expect.stringContaining("Review cancelled") })]);
    expect(actions[0]?.decision).toBeUndefined();
  });

  it.each(["legacy", "mismatch"])("checks the original saved checkpoint for %s decision evidence", async mode => {
    const { post, review, context } = await previewExistingBranch();
    const commit = SqliteVdtDatabase.prototype.commitVdtRevision;
    // Simulate the exact earlier command without a result object, or an
    // inconsistent result. The normal disk and SQLite publication still run.
    const spy = vi.spyOn(SqliteVdtDatabase.prototype, "commitVdtRevision").mockImplementationOnce(function (
      this: SqliteVdtDatabase, input: Parameters<typeof commit>[0]
    ) {
      const calculation = mode === "legacy" ? null : {
        schemaVersion: "file_branch_result.v1", reviewId: review.id, action: "replace",
        datasetId: source.datasetId, targetNodeId: review.targetNodeId, contentHash: "different"
      };
      return commit.call(this, { ...input, command: {
        ...input.command, intent: { ...input.command.intent, calculation }
      } });
    });
    const accepted = await reconcile(post({ base: review.base, decision: { reviewId: review.id, action: "replace" } }), context)
      .finally(() => spy.mockRestore());
    const { revision, project } = await accepted.json();
    expect(accepted.status).toBe(201);
    storage(db => db.saveVdtRevision({ projectId, vdtId: first, revisionNo: 3, id: "after", source: "user",
      parentRevisionId: revision.id, project: { ...project, versions: [] } }));
    const actions = await activity("after");
    const evidence = actions.flatMap(item => item.decision ? [item.decision] : []);
    expect(evidence).toEqual(mode === "legacy" ? [{ action: "replace", revisionId: revision.id, revisionNo: 2 }] : []);
  });

  it("projects only import reviews and successful agent operations for this project, tree and source digest", async () => {
    await mapAndSave(first, 2);
    storage(db => {
      db.createVdt({ id: second, projectId, name: "Separate tree", rootKpi: "Простои" });
      for (const vdtId of [first, second]) {
        const runId = "run_" + vdtId;
        db.createAgentRun({ id: runId, projectId, vdtId, status: "completed", phase: "completed", request: {} });
        for (const seq of [1, 2, 3]) {
          const contentHash = seq === 1 ? "other" : source.file.contentHash;
          db.appendAgentEvent({ runId, seq, type: seq === 2 ? "tool_call_failed" : "tool_call_completed", phase: "reporting",
            title: "PRIVATE", message: "PRIVATE", metadata: { toolName: "data.aggregate", fileOperation: {
              datasetId: source.datasetId, contentHash, steps: [vdtId === first ? "Grouped by Тип" : "OTHER TREE"]
            } }
          });
        }
      }
    });
    globalThis.__vdtDataApiStore = undefined;
    const response = await history(request({ vdtId: first, revisionId: "rev_two_days" }, "history"), params());
    const body = await response.json() as FileHistory;
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.actions).toHaveLength(2);
    expect(body.actions).toContainEqual(expect.objectContaining({ actor: "Agent", steps: ["Grouped by Тип"] }));
    expect(body.actions).toContainEqual(expect.objectContaining({ actor: "Import", detail: "6 of 6 rows included", steps: expect.arrayContaining(["Тип → Причина"]) }));
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE|OTHER TREE|E1/);
    expect((await inspect(request({ vdtId: second }), params())).status).toBe(404);
  });
});
