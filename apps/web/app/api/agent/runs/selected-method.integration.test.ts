import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSkillRepository, skillContentHash } from "@vdt-studio/storage";
import { resolveVdtSkill, UNIVERSAL_SKILL_ID } from "@vdt-studio/vdt-agent";
import { AgentRunStore, createDefaultToolRegistry, type AgentToolContext } from "@vdt-studio/vdt-agent-runtime";
import { VdtBuilderSession, calculateGraph, type VdtProject } from "@vdt-studio/vdt-core";
import { GET as getSelection, POST as select } from "../../skills/selection/route";
import { openVdtStorageDatabase } from "../../vdt/storage-database";
import { selectedMethodContext } from "./selected-method";

const workspace = { projectId: "p", vdtId: "tree" };
const url = "http://localhost:3000/api/skills/selection";
const excavation = "mining.excavation";
let dataDir: string;

function database<T>(work: (db: ReturnType<typeof openVdtStorageDatabase>) => T): T {
  const db = openVdtStorageDatabase(process.cwd());
  try { return work(db); } finally { db.close(); }
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "vdt-method-"));
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  vi.stubEnv("VDT_APP_MODE", "development_web");
  database(db => {
    db.createProject({ id: "p", name: "Local methods" });
    db.createVdt({ id: "tree", projectId: "p", name: "Tree", rootKpi: "Output" });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

async function contextSelection() {
  const response = await getSelection(new Request(url + "?" + new URLSearchParams(workspace)));
  expect(response.status).toBe(200);
  return response.json();
}

async function choose(skillId: string, expectedRevision: number) {
  const response = await select(new Request(url, { method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ ...workspace, skillId, expectedRevision }) }));
  expect(response.status).toBe(200);
  return response.json();
}

async function start(rootKpi: string, unit: string) {
  const { pin, selection } = await resolveVdtSkill({ ...workspace, rootKpi });
  const store = new AgentRunStore();
  const builder = new VdtBuilderSession();
  builder.createDraft({ rootKpi, unit, projectTitle: rootKpi });
  const state = store.createRun({ workspace, mode: "continue_project", providerId: "model_agent",
    input: { rootKpi, unit, prompt: rootKpi, project: builder.getProject(), ...(pin.source === "user" ? { skillSelection: pin } : {}) },
    skillResolution: { selectionRevision: selection!.revision }, options: { autoApplyPatches: true } });
  const { runId } = state;
  const tools = createDefaultToolRegistry();
  const context: AgentToolContext = {
    runId, store, builder, signal: state.abortController.signal,
    emit: event => store.appendEvent(runId, event),
    getRun: () => store.getSnapshot(runId),
    updateRun: patch => store.updateRun(runId, patch)
  };
  const call = (name: string, args: object = {}) => tools.run(name, args, context);
  const checked = async (name: string, args: object = {}) => {
    const result = await call(name, args);
    expect(result.ok, name + " " + JSON.stringify(result.error)).toBe(true);
    return result.output as Record<string, unknown>;
  };
  const siblings = (parentNodeId: string, factors: [string, string, number?][]) => checked("vdt.add_drivers_batch", {
    drivers: factors.map(([nodeId, unit, baselineValue]) => ({
      nodeId, name: nodeId, parentNodeId, unit, ...(baselineValue === undefined ? { type: "calculated" } : { type: "input", baselineValue })
    }))
  });
  const formula = (nodeId: string, formula: string) => checked("vdt.set_formula", { nodeId, formula });
  return { builder, call, checked, siblings, formula, state: () => store.getState(runId) };
}

function saveAndReopen(project: VdtProject) {
  const revision = database(db => db.saveVdtRevision({ id: "revision_1", ...workspace, revisionNo: 1, source: "agent", project }));
  return database(db => db.readVdtRevision(db.getVdtRevision(revision.id)!));
}

