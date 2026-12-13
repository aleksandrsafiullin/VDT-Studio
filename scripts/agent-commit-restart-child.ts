import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { calculateGraph, productionVolumeProject, type VdtProject } from "../packages/vdt-core/src/index";
import type { RevisionCommitCommandV2, VdtDatabase, VdtRevisionHeadV2 } from "../packages/vdt-storage/src/index";
import type { AgentWorkspaceRevisionBase, VdtAgentRunSnapshot } from "../packages/vdt-agent-runtime/src/types";
import { createStorageWriteActor } from "../apps/web/app/api/vdt/storage-write-adapter";
import { createStartTicket, expectedStartRunId, type AgentStartTicket } from "../apps/web/lib/agent-start-ticket";

const phase = process.argv[2]!;
const dataDir = process.env.VDT_DATA_DIR!;
const parent = process.env.TMPDIR!;
const projectId = "restart_test_project";
const vdtId = "restart_test_tree";
const endpoint = "http://localhost:3000/api/agent/runs";
const prompt = "Set Nominal Rate to 240 and Planned Downtime to 30. Recalculate.";
const actor = createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } });
let calls = 0;

function original() {
  const project = structuredClone(productionVolumeProject);
  const rate = project.graph.nodes.find(node => node.id === "nominal_rate")!;
  rate.valueSource = { sourceTier: "user_input", note: "Nominal Rate 220 tonnes/hour" };
  rate.valueStatus = "user_provided_value";
  return project;
}

function verifyGraph(project: VdtProject, edited: boolean) {
  const prior = original();
  const expected = { nominal_rate: 240, planned_downtime: 30 };
  if (!edited) assert.deepEqual(project, prior);
  else {
    const unaffected = (tree: VdtProject) => tree.graph.nodes.filter(node => !Object.hasOwn(expected, node.id));
    assert.deepEqual(unaffected(project), unaffected(prior));
    assert.deepEqual(project.graph.edges, prior.graph.edges);
    assert.deepEqual(project.scenarios, prior.scenarios);
    assert.deepEqual(project.dataSources, prior.dataSources);
    for (const [id, value] of Object.entries(expected)) {
      const node = project.graph.nodes.find(item => item.id === id)!;
      const before = prior.graph.nodes.find(item => item.id === id)!;
      for (const key of ["name", "unit", "formula", "type", "dataMapping", "goalSeek"] as const) {
        assert.deepEqual(node[key], before[key]);
      }
      assert.equal(node.baselineValue, value);
      assert.equal(node.valueSource?.sourceTier, "user_input");
      assert.ok(node.valueSource?.note && prompt.includes(node.valueSource.note));
    }
  }
  assert.equal(calculateGraph(project).rootValue, edited ? 140_544 : 126_720);
}

interface Receipts {
  phase: "before" | "during" | "after" | "unbound";
  ticket: AgentStartTicket;
  initialId: string;
  runId: string;
  conversationId: string;
  expectedRevision: AgentWorkspaceRevisionBase;
  bindingId: string;
}

function startBody(project: VdtProject, bindingId: string, expectedRevision: AgentWorkspaceRevisionBase) {
  return JSON.stringify({
    mode: "continue_project", outcomeSelection: "automatic", executionBindingId: bindingId,
    workspace: { projectId, vdtId, expectedRevision },
    input: { project, prompt, activeScenarioId: project.scenarios[0]!.id, selectedNodeId: project.rootNodeId },
    options: { autoApplyPatches: true, researchMode: "off" }
  });
}

