import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { calculateGraph, type VdtNode, type VdtProject } from "../packages/vdt-core/src/index";
import { openVdtDatabase, type AgentEventRecord, type VdtDatabase } from "../packages/vdt-storage/src/index";
import { createStorageWriteActor } from "../apps/web/app/api/vdt/storage-write-adapter";
import { bindStartConversation } from "../apps/web/app/api/agent/runs/conversation-context";
import type { OllamaAttemptTiming } from "../packages/ai-harness/src/index";
import type { VdtAgentStartRequest } from "../packages/vdt-agent-runtime/src/index";

const labels = ["North Volume", "East Volume", "West Volume"];
const names = ["north_volume", "east_volume", "west_volume"];
const date = "2026-01-01T00:00:00.000Z";
const dates = { createdAt: date, updatedAt: date };
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const round = (value: number) => Number(value.toFixed(3));
const now = () => performance.now();
// Full route benchmark is opt-in. Without the variable only the isolated
// SQLite history regression runs. See eval/quick-edit-scale/README.md.
const mode = process.env.VDT_EDIT_SCALE;
const live = mode === "ollama";
const modelId = live ? "qwen3.5:4b-q4_K_M" : "scale-fixture";
const cycles = Number(process.env.VDT_SCALE_CYCLES ?? 1);
const singlesOnly = process.env.VDT_SCALE_SINGLES === "1";
const reportFile = process.env.VDT_SCALE_OUTPUT;
const loadEnabled = process.env.VDT_SCALE_LOAD === "1";
let busyWorker: Worker | undefined;
const results: Record<string, unknown>[] = [];

// Balanced additive tree. All three edit targets are deep leaves at the very
// end, well beyond the first page of the generic graph observation.
function graph(n: number): VdtProject {
  const id = (i: number) => names[i - n + 3] ?? "item_" + i;
  const nodes: VdtNode[] = Array.from({ length: n }, (_, i) => {
    const children = [1, 2, 3, 4].map(offset => i * 4 + offset).filter(child => child < n);
    return { ...dates, aiGenerated: false, id: id(i), name: labels[i - n + 3] ?? "Item " + i, status: "ai_suggested", unit: "units/month",
      ...(children.length
        ? { type: i ? "calculated" : "root_kpi", formula: children.map(id).join(" + ") }
        : { type: "input", valueStatus: "user_provided_value", baselineValue: 10,
          valueSource: { sourceTier: "user_input", note: "Original baseline of 10 units" } }) };
  });
  const edges = nodes.slice(1).map((node, i) => ({ id: "edge_" + i, sourceNodeId: id(Math.floor(i / 4)),
    targetNodeId: node.id, aiGenerated: false, relation: "additive_component" as const }));
  return { ...dates, id: "tree_" + n, name: "Monthly volume", rootNodeId: id(0), graph: { nodes, edges },
    aiSettings: { defaultProviderId: "mock" }, dataSources: [], versions: [], scenarios: [{ ...dates, id: "reference", name: "Comparison", isMain: true,
      overrides: [{ nodeId: id(n - 4), value: 7, reason: "Separate comparison" }] }] };
}

function seed(db: VdtDatabase, size: number) {
  const project = graph(size);
  const scope = { projectId: "project_" + size, vdtId: "vdt_" + size, conversationId: "conversation_" + size };
  const { projectId, vdtId, conversationId } = scope;
  db.createProject({ id: projectId, name: project.name });
  const authority = db.getProjectRuntimeState(projectId)!;
  db.createVdtWithInitialSnapshot({
    actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
    command: {
      schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
      expectedRuntimeGeneration: authority.runtimeGeneration, expectedGenerationVersion: authority.generationVersion,
      idempotencyKey: "open-" + size,
      vdt: { requestedVdtId: vdtId, name: project.name, rootKpi: "Monthly volume", unit: "units/month",
        timePeriod: "month", status: "draft", metadata: null },
      revisionIntent: { source: "user", summary: "Original baseline", validation: null, calculation: null }
    }, project
  });
  db.createConversation({ id: conversationId, projectId, vdtId });
  const priorRunId = "history_" + size;
  db.createAgentRun({ id: priorRunId, ...scope, status: "succeeded", phase: "completed",
    request: { input: { project } }, publicSnapshot: { draftProject: project }, internalState: { project } });
  const append = (suffix: string, role: "user" | "assistant", content: string, runContext: Record<string, unknown>) => {
    db.appendMessage({ id: priorRunId + "_" + suffix, conversationId, agentRunId: priorRunId, role, content, runContext });
  };
  append("old", "user", "Define output as shipped units.", { kind: "instruction" });
  append("latest", "user", "Define output as accepted units for line " + size + ".", { kind: "instruction" });
  for (let i = 0; i < 40; i++) {
    const id = "question_" + i;
    append("q" + i, "assistant", "Which period?", { kind: "question", questions: [{ id, question: "What is the period?" }] });
    append("a" + i, "user", "Period " + i, { kind: "answer", answers: [{ questionId: id, freeText: "Month " + i }] });
  }
  for (let i = 0; i < 120; i++) append("f" + i, "user", "Please check the totals " + i + ".", { kind: "instruction" });
  append("noise", "assistant", "Define output as rejected units.", { kind: "assistant_message" });
  return { ...scope, priorRunId, size };
}