describe("Skill selection, persisted VDT and Context with the local tool registry", () => {
  it.each(["Объём экскавации", "Построй дерево объёма экскавации", "Excavation output"])("reads and uses the live catalog for %s", async rootKpi => {
    const run = await start(rootKpi, "t");
    const root = run.builder.getProject().rootNodeId;
    await run.checked("skill.list");
    const { candidates } = await run.checked("skill.search", { rootKpi });
    const [candidate] = candidates as { id: string; version: number; contentHash: string }[];
    expect(candidate).toMatchObject({ id: excavation, version: 18 });
    expect(run.state().selectedSkills).toEqual([]);
    expect((await contextSelection()).selection.source).toBe("auto");
    expect(await run.call("skill.report_gap", { reason: "Unread search result" })).toMatchObject({ error: { code: "SKILL_CATALOG_REVIEW_REQUIRED" } });
    const { readReceiptId } = await run.checked("skill.read", { skillId: candidate!.id });
    const reason = "Учтены рабочее время и производительность каждой машины.";
    const decision = await run.checked("skill.select", { skillId: candidate!.id, readReceiptId, reason });
    const markdown = decision.selectedGuidance as string;
    expect(skillContentHash(markdown)).toEqual(candidate!.contentHash);
    expect(run.state().events.find(event => event.type === "skill_selected")?.metadata).toMatchObject({ readReceiptId, reason });
    await run.siblings(root, [["active_excavator_count", "1", 2], ["net_excavation_time_per_excavator_h", "h"], ["excavator_productivity", "t/h"]]);
    await run.siblings("net_excavation_time_per_excavator_h", [["calendar_time_per_excavator_h", "h", 24], ["downtime_per_excavator_h", "h", 4]]);
    await run.siblings("excavator_productivity", [["loaded_trucks_per_hour", "truck/h", 5], ["material_per_truck", "t/truck", 10]]);
    // Use the actual expressions from the selected document. The fixture
    // supplies the inputs and requests, not a second copy of these formulas.
    for (const [name, target] of [["net_excavation_time_per_excavator_h"], ["excavator_productivity"], ["excavation_output", root]] as const) {
      const expression = markdown.replace(/\s+/gu, " ").match(new RegExp(name + " = ([a-z_]+(?: [*-] [a-z_]+)+)"))?.[1];
      expect(expression).toBeTruthy();
      await run.formula(target ?? name, expression!);
    }
    const reopened = saveAndReopen(run.builder.getProject());
    expect(calculateGraph(reopened).rootValue).toBe(2_000);
    expect(calculateGraph(reopened, { overrides: [{ nodeId: "downtime_per_excavator_h", value: 6 }] }).rootValue).toBe(1_800);
    expect(calculateGraph(reopened, { overrides: [{ nodeId: "material_per_truck", value: 12 }] }).rootValue).toBe(2_400);
    expect(await contextSelection()).toMatchObject({ skill: { id: excavation, source: "agent", reason, version: candidate!.version, contentHash: candidate!.contentHash } });
  });

  it("applies the reviewed general Markdown, then restores the exact version with file evidence limited to its nodes", async () => {
    const run = await start("Archive preparation hours", "h");
    const root = run.builder.getProject().rootNodeId;
    await run.checked("skill.list");
    const search = await run.checked("skill.search", { rootKpi: "Archive preparation hours" });
    // A weak lexical "preparation" overlap must still be reviewed before
    // rejecting the unrelated specialist and applying the general method.
    for (const { id } of search.candidates as { id: string }[]) await run.checked("skill.read", { skillId: id });
    const decision = await run.checked("skill.report_gap", { reason: "No catalog method covers the archive." });
    const markdown = decision.selectedGuidance as string;
    const hash = skillContentHash(markdown);
    expect(markdown).toContain("inflow - outflow");
    expect(decision).toMatchObject({ outcome: "selected", catalogOutcome: "no_applicable_skill",
      selectedSkill: { id: UNIVERSAL_SKILL_ID, version: 1, contentHash: hash }, readReceiptId: expect.any(String) });
    const evidence = run.state().events.filter(event => event.metadata?.id === UNIVERSAL_SKILL_ID
      && (event.type === "skill_selected" || event.type === "skill_read"));
    expect(evidence.map(event => [event.type, event.metadata?.readReceiptId])).toEqual([
      ["skill_read", decision.readReceiptId], ["skill_selected", decision.readReceiptId]
    ]);
    await run.siblings(root, [["inflow", "h", 12], ["outflow", "h", 3]]);
    await run.formula(root, markdown.match(/inflow - outflow/u)![0]);
    const project = run.builder.getProject();
    project.graph.nodes.find(node => node.id === "inflow")!.dataMapping = { sourceId: "sheet", field: "private", aggregation: "sum" };
    const reopened = saveAndReopen(project);
    expect(calculateGraph(reopened).rootValue).toBe(9);
    expect(calculateGraph(reopened, { overrides: [{ nodeId: "outflow", value: 4 }] }).rootValue).toBe(8);
    // Even a later working-file edit must leave this tree's snapshot intact.
    writeFileSync(join(dataDir, "skills/generic/logical-kpi-decomposition/SKILL.md"), markdown + "\n## Subsequent edit\n");
    const current = await contextSelection();
    expect(current.skill).toMatchObject({ id: UNIVERSAL_SKILL_ID, version: 1, contentHash: hash, source: "agent" });
    const { pin } = await resolveVdtSkill({ ...workspace, rootKpi: "Archive preparation hours" });
    const next = selectedMethodContext({ mode: "continue_project", providerId: "model_agent", input: { project: reopened, skillSelection: pin } }, reopened);
    expect(next).toMatchObject({ activeMethod: { id: UNIVERSAL_SKILL_ID, version: 1, contentHash: hash, selectedGuidance: markdown } });
    expect(next.fileBackedNodes).toEqual([{ nodeId: "inflow", sourceId: "sheet" }]);
  });

  it("preserves a manual version through a working-file deletion and blocks a replacement even on continuation", async () => {
    const preview = await contextSelection();
    const chosen = await choose("finance.revenue_profit", preview.selection.revision);
    const path = new LocalSkillRepository().files.filePath(chosen.skill.path);
    unlinkSync(path);
    const run = await start("Объём экскавации", "t");
    expect(selectedMethodContext(run.state().request, run.builder.getProject())).toEqual({});
    const read = await run.checked("skill.read", { skillId: chosen.skill.id });
    expect(read).toMatchObject({ selectedSkill: { id: chosen.skill.id, source: "user", contentHash: chosen.skill.contentHash } });
    expect(skillContentHash(read.selectedGuidance as string)).toBe(chosen.skill.contentHash);
    expect(await run.call("skill.report_gap", { reason: "Override" })).toMatchObject({ error: { code: "SKILL_GAP_NOT_ALLOWED" } });
    await run.checked("skill.list");
    const alternate = await run.checked("skill.read", { skillId: excavation });
    const attempt = { skillId: excavation, reason: "Switch", readReceiptId: alternate.readReceiptId };
    expect(await run.call("skill.select", attempt)).toMatchObject({ error: { code: "SKILL_USER_PINNED" } });
    delete run.state().request.skillResolution;
    expect(await run.call("skill.select", attempt)).toMatchObject({ error: { code: "SKILL_USER_PINNED" } });
    expect((await contextSelection()).selection).toEqual(chosen.selection);
    await choose(excavation, chosen.selection.revision);
    expect(await run.call("vdt.add_driver", { parentNodeId: run.builder.getProject().rootNodeId, name: "Stale edit" }))
      .toMatchObject({ error: { code: "SKILL_CONFLICT" } });
  });

  it("returns no replacement for a missing immutable version and allows an explicit correction", async () => {
    const record = new LocalSkillRepository().select("p", "tree", { skillId: "missing.custom", version: 9,
      contentHash: "sha256:missing", source: "user", rootKpi: "Output", reason: "Chosen" }, 0);
    const unavailable = await contextSelection();
    expect(unavailable).toMatchObject({ skill: null, needsReselection: true, selection: record });
    await expect(start("Output", "1")).rejects.toMatchObject({ code: "SKILL_NOT_FOUND" });
    expect((await choose(excavation, record.revision)).skill).toMatchObject({ id: excavation, source: "user" });
  });
});
