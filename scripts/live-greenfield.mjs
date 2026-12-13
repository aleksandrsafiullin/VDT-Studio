// Real CLI sessions. No user data, prior graph, grading hints or operator assistance.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { rateReply } from "./live-greenfield-answer.mjs";

const [cli, output, ...filter] = process.argv.slice(2);
assert(["claude", "codex"].includes(cli));
assert([undefined, "true", "false"].includes(process.env.VDT_GREENFIELD_REVIEW));
const reviewComplexChanges = process.env.VDT_GREENFIELD_REVIEW === "true";
assert(/^\/Volumes\/Corsair-SSD\/VDT-Studio-QA\/vdt-greenfield\.[a-zA-Z0-9]{8}$/.test(process.env.TMPDIR));
assert.equal(process.cwd(), join(process.env.TMPDIR, "host"));
assert.equal(process.env.VDT_DATA_DIR, join(process.env.TMPDIR, "test-data"));
const load = path => import(new URL("../" + path + ".ts", import.meta.url));
const routes = "apps/web/app/api/";
const runs = await load(routes + "agent/runs/route");
const currentRun = await load(routes + "agent/runs/[runId]/route");
const messages = await load(routes + "agent/runs/[runId]/messages/route");
const warm = await load(routes + "agent/bindings/warm/route");
const runtime = await load(routes + "agent/runs/runtime");
const supervisor = await load(routes + "agent/runs/supervisor-runtime");
const stored = await load(routes + "vdt/vdts/[vdtId]/route");
const { createStorageWriteActor } = await load(routes + "vdt/storage-write-adapter");
const { openVdtDatabase } = await load("packages/vdt-storage/src/index");
const { VdtBuilderSession } = await load("packages/vdt-core/src/index");
const { containsSecret, redactSensitiveText } = await load("packages/vdt-agent-runtime/src/metrics-only");

const bindingId = cli + "_session_canary";
const base = "http://localhost:3000/api/agent/";
const post = (path, body) => new Request(base + path, {
  method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify(body)
});
const select = bindingId => warm.POST(post("bindings/warm", { bindingId }));
const catalog = await (await runs.GET(new Request(base + "runs", { headers: { "x-vdt-skip-packaged-cursor-discovery": "1" } }))).json();
assert(catalog.bindings.some(b => b.bindingId === bindingId), "Requested CLI binding unavailable");
const binding = runtime.agentExecutionBindingRegistry.resolve(bindingId);
const environment = { bindingId, model: binding.modelId, effort: binding.reasoningEffort ?? "default", node: process.version,
  adapter: binding.capability.engineAdapterId, cliVersion: binding.capability.cli.version, profile: binding.capability.executionProfile };
const suite = process.env.VDT_GREENFIELD_SUITE ?? "base";
assert(["base", "extended", "dialogue"].includes(suite));
const suffix = suite === "base" ? "" : "." + suite;
const { cases } = JSON.parse(readFileSync(new URL("../eval/agent-autonomy/greenfield-requests" + suffix + ".v1.json", import.meta.url)));
assert(filter.every(id => cases.some(c => c.id === id)));
const stops = new Set(["succeeded", "failed", "cancelled", "needs_user_input", "waiting_approval", "recovery_required", "failed_retryable"]);
const clean = value => redactSensitiveText(value).slice(0, 1000);