type Series = ReturnType<typeof seed>;
function checkContext(request: VdtAgentStartRequest, series: Series) {
  const ctx = request.conversationContext!;
  const id = "history_" + series.size;
  assert.equal(ctx.scope?.conversationId, series.conversationId);
  assert.equal(ctx.decisions.length, 2);
  assert.equal(ctx.decisions[0]?.value, "accepted units for line " + series.size);
  assert.equal(ctx.decisions[0]?.source.messageId, id + "_latest");
  assert.equal(ctx.decisions[0]?.supersedes?.messageId, id + "_old");
  assert.equal(ctx.decisions[1]?.value, "Month 39");
  assert.equal(ctx.decisions[1]?.source.messageId, id + "_a39");
  assert.equal(ctx.unresolvedQuestions.length, 0);
  assert.ok(bytes(ctx) <= 8192);
}

function binding(db: VdtDatabase, series: Series) {
  const request: VdtAgentStartRequest = {
    mode: "continue_project", providerId: "model_agent", priorConversationRunId: series.priorRunId,
    workspace: { projectId: series.projectId, vdtId: series.vdtId }, input: { prompt: "Check the totals.", project: graph(series.size) }
  };
  const start = now();
  bindStartConversation(db, request);
  const ms = now() - start;
  checkContext(request, series);
  return ms;
}

function distribution(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => round(sorted[Math.ceil(values.length * p) - 1]!);
  return { n: sorted.length, p50: at(.5), p95: at(.95), max: at(1) };
}

// Recorded event boundaries include gateway work and intermediate persistence.
// They do not isolate CPU time in validation or calculation.
function eventDurations(events: AgentEventRecord[]) {
  const at = (type: string) => Date.parse(events.find(event => event.type === type)!.createdAt);
  const tool = (name: string) => Date.parse(events.find(event => event.type === "tool_call_started"
    && event.metadata?.toolName === name)!.createdAt);
  const verified = Date.parse(events.find(event => event.metadata?.resultCode === "FINISH_VERIFIED")!.createdAt);
  const update = events.find(event => event.type === "tool_call_started"
    && String(event.metadata?.toolName).startsWith("vdt.update_"))!;
  const proposed = at("mutation_proposed");
  return {
    prepareChange: proposed - Date.parse(update.createdAt),
    applyChange: at("mutation_applied") - proposed,
    verifyFinish: verified - tool("run.request_finish"),
    finalReport: at("final_report") - verified
  };
}

// Alternate both paths on exactly the same completed row and history.
// This isolates deserialization from variation in model and OS load.
function compareReads(db: VdtDatabase, series: Series) {
  const prior = db.getAgentRun(series.priorRunId)!;
  const scope = db.getAgentRunConversationScope(series.priorRunId)!;
  const legacy = Object.create(db) as VdtDatabase;
  legacy.getAgentRunConversationScope = (id: string) => db.getAgentRun(id);
  const full: number[] = [], projected: number[] = [];
  const connection = new DatabaseSync(db.databasePath, { readOnly: true });
  try {
    const plan = connection.prepare(
      "EXPLAIN QUERY PLAN SELECT project_id, vdt_id, conversation_id, created_at FROM agent_runs WHERE id = ?"
    ).get(series.priorRunId);
    assert.match(String(plan?.detail), /SEARCH agent_runs USING INDEX/u);
    for (let i = 0; i < 32; i++) {
      if (i % 2) full.push(binding(legacy, series));
      projected.push(binding(db, series));
      if (!(i % 2)) full.push(binding(legacy, series));
    }
    const progress = db.getAgentRunProgress(series.priorRunId)!;
    assert.deepEqual(progress.internalState, prior.internalState);
    const fullRows: number[] = [], progressRows: number[] = [];
    const measure = (read: () => unknown) => {
      const start = now();
      assert.ok(read());
      return now() - start;
    };
    for (let i = 0; i < 32; i++) {
      if (i % 2) fullRows.push(measure(() => db.getAgentRun(series.priorRunId)));
      progressRows.push(measure(() => db.getAgentRunProgress(series.priorRunId)));
      if (!(i % 2)) fullRows.push(measure(() => db.getAgentRun(series.priorRunId)));
    }
    results.push({ stage: "pairedProgress", size: series.size, fullBytes: bytes(prior), projectedBytes: bytes(progress),
      full: distribution(fullRows), projected: distribution(progressRows) });
    results.push({ stage: "pairedHistory", size: series.size, fullBytes: bytes(prior), projectedBytes: bytes(scope),
      plan: plan?.detail, full: distribution(full), projected: distribution(projected) });
  } finally {
    connection.close();
  }
}