async function write() {
  // Match the route's ESM module instance when launched via tsx from the root.
  const { openVdtDatabase } = await import("../packages/vdt-storage/src/index");
  let receipt: Omit<Receipts, "conversationId" | "phase">;
  let armed = false;
  function checkpoint(): never {
    const record = db.getAgentRun(receipt.runId);
    assert.ok(record?.conversationId);
    process.send!({ ...receipt, phase, pid: process.pid, calls, conversationId: record.conversationId });
    // The parent terminates this fork at the actual synchronous boundary.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 45_000);
    throw new Error("The parent failed to terminate the writer.");
  }
  const db = openVdtDatabase(parent, {
    dataDir, revisionLeaseMs: 0,
    faultInjector(point) {
      if (armed && phase === "during" && point === "after_final_published") checkpoint();
    }
  });
  globalThis.fetch = async url => {
    calls++;
    assert.equal(calls, 1);
    assert.match(String(url), /^http:\/\/(?:localhost|127\.0\.0\.1):11434\/api\/chat$/);
    if (phase === "before") checkpoint();
    return Response.json({ done: true, message: { content: JSON.stringify({ report: [240, 30] }) } });
  };
  const route = await import("../apps/web/app/api/agent/runs/route");
  const runtime = await import("../apps/web/app/api/agent/runs/runtime");
  const supervisor = await import("../apps/web/app/api/agent/runs/supervisor-runtime");
  const { createLocalModelAgentBinding } = await import("../apps/web/app/api/agent/runs/local-model-bindings");
  const binding = createLocalModelAgentBinding("ollama", "restart-test", supervisor.currentModelAgentToolCatalogHash(), false);
  runtime.agentExecutionBindingRegistry.register(binding);
  const project = original();
  db.createProject({ id: projectId, name: project.name });
  const state = db.getProjectRuntimeState(projectId)!;
  assert.equal(state.runtimeGeneration, "v1");
  const { head } = db.createVdtWithInitialSnapshot({
    actor, project,
    command: {
      schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId, idempotencyKey: randomUUID(),
      expectedRuntimeGeneration: state.runtimeGeneration, expectedGenerationVersion: state.generationVersion,
      vdt: { requestedVdtId: vdtId, name: project.name, rootKpi: "Production Volume", unit: "tonnes/month",
        timePeriod: "month", status: "draft", metadata: null },
      revisionIntent: { source: "user", summary: null, validation: null, calculation: null }
    }
  });
  assert.equal(head.commitGeneration, 1);
  assert.ok(head.activeRevisionId);
  const expectedRevision = {
    expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
    expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: state.runtimeGeneration,
    expectedGenerationVersion: state.generationVersion
  };
  const body = startBody(project, binding.bindingId, expectedRevision);
  const ticket = await createStartTicket(body);
  receipt = { ticket, runId: await expectedStartRunId(ticket.id), initialId: head.activeRevisionId,
    expectedRevision, bindingId: binding.bindingId };
  // Only the disposable process is instrumented. During the mid-write case,
  // use the storage connection with the built-in crash point on this profile.
  const prototype = Object.getPrototypeOf(db) as VdtDatabase;
  const commit = prototype.commitVdtRevision;
  prototype.commitVdtRevision = function (this: VdtDatabase, input, options) {
    assert.equal(this.databasePath, db.databasePath);
    assert.equal(input.vdtId, vdtId);
    assert.equal(input.command.intent.source, "agent");
    const result = commit.call(phase === "during" ? db : this, input, options);
    if (phase === "after" || phase === "unbound") checkpoint();
    return result;
  };
  armed = true;
  const result = await route.POST(new Request(endpoint, {
    method: "POST", body, headers: { "Content-Type": "application/json", "x-vdt-start-id": ticket.id }
  }));
  assert.equal(result.status, 200, await result.text());
  while (supervisor.isStructuredModelAgentRunActive(receipt.runId)) await wait(10);
  const run = runtime.agentRuntime.store.getState(receipt.runId);
  throw new Error("Commit boundary not reached: " + JSON.stringify({ calls, status: run.status, error: run.error?.code }));
}

function checkDurableLink(db: VdtDatabase, stopped: Receipts, head: VdtRevisionHeadV2) {
  const internalState = db.getAgentRun(stopped.runId)!.internalState!;
  const replay = internalState.__vdtStorageReplayStateV1 as {
    proposals: { proposalStorageId: string; command: RevisionCommitCommandV2 }[];
  };
  assert.equal(replay.proposals.length, 1);
  const { proposalStorageId, command } = replay.proposals[0]!;
  const proposal = db.getMutationProposal(proposalStorageId)!;
  assert.equal(proposal.runId, stopped.runId);
  assert.equal(proposal.baseRevisionId, stopped.initialId);
  const sql = new DatabaseSync(db.databasePath, { readOnly: true });
  try {
    const attempts = sql.prepare(`
      SELECT revision_id, payload_content_hash FROM revision_commit_attempts
      WHERE project_id = ? AND vdt_id = ? AND idempotency_key = ? AND expected_active_revision_id = ?
        AND operation = 'revision.commit' AND state = 'completed'
    `).all(projectId, vdtId, command.idempotencyKey, stopped.initialId);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]!.revision_id, head.activeRevisionId);
    assert.equal(attempts[0]!.payload_content_hash, head.activeContentIdentity!.hash);
  } finally {
    sql.close();
  }
  if (stopped.phase === "unbound") {
    // Keep the entire committed graph and original proposal intact. Only break
    // the command link before any runtime or public snapshot has been loaded.
    command.idempotencyKey = "unrelated-" + randomUUID();
    db.updateAgentRun(stopped.runId, { internalState });
  }
}

function checkPublicReceipt(snapshot: VdtAgentRunSnapshot, stopped: Receipts, head: VdtRevisionHeadV2) {
  assert.equal(snapshot.runId, stopped.runId);
  assert.equal(snapshot.status, "recovery_required");
  assert.equal(snapshot.finishOutcome, undefined);
  const confirmed = snapshot.workspaceRevision;
  if (stopped.phase === "unbound") {
    assert.equal(confirmed, undefined);
  } else if (stopped.phase !== "before" || confirmed) {
    assert.deepEqual(confirmed?.head, head);
    const project = snapshot.project ?? snapshot.draftProject;
    assert.ok(project);
    verifyGraph(project, stopped.phase !== "before");
  }
}

