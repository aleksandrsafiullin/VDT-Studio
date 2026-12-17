import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { calculateGraph, inspectDecompositionHierarchy, productionVolumeProject, type VdtNode, type VdtProject } from "@vdt-studio/vdt-core";
import { openVdtDatabase, projectDir } from "@vdt-studio/storage";
import { buildStoredProjectSummary } from "@/app/api/vdt/storage-response";
import { POST as commitRevision } from "@/app/api/vdt/vdts/[vdtId]/revisions/route";
import { GET as reopen } from "@/app/api/vdt/vdts/[vdtId]/route";
import { captureFileImportTarget, fileImportContextError } from "@/components/data-import/import-context";
import { readBranchAnswer, suggestedFillMatches, type BranchSnapshot } from "@/lib/file-branch-review";
import { EditorHandoffController, editorHandoffView } from "@/lib/editor-handoff-controller";
import { POST as upload } from "../../files/route";
import * as dataStore from "../../store";
import { GET as getDiscovery } from "./[runId]/route";
import { POST as analyze } from "./route";
import { POST as stage } from "./[runId]/apply/route";
import { POST as edit } from "./[runId]/user-input/route";
import { POST as reconcile } from "./[runId]/reconcile/route";
import { POST as cancel } from "./[runId]/cancel/route";

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const { useVdtStudioStore: editor, canUndoAgentCommand } = await import("@/components/vdt/vdt-store");
const { askFileBranch, cancelFileBranch, clearBranchQuestion, useBranchQuestion, submitFileBranchReply } = await import("@/components/data-import/file-branch-store");
const { watchChatComparisons } = await import("@/components/data-import/chat-file-review");
const { FileBranchQuestion } = await import("@/components/data-import/file-branch-panel");

const scope = { projectId: "project_reconcile", vdtId: "vdt_reconcile" };
const target = "unplanned_downtime";
const date = "2026-12-17T01:00:00.000Z";
const incomingKpiOptions = { tableId: "table_1", categoryColumns: ["Причина"], eventIdColumn: "event_id",
  duration: { mode: "column", column: "Минуты", unit: "minutes" }, normalization: { mode: "period_total" },
  rowFilter: { column: "Тип", value: "Внеплановые" }, confirmed: true };
const log = "event_id,Тип,Причина,Минуты\nE1,Плановые,ППР,180\nE2,Внеплановые,Гидравлика,90\nE3,Внеплановые,Электрика,30";
const request = (extra: object = {}) => new Request("http://localhost:3000/api/data/discovery/runs", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...scope, ...extra })
});
const params = (runId: string) => ({ params: Promise.resolve({ runId }) });
const vdtParams = { params: Promise.resolve({ vdtId: scope.vdtId }) };
let dataDir: string;
let project: VdtProject;
let datasetId: string;

function tree() {
  const base = structuredClone(productionVolumeProject);
  for (const node of base.graph.nodes) node.unit = node.unit?.replace(/\/month$/, "");
  const parent = base.graph.nodes.find(node => node.id === target)!;
  Object.assign(parent, { name: "Внеплановые простои", type: "calculated", formula: "hydraulic + other" });
  delete parent.baselineValue;
  function child(id: string, name: string, parentId: string, amount: number | string) {
    const node: VdtNode = { id, name, unit: "hours", aiGenerated: false, status: "accepted", createdAt: date, updatedAt: date,
      ...(typeof amount === "number" ? { type: "input", baselineValue: amount } : { type: "calculated", formula: amount }) };
    base.graph.nodes.push(node);
    base.graph.edges.push({ id: `edge_${id}`, sourceNodeId: parentId, targetNodeId: id, relation: "formula_dependency", aiGenerated: false });
  }
  child("hydraulic", "Гидравлика", target, 15);
  child("other", "Прочее", target, "faults + failures");
  child("faults", "Электрика", "other", 20);
  child("failures", "Сбои", "other", 45);
  base.graph.nodes[0]!.decompositionPlan = { version: 1, goal: "Excavation", nodes: base.graph.edges.map(edge => ({
    nodeId: edge.targetNodeId, parentNodeId: edge.sourceNodeId,
    kind: base.graph.nodes.find(node => node.id === edge.targetNodeId)?.formula ? "calculated" : "input"
  })) };
  base.scenarios = [{ id: "month", name: "Scenario", overrides: [{ nodeId: "hydraulic", value: 17 }, { nodeId: "planned_downtime", value: 20 }],
    comments: [{ nodeId: "faults", text: "Check" }], createdAt: date, updatedAt: date }];
  return base;
}

