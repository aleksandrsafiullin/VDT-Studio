import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalSkillRepository, openVdtDatabase } from "@vdt-studio/storage";
import { createStorageWriteActor } from "../../vdt/storage-write-adapter";
import { calculateGraph, inspectDecompositionHierarchy, VdtBuilderSession, type VdtProject } from "@vdt-studio/vdt-core";
import { retainedBranchScopes } from "./file-branch-tools";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

type ToolResult = { toolName: string; status: string; resultCode: string; payload: {
  output?: { nextOffset?: number | null; readReceiptId?: string; tables?: Array<{tableId: string}>; controlId?: string; sources?: Array<{datasetId: string}> }; receiptId?: string;
} };


const dataDir = mkdtempSync(join(tmpdir(), "vdt-file-route-"));
const bindingId = "file_route_test_binding";

function request(url: string, body: object) {
  return new Request(`http://localhost:3000/api/agent/runs${url}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }
  });
}

describe("Chat source through the public Supervisor and retained-source parser", { timeout: 180_000 }, () => {
  let route: typeof import("./route");
  let runtime: typeof import("./runtime");
  let supervisor: typeof import("./supervisor-runtime");

  let dispose: (() => void) | undefined;
  let activeRun: string | undefined;

  beforeAll(async () => {
    vi.resetModules();
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", dataDir);
    [route, runtime, supervisor] = await Promise.all([
      import("./route"), import("./runtime"), import("./supervisor-runtime")
    ]);
    dispose = runtime.agentExecutionBindingRegistry.register({
      bindingId, enabled: true, modelId: "file-route-fixture",
      capability: {
        schemaVersion: 1, executionProfile: "model_agent", engineId: "in-product-model-agent",
        engineAdapterId: "outcome-route-test-v1", backendId: "openai_compatible", protocolVersion: "structured-turn-v1",
        sessionStrategy: "structured_turn", toolCatalogHash: supervisor.currentModelAgentToolCatalogHash(),
        toolIsolation: "permission_only",
        qualification: { status: "unverified", platform: { os: "test", arch: "test", runtimeVersion: "node-test" }, testedAt: null, evidenceHash: null },
        supportsNativeSession: false, supportsResume: false, supportsStructuredEvents: true, supportsToolBridge: true,
        supportsQuestions: true, supportsCancellation: true, supportsUsageMetrics: false, cli: null
      },
      modelEngineAdapter: { providerId: "openai_compatible", providerConfig: {
        baseUrl: "https://outcome-fixture.example.test/v1", apiKey: "test-only"
      } }
    });
  }, 60_000);

  afterEach(async () => {
    if (activeRun && supervisor?.isStructuredModelAgentRunActive(activeRun)) {
      await supervisor.cancelStructuredModelAgentRun(activeRun, true);
    }
    activeRun = undefined;
  });

  afterAll(() => {
    dispose?.();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  function installModelFixture(choose: (turn: { exchangeId: string; delta: { type: string; results?: ToolResult[]; context?: { brief?: { fileRequest?: { datasetId: string }; retainedFileBranches?: unknown; selectedSkill?: { id: string; version: number; contentHash: string } } } } }) => object) {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
      const { messages } = JSON.parse(String(init?.body ?? ""));
      const userPrompt = messages.filter(({ role }: { role: string }) => role === "user").at(-1).content as string;
      const modelTurn = JSON.parse(userPrompt.split("\n\nThe previous response was invalid:", 1)[0]!);
      const action = choose(modelTurn);
      const output = {
        turnId: modelTurn.exchangeId,
        sessionState: "Fixture checkpoint",
        assistantMessage: modelTurn.delta.type === "initial_context"
          ? { messageId: `${modelTurn.exchangeId}:opening`, text: "I will check the requested work." }
          : null,
        action
      };
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  const call = (turnId: string, toolName: string, args: object = {}) => ({
    type: "action_batch", batch: { calls: [{ externalCallId: `${turnId}:call`, toolName, args }] }
  });
  const final = (turnId: string, finishReceiptId: string | undefined) => ({
    type: "final", messageId: `${turnId}:result`, finishReceiptId, text: "Completed the requested work."
  });


  const projectId = "file_chat_project";
  const workbook = (rows: Array<Array<string | number>>, name: string) => {
    const xlsx = createRequire(join(process.cwd(), "packages/data-harness/package.json"))("xlsx");
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), name);
    return new File([xlsx.write(book, { type: "buffer", bookType: "xlsx" })], name + ".xlsx");
  };
  const ledger = () => workbook([
    ["ID", "Статья", "Операция", "Сегмент", "Сумма"],
    ["L01", "Выручка", "Продажа", "A", 120],
    ["L02", "Расход", "Аренда", "Офис", -70],
    ["L03", "Выручка", "Продажа", "B", 80],
    ["L04", "Выручка", "Возврат", "A", -20],
    ["L05", "Прочий доход", "Продажа актива", "Офис", 40],
    ["L06", "Выручка", "Продажа", "A", 50]
  ], "Проводки");

  function setup(vdtId: string, rootKpi: string, unit?: string) {
    const db = openVdtDatabase(process.cwd(), { dataDir });
    try {
      if (!db.getProject(projectId)) db.createProject({ id: projectId, name: "Chat files" });
      if (!unit) {
        db.createVdt({ id: vdtId, projectId, name: rootKpi, rootKpi });
      } else {
        const builder = new VdtBuilderSession();
        builder.createDraft({ projectTitle: rootKpi, rootKpi, unit });
        const state = db.getProjectRuntimeState(projectId)!;
        db.createVdtWithInitialSnapshot({
          actor: createStorageWriteActor(projectId),
          command: {
            schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
            expectedRuntimeGeneration: state.runtimeGeneration, expectedGenerationVersion: state.generationVersion,
            idempotencyKey: "initial-" + vdtId,
            vdt: { requestedVdtId: vdtId, name: rootKpi, rootKpi, unit, timePeriod: null, status: "draft", metadata: null },
            revisionIntent: { source: "user", summary: "New tree", validation: null, calculation: null }
          },
          project: builder.getProject()
        });
      }
    } finally { db.close(); }
    return workspace(vdtId);
  }
  function workspace(vdtId: string) {
    const db = openVdtDatabase(process.cwd(), { dataDir });
    try {
      const head = db.getVdtRevisionHead(vdtId)!;
      const state = db.getProjectRuntimeState(projectId)!;
      return { projectId, vdtId, expectedRevision: {
        expectedActiveRevisionId: head.activeRevisionId,
        expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration,
        expectedRuntimeGeneration: state.runtimeGeneration,
        expectedGenerationVersion: state.generationVersion
      } };
    } finally { db.close(); }
  }
  function reopen(vdtId: string): VdtProject {
    const db = openVdtDatabase(process.cwd(), { dataDir });
    try {
      const head = db.getVdtRevisionHead(vdtId)!;
      return db.readVdtRevision(db.getVdtRevision(head.activeRevisionId!)!);
    } finally { db.close(); }
  }
  async function attach(vdtId: string, source: File) {
    const form = new FormData();
    form.set("file", source);
    form.set("projectId", projectId);
    form.set("vdtId", vdtId);
    const upload = await import("../../data/files/route");
    const response = await upload.POST(new Request("http://localhost:3000/api/data/files", { method: "POST", body: form }));
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.datasetId as string;
  }

  async function run(input: object, vdtId: string, outcome = "structural_model", project?: VdtProject) {
    const response = await route.POST(request("", {
      executionBindingId: bindingId, mode: project ? "continue_project" : "generate_vdt",
      ...(outcome === "automatic" ? { outcomeSelection: "automatic" } : { outcome }),
      input: { ...input, ...(project ? { project } : {}) },
      workspace: workspace(vdtId), options: { autoApplyPatches: true, researchMode: "off" }
    }));
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    const runId = activeRun = body.runId as string;
    await vi.waitFor(() => expect(["succeeded", "failed", "needs_user_input", "recovery_required", "waiting_approval"])
      .toContain(runtime.agentRuntime.store.getState(runId).status), { timeout: 75_000 });
    const snapshot = await supervisor.compactSupervisorAwareSnapshot(runtime.agentRuntime.store.getSnapshot(runId));
    expect(snapshot.status, JSON.stringify(snapshot.events?.slice(-4))).toBe("succeeded");
    return snapshot;
  }
  it("saves only revenue with returns and reopens the numeric tree and scope", async () => {
    const vdtId = "ledger_file_vdt", rootKpi = "Выручка";
    setup(vdtId, rootKpi);
    const datasetId = await attach(vdtId, ledger());
    const observed: ToolResult[] = [];
    let seenSource: string | undefined;
    installModelFixture(({ exchangeId: turnId, delta }) => {
      const tool = (name: string, args?: object) => call(turnId, name, args);
      const result = delta.results?.at(-1);
      if (result) {
        observed.push(result);
        if (result.status === "failed") throw new Error("Unexpected " + JSON.stringify(result));
      }
      if (delta.type === "initial_context") {
        seenSource = delta.context?.brief?.fileRequest?.datasetId;
        return tool("skill.list");
      }
      switch (result?.toolName) {
        case "skill.list": {
          const offset = result.payload.output?.nextOffset;
          return offset == null ? tool("skill.report_gap", { reason: "Use the complete partition from the uploaded statement only." }) : tool("skill.list", { offset });
        }
        case "skill.report_gap": return tool("vdt.create_draft", { projectTitle: rootKpi, rootKpi, unit: "₸" });
        case "vdt.create_draft": return tool("data.list_sources");
        case "data.list_sources": return tool("data.inspect", { datasetId });
        case "data.inspect": return tool("data.open_file_import", {
          datasetId, tableId: result.payload.output?.tables?.[0]?.tableId,
          categoryColumns: ["Сегмент"], valueColumn: "Сумма", unit: "target", basis: "period_total",
          rowFilter: { column: "Статья", value: "Выручка" }, eventIdColumn: "ID",
          explanation: "Продажи и возвраты со знаком по статье «Выручка». Исключены расходы и прочий доход."
        });
        case "data.open_file_import": return tool("data.apply_file_branch", { controlId: result.payload.output?.controlId });
        case "data.apply_file_branch": return tool("run.request_finish");
        case "run.request_finish": return final(turnId, result.payload.receiptId);
        default: throw new Error("Unexpected model turn " + JSON.stringify(delta));
      }
    });
    const snapshot = await run({ rootKpi, unit: "₸", fileRequest: { datasetId, intent: "build" },
      prompt: "Построй дерево выручки по сегментам. Бери только статью Выручка, включая возвраты со знаком." }, vdtId)
      .catch(error => { throw new Error(String(error) + "\n" + JSON.stringify(observed.slice(-2)).slice(-2200)); });
    expect(seenSource).toBe(datasetId);
    expect(JSON.stringify(snapshot.artifacts)).toContain("4/6");
    const saved = reopen(vdtId);
    expect(saved.graph.nodes.slice(1).map(node => [node.name, node.baselineValue])).toEqual([["A", 150], ["B", 80]]);
    expect(retainedBranchScopes(saved)).toMatchObject([{ datasetId, nodeId: saved.rootNodeId }]);
    expect(inspectDecompositionHierarchy(saved).valid).toBe(true);
    expect(calculateGraph(saved).rootValue).toBe(230);
  });

  const downtime = () => workbook([
    ["event_id", "Дата", "Тип", "Причина", "Минуты"],
    ["E1", "2026-12-01", "Плановые", "ППР", 90],
    ["E2", "2026-12-01", "Внеплановые", "Гидравлика", 45],
    ["E3", "2026-12-01", "Плановые", "Осмотр", 60],
    ["E4", "2026-12-02", "Плановые", "ППР", 30],
    ["E5", "2026-12-02", "Внеплановые", "Гидравлика", 45],
    ["E6", "2026-12-02", "Внеплановые", "Электрика", 30]
  ], "Журнал");

  async function changeLink(datasetId: string, vdtId: string, action: "attach" | "detach") {
    const { PATCH } = await import("../../data/files/[datasetId]/route");
    const response = await PATCH(new Request("http://localhost:3000/api/data/files/" + datasetId + "?projectId=" + projectId,
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, vdtId }) }),
      { params: Promise.resolve({ datasetId }) });
    expect(response.status, await response.text()).toBe(200);
  }

  it("builds excavation and drilling with one retained journal, preserves method, then offers scoped review", async () => {
    let datasetId = "";
    for (const [index, example] of [
      { rootKpi: "Объём экскавации", unit: "м³", skillId: "mining.excavation" },
      { rootKpi: "Объём бурения", unit: "м", skillId: "mining.drill_and_blast" }
    ].entries()) {
      const { rootKpi, unit, skillId } = example;
      const vdtId = "mixed_file_vdt_" + index;
      setup(vdtId, rootKpi, unit + "/сут");
      const draft = reopen(vdtId);
      if (!datasetId) datasetId = await attach(vdtId, downtime());
      else await changeLink(datasetId, vdtId, "attach");
      const seen: ToolResult[] = [];
      const parentDrivers = [
        { nodeId: "machines", name: "Машины", unit: "1", type: "input" },
        { nodeId: "work_time", name: "Рабочее время", unit: "ч/сут", type: "calculated" },
        { nodeId: "rate", name: "Производительность", unit: unit + "/ч", type: "input" }
      ];
      const timeDrivers = [
        { nodeId: "scheduled", name: "Время в сутки", unit: "ч/сут", type: "input" },
        { nodeId: "losses", name: "Простои", unit: "ч/сут", type: "input" }
      ];
      const mapping = {
        datasetId, nodeId: "losses", categoryColumns: ["Тип", "Причина"], valueColumn: "Минуты",
        unit: "minutes", basis: "calendar_days", denominator: index ? 1 : 2, eventIdColumn: "event_id", dateColumn: "Дата",
        period: { start: "2026-12-01", end: index ? "2026-12-01" : "2026-12-02" },
        explanation: "Простои в часах за календарные сутки. Типы и причины из журнала, одна машина."
      };
      installModelFixture(({ exchangeId: turnId, delta }) => {
        const tool = (name: string, args?: object) => call(turnId, name, args);
        const result = delta.results?.at(-1);
        if (result) {
          seen.push(result);
          if (result.status === "failed") throw new Error("Unexpected " + JSON.stringify(result));
        }
        if (delta.type === "initial_context") return tool("run.propose_outcome", { outcome: "structural_model", artifact: null, evidenceQuote: "Построй " + rootKpi });
        const root = activeRun ? runtime.agentRuntime.store.getState(activeRun).builder?.getProject().rootNodeId : undefined;
        switch (result?.toolName) {
          case "run.propose_outcome": return tool("skill.list");
          case "skill.list": return tool("skill.read", { skillId });
          case "skill.read": return tool("skill.select", { skillId, readReceiptId: result.payload.output?.readReceiptId,
            reason: "Объём зависит от числа машин, их рабочего времени и производительности." });
          case "skill.select": return tool("data.list_sources");
          case "data.list_sources": return tool("data.inspect", { datasetId });
          case "data.inspect": return tool("vdt.set_decomposition_plan", { plan: {
            version: 1, goal: rootKpi, nodes: [
              ...parentDrivers.map(driver => ({ nodeId: driver.nodeId, parentNodeId: root, kind: driver.type })),
              ...timeDrivers.map(driver => ({ nodeId: driver.nodeId, parentNodeId: "work_time", kind: driver.type }))
            ]
          } });
          case "vdt.set_decomposition_plan": return tool("vdt.add_drivers_batch", {
            drivers: parentDrivers.map(driver => ({ ...driver, parentNodeId: root })), parentFormula: "machines * work_time * rate"
          });
          case "vdt.add_drivers_batch": {
            if (seen.filter(item => item.toolName === "vdt.add_drivers_batch").length === 1) {
              return tool("vdt.add_drivers_batch", { drivers: timeDrivers.map(driver => ({ ...driver, parentNodeId: "work_time" })),
                parentFormula: "scheduled - losses" });
            }
            return tool("vdt.fill_input_values_batch", { values: [
              { nodeId: "machines", value: 1, note: "1 машина" },
              { nodeId: "scheduled", value: 24, note: "24 ч/сут" },
              { nodeId: "rate", value: 10, note: "10 " + unit + "/ч" }
            ].map(value => ({ ...value, provenance: "user_provided_value" })) });
          }
          case "vdt.fill_input_values_batch": return tool("data.open_file_import", {
            ...mapping, tableId: seen.find(item => item.toolName === "data.inspect")?.payload.output?.tables?.[0]?.tableId
          });
          case "data.open_file_import": return tool("data.apply_file_branch", { controlId: result.payload.output?.controlId });
          case "data.apply_file_branch": return tool("run.request_finish");
          case "run.request_finish": return final(turnId, result.payload.receiptId);
          default: throw new Error("Unexpected model turn " + JSON.stringify(delta));
        }
      });
      await run({ rootKpi, unit: unit + "/сут", fileRequest: { datasetId, intent: "build" },
        prompt: "Построй " + rootKpi + " по методике. 1 машина, 24 ч/сут, производительность 10 " + unit +
          "/ч. Только простои разложи по журналу, в среднем за календарные сутки, " + (index ? "за первое декабря." : "за оба дня.") },
        vdtId, "automatic", draft)
        .catch(error => { throw new Error(String(error) + "\n" + JSON.stringify(seen.slice(-2)).slice(-1900)); });
      const saved = reopen(vdtId);
      const method = new LocalSkillRepository(dataDir).getSelection(projectId, vdtId);
      expect(method).toMatchObject({ skillId, version: expect.any(Number), contentHash: expect.stringMatching(/^sha256:/) });
      expect(saved.graph.nodes.find(node => node.id === "rate")).toMatchObject({ baselineValue: 10 });
      expect(saved.graph.nodes.filter(node => node.id === "rate" || node.id === "work_time").some(node => node.dataMapping)).toBe(false);
      expect(saved.graph.nodes.filter(node => node.dataMapping?.incomingKpi).map(node => node.name)).toContain("ППР");
      expect(inspectDecompositionHierarchy(saved).valid).toBe(true);
      expect(retainedBranchScopes(saved)).toMatchObject([{ datasetId, nodeId: "losses" }]);
      expect(calculateGraph(saved).rootValue).toBe(index ? 207.5 : 215);

      const targetNodeId = saved.graph.nodes.find(node => node.name === "Внеплановые")!.id;
      let retained: unknown, selected: unknown;
      installModelFixture(({ exchangeId, delta }) => {
        const tool = (name: string, args?: object) => call(exchangeId, name, args);
        const result = delta.results?.at(-1);
        if (delta.type === "initial_context") {
          retained = delta.context?.brief?.retainedFileBranches;
          selected = delta.context?.brief?.selectedSkill;
          return tool("data.list_sources");
        }
        if (result?.toolName === "data.list_sources") return tool("data.inspect", { datasetId });
        if (result?.toolName === "data.inspect") return tool("data.open_file_import", {
          ...mapping, nodeId: targetNodeId, categoryColumns: ["Причина"], rowFilter: { column: "Тип", value: "Внеплановые" },
          tableId: result.payload.output?.tables?.[0]?.tableId
        });
        if (result?.toolName === "data.open_file_import") return tool("run.request_finish");
        if (result?.toolName === "run.request_finish") return final(exchangeId, result.payload.receiptId);
        throw new Error("Unexpected review " + JSON.stringify(delta));
      });
      const offer = await run({ rootKpi, unit: unit + "/сут", fileRequest: { datasetId, intent: "build", targetNodeId },
        prompt: "Разбей уже существующие внеплановые простои по моему файлу." }, vdtId, "answer", saved);
      expect(retained).toEqual(retainedBranchScopes(saved));
      expect(selected).toMatchObject({ id: skillId, version: method!.version, contentHash: method!.contentHash });
      expect(offer.artifacts).toContainEqual(expect.objectContaining({
        type: "editor_handoff", payload: expect.objectContaining({ action: "file_import", nodeId: targetNodeId,
          suggestion: expect.objectContaining({ existing: true, mapping: expect.objectContaining({ datasetId }) }) })
      }));
      expect(reopen(vdtId)).toEqual(saved);
      expect(new LocalSkillRepository(dataDir).getSelection(projectId, vdtId)).toEqual(method);
    }
  });

  it("isolates discussion, requires inspection and rejects a detached file before model invocation", async () => {
    const vdtId = "discussion_file_vdt", rootKpi = "Выручка";
    setup(vdtId, rootKpi, "₸");
    const datasetId = await attach(vdtId, ledger());
    await attach(vdtId, downtime());
    const draft = reopen(vdtId);
    const input = { rootKpi, fileRequest: { datasetId, intent: "ask" }, prompt: "Покажи столбцы бухгалтерского отчёта" };
    let beforeRead: string | undefined;
    let listed: string[] = [];
    const model = installModelFixture(({ exchangeId, delta }) => {
      const tool = (name: string, args?: object) => call(exchangeId, name, args);
      const result = delta.results?.at(-1);
      if (delta.type === "initial_context") return tool("run.request_finish");
      if (result?.toolName === "run.request_finish" && !beforeRead) {
        beforeRead = result.resultCode;
        return tool("data.list_sources");
      }
      if (result?.toolName === "data.list_sources") {
        listed = result.payload.output!.sources!.map(item => item.datasetId);
        return tool("data.inspect", { datasetId });
      }
      if (result?.toolName === "data.inspect") return tool("run.request_finish");
      if (result?.toolName === "run.request_finish") return final(exchangeId, result.payload.receiptId);
      throw new Error("Unexpected discussion " + JSON.stringify(delta));
    });
    await run(input, vdtId, "answer", draft);
    expect(beforeRead).toBe("WORKSPACE_EFFECTS_MISSING");
    expect(listed).toEqual([datasetId]);
    expect(reopen(vdtId)).toEqual(draft);
    const calls = model.mock.calls.length;
    await changeLink(datasetId, vdtId, "detach");
    const rejected = await route.POST(request("", {
      executionBindingId: bindingId, mode: "continue_project", outcome: "answer",
      input: { ...input, project: draft }, workspace: workspace(vdtId)
    }));
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: "FILE_SOURCE_DETACHED" } });
    expect(model.mock.calls).toHaveLength(calls);
  });
});