it("keeps confirmations and corrections across truncation, scoped to the right large tree", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "scale-history-"));
  const db = openVdtDatabase(process.cwd(), { dataDir });
  try {
    const first = seed(db, 100);
    const next = seed(db, 500);
    for (const series of [first, next]) {
      expect(calculateGraph(graph(series.size)).rootValue).toBe(10 * (series.size - Math.ceil((series.size - 1) / 4)));
      binding(db, series);
      expect(() => binding(db, { ...series, priorRunId: series === first ? next.priorRunId : first.priorRunId }))
        .toThrowError(expect.objectContaining({ code: "VDT_NOT_FOUND" }));
    }
  } finally {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

describe.runIf(mode === "fixture" || live)("agent edit scale", () => {
  let dataDir: string;
  let db: VdtDatabase;
  const localFetch = globalThis.fetch;
  beforeAll(async () => {
    assert.ok(Number.isInteger(cycles) && cycles > 0 && cycles <= 100);
    dataDir = mkdtempSync(join(tmpdir(), "scale-edits-"));
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", dataDir);
    vi.stubEnv("VDT_LOCAL_MODEL_TIMING", live ? "1" : "0");
    for (const env of ["VDT_LOCAL_MODEL_AGENT_ENABLED", "VDT_CLI_SESSION_CANARY_ENABLED", "VDT_CURSOR_SESSION_CANARY_ENABLED"]) {
      vi.stubEnv(env, "false");
    }
    db = openVdtDatabase(process.cwd(), { dataDir });
    if (loadEnabled) {
      // A single independent serializer approximates another active workspace.
      busyWorker = new Worker(`
        (async () => {
          const { parentPort, workerData } = await import("node:worker_threads");
          const { createHash } = await import("node:crypto");
          parentPort.postMessage("ready");
          setInterval(() => {
            for (let i = 0; i < 12; i++) createHash("sha256").update(JSON.stringify(workerData)).digest();
          }, 10);
        })();
      `, { eval: true, workerData: graph(500) });
      await once(busyWorker, "message");
    }
  });
  afterAll(async () => {
    await busyWorker?.terminate();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    db?.close();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    if (reportFile) writeFileSync(reportFile, JSON.stringify({ mode, modelId, cycles, loadEnabled, singlesOnly, results,
      peakProcessRSSKiB: process.resourceUsage().maxRSS }, null, 2) + "\n", { flag: "wx" });
  });
  it("verifies every saved revision and checks stale clients without changing providers", async () => {
    const [runs, runtime, supervisor, bindings] = await Promise.all([
      import("../apps/web/app/api/agent/runs/route"), import("../apps/web/app/api/agent/runs/runtime"),
      import("../apps/web/app/api/agent/runs/supervisor-runtime"), import("../apps/web/app/api/agent/runs/local-model-bindings")
    ]);
    const local = bindings.createLocalModelAgentBinding("ollama", modelId, supervisor.currentModelAgentToolCatalogHash(), false);
    const dispose = runtime.agentExecutionBindingRegistry.register(local);
    const endpoint = "http://localhost:3000/api/agent/runs";
    // Time public storage method boundaries, including JSON coding and
    // transaction checks. Exclude nested reads from the aggregate.
    const prototype = Object.getPrototypeOf(db) as VdtDatabase;
    const originalWrite = prototype.updateAgentRun;
    const originalRead = prototype.getAgentRun;
    const originalProgress = prototype.getAgentRunProgress;
    const originalRevision = prototype.readVdtRevision;
    let revisionReads = 0, revisionReadMs = 0;
    let progressReads = 0;
    let fullReads = 0, writes = 0, writeMs = 0, readMs = 0, writing = false;
    prototype.updateAgentRun = function (this: VdtDatabase, ...args) {
      const begin = now();
      writing = true;
      writes++;
      try { return originalWrite.apply(this, args); }
      finally { writing = false; writeMs += now() - begin; }
    };
    prototype.getAgentRun = function (this: VdtDatabase, ...args) {
      const begin = now();
      fullReads++;
      try { return originalRead.apply(this, args); }
      finally { if (!writing) readMs += now() - begin; }
    };
    prototype.getAgentRunProgress = function (this: VdtDatabase, ...args) {
      const begin = now();
      progressReads++;
      try { return originalProgress.apply(this, args); }
      finally { readMs += now() - begin; }
    };
    prototype.readVdtRevision = function (this: VdtDatabase, ...args) {
      const begin = now();
      revisionReads++;
      try { return originalRevision.apply(this, args); }
      finally { revisionReadMs += now() - begin; }
    };
    const timings: OllamaAttemptTiming[] = [];
    const info = console.info;
    const timingObserver = vi.spyOn(console, "info").mockImplementation((...args) => {
      if (args[0] === "vdt.local.timing") timings.push(JSON.parse(args[1]));
      else info(...args);
    });
    let activeRun: string | undefined;
    try {
      const series = [seed(db, 100), seed(db, 500)];
      for (const one of series) {
        const samples = Array.from({ length: 32 }, () => binding(db, one));
        results.push({ size: one.size, stage: "bindConversation", ms: distribution(samples) });
      }
      for (let cycle = 0; cycle < cycles; cycle++) for (const one of cycle % 2 ? [...series].reverse() : series) for (const count of singlesOnly ? [1] : [1, 2, 3]) {
        const { projectId, vdtId, size } = one;
        const head = db.getVdtRevisionHead(vdtId)!;
        const original = db.readVdtRevision(db.getVdtRevision(head.activeRevisionId!)!);
        const authority = db.getProjectRuntimeState(projectId)!;
        const values = labels.slice(0, count).map((_, i) => 100 * (i + 1) + cycle * 3 + count);
        const parts = values.map((value, i) => labels[i] + " to " + value);
        const prompt = "Set " + (count === 1 ? parts[0] : parts.slice(0,-1).join(", ") + " and " + parts.at(-1)) + ". Recalculate.";
        const body = JSON.stringify({
          mode: "continue_project", outcomeSelection: "automatic", executionBindingId: local.bindingId,
          priorConversationRunId: one.priorRunId, workspace: { projectId, vdtId, expectedRevision: {
            expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
            expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: authority.runtimeGeneration,
            expectedGenerationVersion: authority.generationVersion
          } },
          input: { project: original, prompt, activeScenarioId: original.scenarios[0]!.id, selectedNodeId: original.rootNodeId },
          options: { autoApplyPatches: true, researchMode: "off" }
        });
        const send = () => runs.POST(new Request(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body }));
        revisionReads = revisionReadMs = progressReads = fullReads = writes = writeMs = readMs = 0;
        const load1m = round(loadavg()[0]!);
        const start = now();
        let calls = 0, firstCall = 0, wireBytes = 0, promptBytes = 0, headers = 0, selectionBytes = 0;
        timings.length = 0;
        vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
          assert.match(String(url), /^http:\/\/(?:localhost|127\.0\.0\.1):11434\/api\/chat$/u);
          const before = now();
          calls++;
          assert.equal(calls, 1);
          firstCall = before - start;
          const wire = JSON.parse(String(init?.body));
          wireBytes += bytes(wire);
          promptBytes += bytes(wire.messages);
          assert.equal(wire.model, modelId);
          assert.equal(wire.think, false);
          const { request, input, inputs } = JSON.parse(wire.messages.at(-1).content);
          assert.equal(request, prompt);
          const selected = inputs ?? [input];
          assert.deepEqual(selected, names.slice(0, count).map((nodeId, i) => ({
            nodeId, name: labels[i], current: original.graph.nodes.find(node => node.id === nodeId)!.baselineValue,
            unit: "units/month"
          })));
          selectionBytes = bytes(selected);
          if (live) {
            const response = await localFetch(url, { ...init, redirect: "error" });
            headers = now() - before;
            return response;
          }
          const choice = count === 1 ? { "report:north_volume": values[0] } : { report: values };
          return Response.json({ done: true, message: { content: JSON.stringify(choice) } });
        });
        const response = await send();
        const ack = now() - start;
        const result = await response.json();
        assert.equal(response.status, 200, JSON.stringify(result.error));
        activeRun = result.runId;
        assert.ok(activeRun);
        const deadline = start + 120_000;
        while (supervisor.isStructuredModelAgentRunActive(activeRun) && now() < deadline) await wait(5);
        const elapsed = now() - start;
        const storage = { writeMs: round(writeMs), readMs: round(readMs), fullReads, progressReads, writes,
          revisionReads, revisionReadMs: round(revisionReadMs) };
        const saved = runtime.agentRuntime.store.reloadPersistedRun(activeRun);
        if (saved.status !== "succeeded") {
          results.push({ stage: "failure", size, cycle, count, calls, load1m, elapsed: round(elapsed),
            status: saved.status, code: saved.retryableError?.code ?? saved.error?.code, ...storage });
        }
        assert.equal(saved.status, "succeeded", JSON.stringify({ error: saved.error, retry: saved.retryableError, calls }));
        checkContext(saved.request, one);
        assert.equal(saved.finishOutcome?.state, "final_persisted");
        const after = db.getVdtRevisionHead(vdtId)!;
        assert.equal(after.commitGeneration, head.commitGeneration + 1);
        const next = db.readVdtRevision(db.getVdtRevision(after.activeRevisionId!)!);
        const targets = new Set(names.slice(0, count));
        let rootValue = calculateGraph(original).rootValue!;
        for (const [index, value] of values.entries()) {
          const id = names[index]!;
          const node = next.graph.nodes.find(item => item.id === id)!;
          rootValue += value - original.graph.nodes.find(item => item.id === id)!.baselineValue!;
          assert.equal(node.baselineValue, value);
          assert.equal(node.valueSource?.sourceTier, "user_input");
          assert.ok(node.valueSource?.note && prompt.includes(node.valueSource.note));
        }
        assert.deepEqual(next.graph.nodes.filter(node => !targets.has(node.id)), original.graph.nodes.filter(node => !targets.has(node.id)));
        assert.deepEqual(next.graph.edges, original.graph.edges);
        assert.deepEqual(next.scenarios, original.scenarios);
        assert.equal(calculateGraph(next).rootValue, rootValue);
        assert.equal(saved.supervisorPersistenceV2?.finishReceipt?.rootValue, rootValue);
        assert.equal(calls, 1);
        if (live) assert.equal(timings.length, 1);
        const timing = timings[0];
        const backend = timing?.wallMs ?? 0;
        const row = { stage: "edit", ...storage, size, cycle, count, calls, load1m, elapsed: round(elapsed), ack: round(ack),
          untilModel: round(firstCall), model: round(backend), generation: round(timing?.evalDurationMs ?? 0),
          load: round(timing?.loadDurationMs ?? 0), ...(live && { headers: round(headers), timing }),
          postModel: round(elapsed - firstCall - backend), httpRequestBytes: Buffer.byteLength(body),
          httpResponseBytes: bytes(result), wireBytes, promptBytes, selectionBytes, graphBytes: bytes(original.graph),
          contextBytes: bytes(saved.request.conversationContext), eventMs: eventDurations(db.listAgentEvents(activeRun)),
          revision: after.commitGeneration, rootValue, peakRSSKiB: process.resourceUsage().maxRSS };
        results.push(row);

        if (!cycle && count === (singlesOnly ? 1 : 3)) {
          const oversized = JSON.parse(body);
          oversized.input.prompt = "x".repeat(2001);
          const rejected = await runs.POST(new Request(endpoint, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(oversized)
          }));
          assert.equal(rejected.status, 400);
          const stale = await send();
          assert.equal(stale.status, 409);
          assert.equal(calls, 1);
          assert.deepEqual(db.getVdtRevisionHead(vdtId), after);
          results.push({ stage: "invalidRequests", size, oversized: rejected.status, stale: stale.status, additionalCalls: calls - 1 });
        }
        one.priorRunId = activeRun;
        activeRun = undefined;
      }
      for (const one of series) compareReads(db, one);
    } finally {
      timingObserver.mockRestore();
      prototype.readVdtRevision = originalRevision;
      prototype.getAgentRunProgress = originalProgress;
      prototype.getAgentRun = originalRead;
      prototype.updateAgentRun = originalWrite;
      if (activeRun && supervisor.isStructuredModelAgentRunActive(activeRun)) await supervisor.cancelStructuredModelAgentRun(activeRun, true);
      dispose();
    }
  }, 1800_000);
});