async function run(options: typeof incomingKpiOptions | undefined = incomingKpiOptions) {
  const response = await analyze(request({ datasetId, project, entryContext: { targetNodeId: target, purpose: "incoming_kpis" }, incomingKpiOptions: options }));
  const body = await response.json();
  expect(response.status, JSON.stringify(body.error)).toBe(200);
  return body.snapshot as BranchSnapshot;
}

function apply(snapshot: BranchSnapshot, action: string, matches?: Record<string, string>, draft = project) {
  return reconcile(request({ project: draft, base: snapshot.fileBranch!.base, decision: { reviewId: snapshot.fileBranch!.id, action, matches } }), params(snapshot.runId));
}

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}

function remap(snapshot: BranchSnapshot) {
  return edit(request({ project, edits: { incomingKpiOptions: { ...incomingKpiOptions, categoryColumns: ["Тип", "Причина"] } } }),
    params(snapshot.runId));
}

function routeCancellation(snapshot: BranchSnapshot) {
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/cancel")) throw new Error("Unexpected API call " + url);
    return cancel(new Request(new URL(url, "http://localhost:3000"), init), params(snapshot.runId));
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

async function savedTree() {
  const response = await reopen(new Request("http://localhost:3000/api/vdt"), vdtParams);
  return (await response.json()).activeProject as VdtProject;
}

beforeEach(async () => {
  dataDir = await realpath(await mkdtemp(path.join(os.tmpdir(), "vdt-file-branch-")));
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  project = tree();
  const db = openVdtDatabase(dataDir, { dataDir });
  db.createProject({ id: scope.projectId, name: "Branch test" });
  db.createVdt({ id: scope.vdtId, projectId: scope.projectId, name: "Excavation", rootKpi: "Output" });
  db.saveVdtRevision({ ...scope, id: "initial_branch", revisionNo: 1, source: "user", project });
  db.close();
  const body = new FormData();
  body.set("file", new File([log], "downtime.csv"));
  body.set("projectId", scope.projectId);
  body.set("vdtId", scope.vdtId);
  const file = await upload(new Request("http://localhost:3000/api/data/files", { method: "POST", body }));
  datasetId = (await file.json()).datasetId;
});

afterEach(async () => {
  clearBranchQuestion();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  globalThis.__vdtDataApiStore = undefined;
  await rm(dataDir, { recursive: true, force: true });
});

describe("existing file branch", () => {
  it.each(["replace", "zero"])("applies %s once to the approved subtree, preserves the other branches and reopens", async action => {
    const snapshot = await run();
    expect(snapshot.fileBranch).toMatchObject({ targetNodeId: target, issues: [], currentValue: 80, proposedValue: 2 });
    expect(snapshot.changeSetPreview).toBeUndefined();
    expect((await stage(request({ project }), params(snapshot.runId))).status).toBe(422);
    expect((await apply(snapshot, "maybe")).status).toBe(422);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
    const response = await apply(snapshot, action);
    const result = await response.json();
    expect(response.status, JSON.stringify(result.error)).toBe(201);
    expect(result.revision.calculation).toEqual({ schemaVersion: "file_branch_result.v1", reviewId: snapshot.fileBranch!.id,
      action, datasetId, contentHash: snapshot.file.contentHash, targetNodeId: target });
    expect((await cancel(request({ reviewId: snapshot.fileBranch!.id }), params(snapshot.runId))).status).toBe(409);
    expect((await apply(snapshot, action)).status).toBe(409);
    expect((await apply(snapshot, action === "zero" ? "replace" : "zero")).status).toBe(409);
    const saved = await savedTree();
    const calc = calculateGraph(saved);
    expect(calc.errors).toEqual([]);
    expect(calc.values).toMatchObject({ [target]: 2, planned_downtime: 40, effective_working_time: 678,
      average_productivity: calculateGraph(project).values.average_productivity });
    expect(saved.versions.at(-1)?.projectSnapshot.graph).toEqual(project.graph);
    expect(saved.scenarios[0]!.overrides).toEqual([{ nodeId: "planned_downtime", value: 20 }]);
    expect(inspectDecompositionHierarchy(saved, "incremental_user_apply").errors).toEqual([]);
    expect(saved.graph.nodes.filter(node => node.dataMapping).map(node => node.baselineValue)).toEqual([1.5, 0.5]);
    for (const id of ["hydraulic", "other", "faults", "failures"]) {
      const old = saved.graph.nodes.find(node => node.id === id);
      if (action === "replace") expect(old).toBeUndefined();
      else {
        expect(old?.tags).toContain("file_inactive");
        expect(old?.name).toBe(project.graph.nodes.find(node => node.id === id)?.name);
        expect(calc.values[id]).toBe(0);
        expect(calculateGraph(saved, { overrides: saved.scenarios[0]?.overrides ?? [] }).values[id]).toBe(0);
      }
    }
    if (action === "zero") expect(saved.graph.nodes.find(node => node.id === "other")?.formula).toBe("faults + failures");
  });

  it("updates only the confirmed inputs, keeps all formulas and topology and rejects ambiguous matches", async () => {
    const snapshot = await run();
    const review = snapshot.fileBranch!;
    const matches = suggestedFillMatches(review);
    const first = review.proposed[0]!.id;
    const other = review.proposed[1]!.id;
    expect(matches).toEqual({ [first]: "hydraulic" });
    expect((await apply(snapshot, "fill", { [first]: "planned_downtime" })).status).toBe(422);
    expect((await apply(snapshot, "fill", { [first]: "hydraulic", [other]: "hydraulic" })).status).toBe(422);
    expect((await apply(snapshot, "fill", { ...matches, [other]: "faults" })).status).toBe(201);
    const saved = await savedTree();
    expect(saved.graph.edges).toEqual(project.graph.edges);
    expect(saved.graph.nodes.map(node => [node.id, node.formula])).toEqual(project.graph.nodes.map(node => [node.id, node.formula]));
    expect(calculateGraph(saved).values).toMatchObject({ [target]: 47, hydraulic: 1.5, faults: 0.5, failures: 45 });
    project = saved;
    const repeated = await run();
    const rowId = repeated.fileBranch!.proposed[0]!.id;
    const conflict = await apply(repeated, "fill", { [rowId]: "failures" });
    expect(conflict.status).toBe(422);
    expect((await conflict.json()).error.message).toContain("counting them twice");
    expect((await apply(repeated, "fill", { [rowId]: "hydraulic" })).status).toBe(201);
    expect(calculateGraph(await savedTree()).values[target]).toBe(47);
  });

  it("isolates an old zero divisor and does not count a reimported file twice", async () => {
    project.graph.nodes.find(node => node.id === "other")!.formula = "faults / failures";
    const first = await run();
    const response = await apply(first, "zero");
    expect(response.status, JSON.stringify((await response.json()).error)).toBe(201);
    project = await savedTree();
    const prior = project.graph.nodes.find(node => node.id === "other")!;
    expect(prior.description).toContain("faults / failures");
    expect(prior.formula).toBeUndefined();
    expect(calculateGraph(project).values).toMatchObject({ other: 0, [target]: 2 });
    const next = await run();
    const repeated = await apply(next, "zero");
    expect(repeated.status, JSON.stringify((await repeated.json()).error)).toBe(201);
    const saved = await savedTree();
    expect(calculateGraph(saved).values[target]).toBe(2);
    expect(saved.graph.nodes.filter(node => node.dataMapping)).toHaveLength(2);
    expect(saved.graph.nodes.filter(node => node.tags?.includes("file_inactive"))).toHaveLength(6);
  });

  it("freezes both nested complements at zero when an intermediate calculation would otherwise be nonzero", async () => {
    const other = project.graph.nodes.find(node => node.id === "other")!;
    const faults = project.graph.nodes.find(node => node.id === "faults")!;
    other.formula = "24 - faults";
    faults.type = "calculated";
    faults.formula = "24 - failures";
    delete faults.baselineValue;
    project.graph.edges.find(edge => edge.id === "edge_failures")!.sourceNodeId = "faults";
    const plan = project.graph.nodes.find(node => node.id === project.rootNodeId)!.decompositionPlan!;
    plan.nodes.find(entry => entry.nodeId === "faults")!.kind = "calculated";
    plan.nodes.find(entry => entry.nodeId === "failures")!.parentNodeId = "faults";
    const snapshot = await run();
    const response = await apply(snapshot, "zero");
    expect(response.status, JSON.stringify((await response.json()).error)).toBe(201);
    const saved = await savedTree();
    expect(calculateGraph(saved).values).toMatchObject({ other: 0, faults: 0, failures: 0, [target]: 2 });
    for (const prior of [other, faults]) {
      const retained = saved.graph.nodes.find(node => node.id === prior.id)!;
      expect(retained.formula).toBeUndefined();
      expect(retained.description).toContain(prior.formula);
      expect(retained.baselineValue).toBe(0);
    }
  });

  it("rejects a second concurrent decision at the revision boundary", async () => {
    const snapshot = await run();
    const responses = await Promise.all([apply(snapshot, "replace"), apply(snapshot, "zero")]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    const saved = await savedTree();
    expect(saved.versions).toHaveLength(project.versions.length + 1);
    expect(calculateGraph(saved).values).toMatchObject({ [target]: 2, planned_downtime: 40 });
  });

  it("rejects an old replacement when a remap is published during the final file read", async () => {
    const snapshot = await run();
    const reading = barrier(), resume = barrier();
    const readOriginal = dataStore.readDatasetFile;
    const delayed = vi.spyOn(dataStore, "readDatasetFile").mockImplementationOnce(async (...args) => {
      const result = await readOriginal(...args);
      reading.release();
      await resume.reached;
      return result;
    });
    const replace = apply(snapshot, "replace");
    try {
      await Promise.race([reading.reached, replace.then(() => { throw new Error("Expected a retained source check"); })]);
      const updated = await remap(snapshot);
      expect(updated.status).toBe(200);
      const next = (await updated.json()).snapshot as BranchSnapshot;
      expect(next.fileBranch!.id).not.toBe(snapshot.fileBranch!.id);
      resume.release();
      expect((await replace).status).toBe(409);
      expect(calculateGraph(await savedTree()).values[target]).toBe(80);
      expect((await apply(next, "zero")).status).toBe(201);
    } finally {
      resume.release();
      delayed.mockRestore();
      await replace;
    }
  });

  it("does not commit a stale answer while the new mapping is being published", async () => {
    const snapshot = await run();
    const writing = barrier(), resume = barrier();
    const saveOriginal = dataStore.saveDiscoveryRun;
    const delayed = vi.spyOn(dataStore, "saveDiscoveryRun").mockImplementationOnce(async (...args) => {
      writing.release();
      await resume.reached;
      return saveOriginal(...args);
    });
    const update = remap(snapshot);
    try {
      await Promise.race([writing.reached, update.then(() => { throw new Error("Expected a mapping write"); })]);
      expect((await apply(snapshot, "replace")).status).toBe(409);
      resume.release();
      expect((await update).status).toBe(200);
      expect(calculateGraph(await savedTree()).values[target]).toBe(80);
    } finally {
      resume.release();
      delayed.mockRestore();
      await update;
    }
  });

  it("revokes an in-flight answer even when cancellation keeps the same review ID for history", async () => {
    const snapshot = await run();
    const reading = barrier(), resume = barrier();
    const readOriginal = dataStore.readDatasetFile;
    const delayed = vi.spyOn(dataStore, "readDatasetFile").mockImplementationOnce(async (...args) => {
      const result = await readOriginal(...args);
      reading.release();
      await resume.reached;
      return result;
    });
    const replace = apply(snapshot, "replace");
    try {
      await Promise.race([reading.reached, replace.then(() => { throw new Error("Expected a retained source check"); })]);
      expect((await cancel(request({ reviewId: snapshot.fileBranch!.id }), params(snapshot.runId))).status).toBe(200);
      resume.release();
      expect((await replace).status).toBe(409);
      expect(calculateGraph(await savedTree()).values[target]).toBe(80);
    } finally {
      resume.release();
      delayed.mockRestore();
      await replace;
    }
  });

  it("does not overwrite the original comparison on an analysis ID collision or leave it locked on failure", async () => {
    const snapshot = await run();
    const owner = { ...scope, dataDir };
    await expect(dataStore.saveDiscoveryRun({ ...snapshot, status: "failed" }, owner, project))
      .rejects.toMatchObject({ status: 409, code: "DATA_RUN_ALREADY_EXISTS" });
    await expect(dataStore.withDiscoveryPublication(snapshot.runId, owner, async () => { throw new Error("Interrupted write"); }))
      .rejects.toThrow("Interrupted write");
    expect((await apply(snapshot, "replace")).status).toBe(201);
  });

  it("invalidates an older question after changing the mapping, a descendant or the original bytes", async () => {
    const snapshot = await run({ ...incomingKpiOptions, confirmed: false });
    expect((await apply(snapshot, "zero")).status).toBe(422);
    const updated = await edit(request({ project, edits: { incomingKpiOptions } }), params(snapshot.runId));
    const next = (await updated.json()).snapshot as BranchSnapshot;
    expect(next.fileBranch!.id).not.toBe(snapshot.fileBranch!.id);
    expect((await apply(snapshot, "replace")).status).toBe(409);
    const changed = structuredClone(project);
    changed.graph.nodes.find(n => n.id === "failures")!.baselineValue = 12;
    expect((await apply(next, "zero", undefined, changed)).status).toBe(409);
    await writeFile(path.join(projectDir(dataDir, scope.projectId), "files", datasetId, "payload.bin"), "changed file");
    expect((await apply(next, "replace")).status).toBe(409);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });

  it("blocks an external formula reference to an old descendant", async () => {
    const other = project.graph.nodes.find(node => node.id === "planned_downtime")!;
    Object.assign(other, { formula: "failures", type: "calculated" });
    const snapshot = await run();
    expect(snapshot.fileBranch!.issues.join(" ")).toContain("shared KPI");
    expect((await apply(snapshot, "replace")).status).toBe(422);
    expect((await apply(snapshot, "zero")).status).toBe(422);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });
});

describe("reviewed chat decision", () => {
  it.each([["Да, правильно", "replace"], ["Оставь с нулями", "zero"]])("opens only a new completed comparison and accepts %s from chat", async (reply, action) => {
    const snapshot = await run();
    const before = editor.getState();
    ask(snapshot);
    clearBranchQuestion();
    const review = snapshot.fileBranch!;
    const runId = "live_" + action;
    const result = {
      runId, status: "succeeded",
      request: { workspace: scope, input: { fileRequest: { datasetId, targetNodeId: target, intent: "build" } } },
      chatMessages: [{ runId, role: "user", kind: "instruction", text: "Разбей простои", createdAt: date }],
      artifacts: [{ id: "offer", type: "editor_handoff", runId, createdAt: date, payload: {
        action: "file_import", nodeId: target, revisionId: "initial_branch", ...scope,
        suggestion: { existing: true, contentHash: snapshot.file.contentHash, mapping: { nodeId: target, datasetId },
          comparison: { runId: snapshot.runId, reviewId: review.id, targetName: review.targetName } }
      } }]
    } as unknown as NonNullable<typeof before.agentRun>;
    const activity = { runId, runtimeAgentRun: result } as NonNullable<typeof before.generateActivity>;
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      const req = new Request(new URL(url, "http://localhost:3000"), init);
      return url.endsWith("/reconcile") ? reconcile(req, params(snapshot.runId)) : getDiscovery(req, params(snapshot.runId));
    });
    vi.stubGlobal("fetch", fetcher);
    const stop = watchChatComparisons();
    try {
      editor.setState({ agentRun: result, generateActivity: activity });
      expect(fetcher).not.toHaveBeenCalled();
      editor.setState({ activeAgentRunId: runId, agentRun: { ...result, status: "running" } });
      expect(fetcher).not.toHaveBeenCalled();
      editor.setState({ agentRun: result, activeAgentRunId: undefined, generateActivity: activity });
      await vi.waitFor(() => expect(useBranchQuestion.getState().question?.phase).toBe("asking"));
      const html = renderToStaticMarkup(<FileBranchQuestion question={useBranchQuestion.getState().question!} />);
      expect(html).toContain("Ответьте в чате «да» для замены или «оставь с нулями»");
      expect(html).not.toContain("file-branch-reply");
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect((await savedTree()).graph).toEqual(project.graph);
      expect(submitFileBranchReply(reply)).toBe(true);
      await vi.waitFor(() => expect(useBranchQuestion.getState().question?.savedAction).toBe(action), { timeout: 8000 });
      expect(fetcher).toHaveBeenCalledTimes(2);
      const values = calculateGraph(await savedTree()).values;
      expect(values[target]).toBe(2);
      expect(values.hydraulic).toBe(action === "zero" ? 0 : undefined);
    } finally {
      stop();
      clearBranchQuestion();
      editor.setState(before);
    }
  });

  function ask(snapshot: BranchSnapshot) {
    const db = openVdtDatabase(dataDir, { dataDir });
    const summary = buildStoredProjectSummary(db, db.getProject(scope.projectId)!);
    db.close();
    editor.setState(state => ({ project, projectRevision: 1, selectedNodeId: target, agentCommandUndo: undefined,
      sendManualProjectChange: vi.fn(async () => {}), workspace: { ...state.workspace, activePanel: "vdt",
        activeProjectId: scope.projectId, activeVdtId: scope.vdtId, projectSummaries: [summary],
        draftRevisionBase: snapshot.fileBranch!.base, isMutating: false, isLoading: false } }));
    const context = captureFileImportTarget(project, editor.getState().workspace, target)!;
    expect(fileImportContextError(context, project, editor.getState().workspace)).toContain("already has");
    const controller = new EditorHandoffController();
    const attempt = controller.start({ runId: "chat", id: "compare",
      handoff: { action: "file_import", ...scope, nodeId: target, revisionId: snapshot.fileBranch!.base.expectedHead.activeRevisionId } },
      editorHandoffView(editor.getState()));
    expect(attempt).toBeDefined();
    askFileBranch(snapshot, context, attempt);
    return controller;
  }
  it.each(["Да, правильно.", "Нет, существующие оставь, просто поставь их ноль, а потом, если нужно, мы их удалим."])("shows the complete comparison and applies one user answer followed by a durable undo · %s", async reply => {
    const snapshot = await run();
    const controller = ask(snapshot);
    const html = renderToStaticMarkup(<FileBranchQuestion question={useBranchQuestion.getState().question!} />);
    expect(html).toContain("Удалить существующие ветки");
    expect(html).toContain("Гидравлика");
    expect(html).toContain("Прочее");
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      const req = new Request(new URL(url, "http://localhost:3000"), init);
      if (url.endsWith("/reconcile")) return reconcile(req, params(snapshot.runId));
      if (url.endsWith("/revisions")) return commitRevision(req, vdtParams);
      throw new Error("Unexpected route " + url);
    });
    vi.stubGlobal("fetch", fetcher);
    expect(submitFileBranchReply(reply)).toBe(true);
    submitFileBranchReply(reply);
    await vi.waitFor(() => expect(useBranchQuestion.getState().question?.phase,
      useBranchQuestion.getState().question?.message).toBe("saved"), { timeout: 8000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(controller.state("chat", "compare")).toMatchObject({ kind: "file", nodeId: target, durability: "stored" });
    expect(calculateGraph(await savedTree()).values[target]).toBe(2);
    if (reply.startsWith("Нет")) {
      const outcome = renderToStaticMarkup(<FileBranchQuestion question={useBranchQuestion.getState().question!} />);
      expect(outcome).toContain("Обнулено по вашему выбору");
      expect(outcome).toContain("Гидравлика");
    }
    expect(canUndoAgentCommand(editor.getState())).toBe(true);
    expect(await editor.getState().undoAgentCommand()).toBe(true);
    expect((await savedTree()).graph).toEqual(project.graph);
    expect((await apply(snapshot, "zero")).status).toBe(409);
  });
  it("requires visible matching before a fill and preserves the draft when the commit fails", async () => {
    const snapshot = await run();
    ask(snapshot);
    const fetcher = vi.fn(async () => Response.json({ ok: false, error: { message: "Conflict" } }, { status: 409 }));
    vi.stubGlobal("fetch", fetcher);
    expect(submitFileBranchReply("Заполни существующие")).toBe(true);
    expect(useBranchQuestion.getState().question?.filling).toBe(true);
    expect(submitFileBranchReply("да")).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(submitFileBranchReply("обнови только значения")).toBe(true);
    await vi.waitFor(() => expect(useBranchQuestion.getState().question?.phase).toBe("stale"));
    expect(editor.getState().workspace.isMutating).toBe(false);
    expect(editor.getState().project).toEqual(project);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });
  it("never infers replacement from a generic confirmation, negation or ambiguous reply after a fill request", async () => {
    const snapshot = await run();
    const fetcher = routeCancellation(snapshot);
    for (const reply of ["всё верно", "да-правильно", "Да — правильно", "да", "yes, correct", "не заменяй", "замени или оставь?"]) {
      ask(snapshot);
      expect(submitFileBranchReply("Заполни существующие")).toBe(true);
      expect(submitFileBranchReply(reply)).toBe(true);
      expect(useBranchQuestion.getState().question).toMatchObject({ phase: "asking", filling: true });
      expect(fetcher).not.toHaveBeenCalled();
    }
    ask(snapshot);
    submitFileBranchReply("замени или заполни?");
    submitFileBranchReply("всё верно");
    expect(useBranchQuestion.getState().question?.phase).toBe("asking");
    expect(fetcher).not.toHaveBeenCalled();
    expect(submitFileBranchReply("Заполни существующие")).toBe(true);
    expect(submitFileBranchReply("нет")).toBe(true);
    await vi.waitFor(() => expect(useBranchQuestion.getState().question?.phase).toBe("cancelled"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(submitFileBranchReply("да")).toBe(false);
    expect(editor.getState().project).toEqual(project);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });
  it.each([
    ["Нет, старые оставь, поставь ноль и добавь новые", "zero"],
    ["Замени старые ветки", "replace"]
  ])("accepts an explicit change of action after a fill request · %s", async (reply, action) => {
    const snapshot = await run();
    ask(snapshot);
    const fetcher = vi.fn((url: string, init?: RequestInit) => reconcile(
      new Request(new URL(url, "http://localhost:3000"), init), params(snapshot.runId)
    ));
    vi.stubGlobal("fetch", fetcher);
    expect(submitFileBranchReply("Заполни существующие")).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(submitFileBranchReply(reply)).toBe(true);
    await vi.waitFor(() => expect(useBranchQuestion.getState().question?.savedAction).toBe(action), { timeout: 8000 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const values = calculateGraph(await savedTree()).values;
    expect(values[target]).toBe(2);
    expect(values.hydraulic).toBe(action === "zero" ? 0 : undefined);
  });
  it("keeps the graph unchanged on an unclear answer, cancellation or a new draft", async () => {
    const snapshot = await run();
    const controller = ask(snapshot);
    const fetcher = routeCancellation(snapshot);
    expect(submitFileBranchReply("может быть, но надо подумать")).toBe(true);
    expect(useBranchQuestion.getState().question?.phase).toBe("asking");
    expect(submitFileBranchReply("Отмена")).toBe(true);
    await vi.waitFor(() => expect(useBranchQuestion.getState().question?.phase).toBe("cancelled"));
    expect(controller.state("chat", "compare")).toBe("cancelled");
    expect(submitFileBranchReply("да")).toBe(false);
    globalThis.__vdtDataApiStore = undefined;
    expect((await dataStore.readDiscoveryRun(snapshot.runId, { ...scope, dataDir }))?.status).toBe("cancelled");
    expect((await apply(snapshot, "replace")).status).toBe(409);
    expect((await remap(snapshot)).status).toBe(409);
    expect((await cancel(request({ reviewId: snapshot.fileBranch!.id }), params(snapshot.runId))).status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });
  it("distinguishes closing or navigating away from explicit cancellation", async () => {
    const snapshot = await run();
    const fetcher = routeCancellation(snapshot);
    ask(snapshot);
    clearBranchQuestion();
    expect((await dataStore.readDiscoveryRun(snapshot.runId, { ...scope, dataDir }))?.status).toBe("waiting_review");
    ask(snapshot);
    editor.setState(state => ({ projectRevision: state.projectRevision + 1 }));
    expect(useBranchQuestion.getState().question?.phase).toBe("stale");
    expect(submitFileBranchReply("yes")).toBe(false);
    ask(snapshot);
    editor.setState(state => ({ executionSettings: { ...state.executionSettings } }));
    expect(submitFileBranchReply("да")).toBe(false);
    ask(snapshot);
    editor.setState(state => ({ workspace: { ...state.workspace, activeVdtId: "other_vdt" } }));
    expect(useBranchQuestion.getState().question).toBeUndefined();
    expect(submitFileBranchReply("yes")).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(editor.getState().project).toEqual(project);
    expect(calculateGraph(await savedTree()).values[target]).toBe(80);
  });
  it("allows cancellation retry after a failed receipt and cannot cancel another review", async () => {
    const snapshot = await run();
    expect((await cancel(request({ reviewId: "wrong" }), params(snapshot.runId))).status).toBe(409);
    ask(snapshot);
    const fetcher = routeCancellation(snapshot);
    fetcher.mockRejectedValueOnce(new Error("No receipt"));
    await cancelFileBranch(useBranchQuestion.getState().question!);
    expect(useBranchQuestion.getState().question?.phase).toBe("cancel_failed");
    expect(submitFileBranchReply("да")).toBe(false);
    await cancelFileBranch(useBranchQuestion.getState().question!);
    expect(useBranchQuestion.getState().question?.phase).toBe("cancelled");
    expect((await apply(snapshot, "zero")).status).toBe(409);
  });
  it("interprets whole replies and leaves ambiguous or conditional wording unresolved", () => {
    expect(readBranchAnswer("Нет, существующие оставь, просто поставь их ноль, а потом, если нужно, мы их удалим.")).toBe("zero");
    expect(readBranchAnswer("Нет, старые оставь, поставь ноль и добавь новые")).toBe("zero");
    expect(readBranchAnswer("Заполни существующие без перестройки")).toBe("fill");
    expect(readBranchAnswer("Да, правильно")).toBe("replace");
    expect(readBranchAnswer("Замени их на новые")).toBe("replace");
    expect(readBranchAnswer("Оставить их с нулями")).toBe("zero");
    expect(readBranchAnswer("Оставь их с нулями, если суммы совпадают")).toBeUndefined();
    expect(readBranchAnswer("Не удаляй, давай пока подумаем")).toBeUndefined();
    expect(readBranchAnswer("Да, если итоги совпадают")).toBeUndefined();
    expect(readBranchAnswer("yes?")).toBeUndefined();
  });
});