async function capture({ id, setup, prompt, reply }, index) {
  const projectId = "synthetic_project_" + index, vdtId = "synthetic_tree_" + index, conversationId = "synthetic_chat_" + index;
  const { rootKpi, industry, timePeriod, unit } = setup;
  const builder = new VdtBuilderSession();
  builder.createDraft({ projectTitle: rootKpi, rootKpi, industry, unit, timePeriod });
  const project = builder.getProject();
  assert.equal(project.graph.nodes.length, 1);
  assert(!project.graph.nodes[0].formula && project.graph.edges.length === 0);
  const result = { id, suite, environment, started: new Date().toISOString(), initial: project };
  let db, runId;
  console.log(id, "starting", result.started);
  try {
    db = openVdtDatabase(process.cwd(), { dataDir: process.env.VDT_DATA_DIR });
    db.createProject({ id: projectId, name: rootKpi, industry });
    const generation = db.getProjectRuntimeState(projectId);
    db.createVdtWithInitialSnapshot({
      actor: createStorageWriteActor(projectId),
      command: { schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
        expectedRuntimeGeneration: generation.runtimeGeneration, expectedGenerationVersion: generation.generationVersion,
        idempotencyKey: "greenfield-initial-" + index,
        vdt: { requestedVdtId: vdtId, name: rootKpi, rootKpi, unit, timePeriod, status: "draft", metadata: null },
        revisionIntent: { source: "user", summary: "Initial VDT snapshot", validation: null, calculation: null } },
      project
    });
    db.createConversation({ id: conversationId, projectId, vdtId });
    const head = db.getVdtRevisionHead(vdtId);
    const authority = db.getProjectRuntimeState(projectId);
    // A new tree in Studio starts with a single empty root and uses continue_project.
    const request = { executionBindingId: bindingId, conversationId, mode: "continue_project", outcomeSelection: "automatic",
      workspace: { projectId, vdtId, projectName: rootKpi, industry, expectedRevision: {
        expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: authority.runtimeGeneration,
        expectedGenerationVersion: authority.generationVersion } },
      input: { rootKpi, industry, unit, timePeriod, levelOfDetail: "medium", project, prompt,
        activeScenarioId: project.scenarios.find(scenario => scenario.isMain)?.id ?? null },
      options: { autoApplyPatches: true, continueWithAssumptions: false, maxSteps: 40, researchMode: "off", reviewComplexChanges } };
    result.options = request.options;
    result.activeScenarioId = request.input.activeScenarioId;
    result.prompt = prompt;
    const start = Date.now();
    const elapsed = () => Date.now() - start;
    const response = await runs.POST(post("runs", request));
    const body = await response.json();
    result.http = response.status;
    result.ackMs = elapsed();
    if (!response.ok) {
      result.error = body.error?.code ?? body.code ?? "START_FAILED";
      result.status = "start_failed";
      return;
    }
    runId = body.runId;
    result.runId = runId;
    const read = () => runtime.agentRuntime.store.getState(runId);
    while (!stops.has(read().status) && elapsed() < 300000) await sleep(100);
    if (reply && read().status === "needs_user_input") {
      const pending = read();
      const current = db.getVdtRevisionHead(vdtId);
      const questions = pending.pendingQuestions ?? [];
      const pause = result.beforeAnswer = {
        status: pending.status, questions: questions.map(q => q.question), ms: elapsed(),
        revision: current.activeRevisionId, revisions: current.commitGeneration - head.commitGeneration,
        reported: !!pending.finalReport, receipt: !!pending.supervisorPersistenceV2?.finishReceipt
      };
      const answer = rateReply(questions, reply);
      if (answer && pause.revisions === 0 && !pause.reported && !pause.receipt) {
        const response = await messages.POST(post("runs/" + runId + "/messages", answer), { params: Promise.resolve({ runId }) });
        result.reply = { http: response.status, body: answer.structuredAnswers[0], ms: elapsed() };
        if (!response.ok) result.reply.error = (await response.json()).error?.code ?? "ANSWER_FAILED";
        else while (!stops.has(read().status) && elapsed() < 300000) await sleep(100);
      }
    }
    const state = read();
    result.endMs = elapsed();
    result.status = stops.has(state.status) ? state.status : "timeout";
    result.outcome = state.request.outcome;
    result.reviewRequested = state.request.options?.reviewComplexChanges === true;
    result.treeReview = state.treeReview?.status;
    result.error = state.error?.code ?? state.retryableError?.code;
    result.events = state.events.map(({ type, metadata, timestamp, message, title }) => ({
      type, ms: Date.parse(timestamp) - start, tool: metadata?.toolName, code: metadata?.resultCode ?? metadata?.code,
      ...(type === "error" || metadata?.review || /review|diagnostic|проверк/i.test(title + " " + type + " " + metadata?.code)
        ? { title: clean(title), description: clean(message), verdict: metadata?.review, elapsedMs: metadata?.elapsedMs } : {})
    }));
    result.messages = state.chatMessages.map(({ role, kind, text, questions, answers, createdAt }) => ({
      role, kind, text, questions: questions?.map(q => q.question), answers, ms: Date.parse(createdAt) - start
    }));
    result.selectedSkills = state.selectedSkills?.map(({ id, version, contentHash }) => ({ id, version, contentHash }));
    result.skillOutcome = state.request.skillResolution?.outcome;
    result.questions = state.pendingQuestions?.map(q => q.question);
    result.finalReport = state.finalReport;
    const responseRun = await currentRun.GET(new Request(base + "runs/" + runId), { params: Promise.resolve({ runId }) });
    const { snapshot } = await responseRun.json();
    result.publicRun = { http: responseRun.status, status: snapshot?.status,
      finishState: snapshot?.executionSummary?.finishState, finishOutcome: snapshot?.finishOutcome?.outcome,
      hasFinishOutcome: !!snapshot?.finishOutcome, activeRevisionId: snapshot?.workspaceRevision?.head?.activeRevisionId };
    if (!["succeeded", "failed", "cancelled", "recovery_required"].includes(state.status))
      await supervisor.cancelStructuredModelAgentRun(runId, true);
    for (let i = 0; i < 200 && supervisor.isStructuredModelAgentRunActive(runId); i++) await sleep(25);
    assert(!supervisor.isStructuredModelAgentRunActive(runId));
    db.close();
    db = undefined;
    const persisted = runtime.agentRuntime.store.reloadPersistedRun(runId);
    result.replyPersisted = !!result.reply && persisted.chatMessages.some(message =>
      message.role === "user" && message.kind === "answer"
      && message.answers?.some(answer => isDeepStrictEqual(answer, result.reply.body)));
    const receipt = persisted.supervisorPersistenceV2?.finishReceipt;
    if (receipt) result.receipt = { state: receipt.state, outcome: receipt.outcome, rootValue: receipt.rootValue, verifiedAt: receipt.verifiedAt };
    const reopened = await stored.GET(new Request("http://localhost:3000/api/vdt/vdts/" + vdtId), { params: Promise.resolve({ vdtId }) });
    assert.equal(reopened.status, 200);
    const saved = await reopened.json();
    result.revisions = saved.head.commitGeneration - head.commitGeneration;
    result.initialRevision = head.activeRevisionId;
    result.savedRevision = saved.head.activeRevisionId;
    result.writes = saved.revisions.filter(row => row.id !== head.activeRevisionId)
      .map(row => ({ revision: row.revisionNo, source: row.source, ms: Date.parse(row.createdAt) - start }));
    result.saved = saved.activeProject;
    result.reloadedStatus = persisted.status;
    result.reportPersisted = !!result.finalReport && persisted.finalReport === result.finalReport;
  } catch (error) {
    result.failure = { code: error.code ?? error.name, message: clean(error.message) };
  } finally {
    if (runId && supervisor.isStructuredModelAgentRunActive(runId)) await supervisor.cancelStructuredModelAgentRun(runId, true);
    db?.close();
    const data = JSON.stringify(result, null, 2);
    assert(!containsSecret(data), "Sensitive output withheld");
    writeFileSync(join(output, id + ".json"), data + "\n", { flag: "wx", mode: 0o600 });
    console.log(id, result.status, result.error, result.failure?.code, result.endMs, result.revisions);
  }
}

try {
  assert.equal((await select(bindingId)).status, 200);
  for (const [index, entry] of cases.entries()) {
    if (!filter.length || filter.includes(entry.id)) await capture(entry, index);
  }
} finally {
  await select(null);
}