async function discoverWithoutTicket(stopped: Receipts, head: VdtRevisionHeadV2) {
  const recovery = await import("../apps/web/app/api/agent/runs/recovery/route");
  const discover = async (runId?: string) => {
    const response = await recovery.POST(new Request("http://localhost/api/agent/runs/recovery", {
      method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ projectId, vdtId, conversationId: stopped.conversationId, runId })
    }));
    assert.equal(response.status, 200);
    return response.json();
  };
  // No request hash or start ID is sent. Pick only an explicit run from
  // scoped history, never infer the command by proximity or time.
  const { starts } = await discover();
  assert.equal(starts.length, 1);
  assert.deepEqual(Object.keys(starts[0]).sort(), ["conversationId", "createdAt", "runId", "status"]);
  assert.equal(starts[0].conversationId, stopped.conversationId);
  assert.equal(starts[0].runId, stopped.runId);
  const found = await discover(starts[0].runId);
  assert.ok(found.snapshot, "The exited owner should permit read-only snapshot recovery.");
  checkPublicReceipt(found.snapshot, stopped, head);
}

async function read(stopped: Receipts) {
  const { openVdtDatabase } = await import("../packages/vdt-storage/src/index");
  globalThis.fetch = async () => { calls++; throw new Error("No model may be contacted during recovery."); };
  const db = openVdtDatabase(parent, { dataDir });
  try {
    const state = db.getProjectRuntimeState(projectId)!;
    assert.equal(state.runtimeGeneration, "v1");
    const prior = db.getVdtRevision(stopped.initialId)!;
    assert.equal(prior.vdtId, vdtId);
    assert.equal(prior.revisionNo, 1);
    const project = db.readVdtRevision(prior);
    verifyGraph(project, false);
    const edited = stopped.phase !== "before";
    const check = () => {
      const head = db.getVdtRevisionHead(vdtId)!;
      assert.equal(head.pendingRevisionId, null);
      assert.equal(head.commitGeneration, edited ? 2 : 1);
      const history = db.listVdtRevisions(vdtId);
      assert.equal(history.length, head.commitGeneration);
      const active = db.getVdtRevision(head.activeRevisionId!)!;
      assert.equal(active.source, edited ? "agent" : "user");
      const current = db.readVdtRevision(active);
      verifyGraph(current, edited);
      assert.equal(db.listAgentRuns(projectId).length, 1);
      const run = db.getAgentRun(stopped.runId)!;
      assert.equal(run.projectId, projectId);
      assert.equal(run.vdtId, vdtId);
      assert.equal(run.conversationId, stopped.conversationId);
      return { head, rootValue: calculateGraph(current).rootValue };
    };
    const beforeRead = check();
    if (edited) checkDurableLink(db, stopped, beforeRead.head);
    await discoverWithoutTicket(stopped, beforeRead.head);
    assert.deepEqual(check(), beforeRead);
    const route = await import("../apps/web/app/api/agent/runs/route");
    const result = await route.GET(new Request(endpoint, { headers: {
      "x-vdt-start-id": stopped.ticket.id, "x-vdt-start-hash": stopped.ticket.hash
    } }));
    const receipt = await result.json();
    assert.equal(result.status, 200, JSON.stringify(receipt.error));
    assert.equal(receipt.runId, stopped.runId);
    checkPublicReceipt(receipt.snapshot, stopped, beforeRead.head);
    const send = (body: string) => route.POST(new Request(endpoint, {
      method: "POST", body, headers: { "Content-Type": "application/json", "x-vdt-start-id": stopped.ticket.id }
    }));
    const body = startBody(original(), stopped.bindingId, stopped.expectedRevision);
    const duplicate = await send(body);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).runId, stopped.runId);
    const changed = await send(body.replace("to 240", "to 250"));
    assert.equal(changed.status, 409);
    assert.deepEqual(receipt.snapshot.request.workspace.expectedRevision, stopped.expectedRevision);
    if (edited) {
      // A late editor still carrying the original generation cannot replace
      // the recovered batch, even with a fresh idempotency key.
      const expected = receipt.snapshot.request.workspace.expectedRevision;
      assert.equal(expected.expectedActiveRevisionId, stopped.initialId);
      assert.throws(() => db.commitVdtRevision({
        actor, projectId, vdtId, project,
        command: {
          schemaVersion: "revision_commit.v2", ...expected, idempotencyKey: randomUUID(),
          intent: { source: "user", summary: null, validation: null, calculation: null }
        }
      }), { code: "REVISION_CONFLICT" });
    }
    assert.deepEqual(check(), beforeRead);
    process.send!({ phase, pid: process.pid, calls, initialId: stopped.initialId, runId: stopped.runId,
      generation: beforeRead.head.commitGeneration, rootValue: beforeRead.rootValue,
      status: receipt.snapshot.status, reportedGeneration: receipt.snapshot.workspaceRevision?.head.commitGeneration });
  } finally {
    db.close();
  }
}

async function main() {
  assert.ok(process.send && parent && /^agent-commit-restart-[\w-]{6}$/.test(basename(parent)));
  assert.equal(dataDir, join(parent, "profile"));
  assert.ok(["before", "during", "after", "unbound", "read"].includes(phase));
  if (phase === "read") await read(JSON.parse(process.argv[3]!));
  else await write();
}

void main().catch(error => { console.error(error); process.exitCode = 1; });
