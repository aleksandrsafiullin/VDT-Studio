// The same-run NSIS job stages this file outside the installation. It uses
// only a disposable local user's profile and explicitly synthetic executables.
// No Windows user session, credentials or package trust settings are changed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { prompt } from "./windows-provider-fixture.mjs";

const sha = text => createHash("sha256").update(text).digest("hex");
const host = "127.0.0.1:37541";
const runs = "/api/agent/runs";
const warm = "/api/agent/bindings/warm";
const models = { codex: "gpt-5.4", claude: "claude-haiku-5-5" };

export function initialTree() {
  const dates = { createdAt: "2026-06-01T00:00:00.000Z", updatedAt: "2026-06-01T00:00:00.000Z" };
  const common = { ...dates, status: "accepted", aiGenerated: false, unit: "units/month" };
  const names = { north: "North Volume", east: "East Volume", west: "West Volume", reserve: "Reserve" };
  const ids = Object.keys(names);
  const nodes = [{ ...common, id: "volume", type: "root_kpi", name: "Volume", formula: ids.join(" + ") },
    ...ids.map((id, i) => ({ ...common, id, name: names[id], type: "input", baselineValue: (i + 1) * 10,
      valueStatus: "user_provided_value", valueSource: { sourceTier: "user_input", note: "Synthetic fixture" } }))];
  const edges = ids.map(id => ({ id: "edge_" + id, sourceNodeId: "volume", targetNodeId: id, relation: "additive_component", aiGenerated: false }));
  return { ...dates, id: "qa_volume", name: "Volume", rootNodeId: "volume", graph: { nodes, edges },
    scenarios: [{ ...dates, id: "base", name: "Baseline", isMain: true, overrides: [] }],
    dataSources: [], versions: [], aiSettings: { defaultProviderId: "local_runner" } };
}

export function verifyEdit(snapshot, saved, agent) {
  const before = initialTree();
  const after = saved.activeProject;
  assert.equal(snapshot.status, "succeeded");
  assert.equal(snapshot.executionSummary.backendId, agent + "_subscription");
  assert.equal(snapshot.executionSummary.modelId, models[agent]);
  assert.equal(snapshot.finishOutcome.state, "final_persisted");
  assert.equal(snapshot.finishOutcome.rootValue, 646);
  assert.equal(snapshot.appliedMutationHistory.length, 1);
  assert.deepEqual(snapshot.workspaceRevision.head, saved.head);
  assert.equal(saved.revisions.length, 2);
  assert.equal(saved.head.commitGeneration, 2);
  assert.equal(after.graph.nodes.length, 5);
  assert.deepEqual(after.graph.nodes[0], before.graph.nodes[0]);
  assert.deepEqual(after.graph.nodes[4], before.graph.nodes[4]);
  assert.deepEqual(after.graph.edges, before.graph.edges);
  assert.deepEqual(after.scenarios, before.scenarios);
  for (const i of [1, 2, 3]) {
    const node = after.graph.nodes[i];
    for (const key of ["id", "unit", "name", "type", "formula"]) assert.equal(node[key], before.graph.nodes[i][key]);
    assert.equal(node.baselineValue, 101 * i);
    assert.equal(node.valueSource.sourceTier, "user_input");
    assert.ok(node.valueSource.note?.includes(String(node.baselineValue)) && prompt.includes(node.valueSource.note));
  }
}

export async function exerciseChat(api, agent, report) {
  report.phase = "discovery";
  const { bindings } = await api(runs);
  const modelId = models[agent];
  const providerId = agent + "_subscription";
  const bindingId = agent + "_session_canary_model_" + sha(modelId);
  const binding = bindings.find(b => b.bindingId === bindingId);
  assert.equal(binding?.executionProfile, "external_cli_agent");
  assert.equal(binding.backendId, providerId);
  assert.equal(binding.modelId, modelId);
  const expectedExecution = { mode: "cli_subscription", providerId, modelId, profileVersion: 1, modelRevision: null };
  for (const [key, value] of Object.entries(expectedExecution)) assert.equal(binding.admission[key], value);
  report.phase = "prestart";
  const startup = await api(warm, { bindingId }, agent === "codex" ? [200, 409] : [200]);
  report.prestarted = startup.ok;
  assert.equal(typeof report.prestarted, "boolean");
  report.phase = "create-tree";
  const projectId = "project_" + agent, vdtId = "tree_" + agent;
  const tree = "/api/vdt/vdts/" + vdtId;
  const { summary: { runtimeState } } = await api("/api/vdt/projects", { id: projectId, name: "Fixture " + agent }, [201]);
  const { runtimeGeneration, generationVersion } = runtimeState;
  await api("/api/vdt/projects/" + projectId + "/vdts", {
    schemaVersion: "create_vdt_with_initial_http_request.v1", idempotencyKey: "seed_" + agent,
    expectedRuntime: { schemaVersion: "project_runtime_cas.v1", runtimeGeneration, generationVersion },
    vdt: { requestedVdtId: vdtId, name: "Volume", rootKpi: "Volume", unit: "units/month", timePeriod: "June 2026", status: "draft", metadata: null },
    project: initialTree()
  }, [201]);
  const initial = await api(tree);
  assert.deepEqual(initial.activeProject, initialTree());
  assert.equal(initial.revisions.length, 1);
  const { head, runtimeState: state } = initial;
  report.phase = "submit";
  const body = { mode: "continue_project", outcomeSelection: "automatic", executionBindingId: bindingId, expectedExecution,
    workspace: { projectId, vdtId, expectedRevision: {
      expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
      expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: state.runtimeGeneration,
      expectedGenerationVersion: state.generationVersion
    } },
    input: { project: initial.activeProject, prompt, activeScenarioId: "base", selectedNodeId: "volume",
      rootKpi: "Volume", unit: "units/month", timePeriod: "June 2026" },
    options: { autoApplyPatches: true, researchMode: "off" } };
  const ticket = randomUUID();
  const headers = { "x-vdt-start-id": ticket, "x-vdt-start-hash": sha(ticket + "\n" + JSON.stringify(body)) };
  const { runId, snapshot } = await api(runs, body, [200], headers);
  assert.equal(runId, "start_" + sha("vdt-agent-start-v1:" + ticket).slice(0, 32));
  report.phase = "turn";
  let current = snapshot;
  const deadline = Date.now() + 45_000;
  while (["queued", "running"].includes(current.status)) {
    assert.ok(Date.now() < deadline);
    await pause(200);
    current = (await api(runs + "/" + runId)).snapshot;
  }
  assert.equal(current.runId, runId);
  report.phase = "persistence";
  verifyEdit(current, await api(tree), agent);
  report.phase = "replay";
  assert.equal((await api(runs, body, [200], headers)).runId, runId);
  verifyEdit(current, await api(tree), agent);
  assert.equal((await api(warm, { bindingId: null })).ok, true);
  Object.assign(report, { phase: "completed", rootValue: 646, reserve: 40, revisions: 2, replayIdempotent: true });
  return { runId, tree };
}

function send(port, pathname, cookie, body, headers) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = request({ hostname: "127.0.0.1", port, path: pathname, method: data ? "POST" : "GET",
      signal: AbortSignal.timeout(30_000), headers: { Host: host, Origin: "http://" + host, "Sec-Fetch-Site": "same-origin",
        ...(cookie && { Cookie: cookie }), ...headers,
        ...(data && { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }) }
    }, response => {
      const chunks = [];
      let size = 0;
      response.on("data", chunk => {
        if ((size += chunk.length) > 2 * 1024 * 1024) response.destroy(new Error("Oversize response."));
        else chunks.push(chunk);
      });
      response.on("error", reject);
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end(data);
  });
}

async function withHost(installed, env, test) {
  const child = spawn(process.execPath, [path.join(installed, "windows-runtime.cjs"), "web"], {
    env, cwd: path.join(installed, "web/apps/web"), stdio: ["pipe", "pipe", "ignore"], windowsHide: true
  });
  const closed = new Promise(resolve => child.once("close", resolve));
  const stop = () => child.kill();
  child.on("error", stop);
  child.stdin.on("error", stop);
  const deadline = setTimeout(stop, 180_000);
  const lines = createInterface({ input: child.stdout });
  try {
    child.stdin.write("start\n");
    const frame = JSON.parse((await lines[Symbol.asyncIterator]().next()).value);
    const { backendPort: port, bootstrap } = frame;
    assert.ok(Number.isSafeInteger(port) && port >= 1024 && port <= 65535 && port !== 37541);
    assert.match(bootstrap, /^[a-f0-9]{64}$/);
    const shell = path.join(env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
    const owner = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -LocalPort " + port + ").OwningProcess"
    ], { encoding: "utf8", timeout: 15_000, windowsHide: true });
    assert.equal(owner.trim(), String(child.pid));
    const start = "/__vdt_start/" + bootstrap;
    assert.equal((await send(port, runs)).status, 403);
    const first = await send(port, start);
    assert.equal(first.status, 303);
    const value = first.headers["set-cookie"]?.[0];
    assert.match(value, /^vdt_desktop_session=[a-f0-9]{64}; HttpOnly; SameSite=Strict; Path=\/$/);
    assert.equal((await send(port, start)).status, 403);
    const cookie = value.split(";")[0];
    await test(async (route, body, statuses = [200], headers) => {
      assert.equal(child.exitCode, null);
      const result = await send(port, route, cookie, body, headers);
      assert.ok(statuses.includes(result.status));
      return JSON.parse(result.text);
    });
  } finally {
    lines.close();
    clearTimeout(deadline);
    const timer = setTimeout(stop, 10_000);
    child.stdin.end();
    try { assert.equal(await closed, 0); }
    finally { clearTimeout(timer); }
  }
}

async function main(installed, work, commit, report) {
  assert.ok(process.platform === "win32" && process.arch === "x64");
  assert.match(work, /^C:\\vdtins[0-9a-f]{10}\\private$/i);
  assert.equal(installed, path.join(work, "application"));
  assert.equal(process.execPath.toLowerCase(), path.join(installed, "runtime/node.exe").toLowerCase());
  const home = path.join(work, "fixture-home");
  const profile = path.join(work, "fixture-projects");
  const bin = path.join(work, "fixture-bin");
  const tmp = path.join(work, "fixture-tmp");
  for (const name of [home, tmp, path.join(home, ".codex"), path.join(home, ".claude")]) mkdirSync(name);
  writeFileSync(path.join(home, ".codex/auth.json"), "{}", { flag: "wx" });
  for (const name of ["codex", "claude"]) assert.ok(readFileSync(path.join(bin, name + ".exe")).length);
  const { SystemRoot, WINDIR, ComSpec } = process.env;
  const env = { SystemRoot, WINDIR, ComSpec, PATH: bin, PATHEXT: ".EXE", USERPROFILE: home, HOME: home, TMP: tmp, TEMP: tmp,
    APPDATA: path.join(home, "AppData/Roaming"), LOCALAPPDATA: path.join(home, "AppData/Local"),
    NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", VDT_APP_MODE: "desktop", VDT_DATA_DIR: profile,
    VDT_WINDOWS_STORAGE_RUNTIME_DIR: path.join(installed, "runtime"), VDT_BUNDLED_SKILLS_DIR: path.join(installed, "sidecars/vdt-agent-skills")
  };
  const records = {};
  report.phase = "installed-host";
  await withHost(installed, env, async api => {
    const info = await api("/api/support/build");
    assert.equal(info.commit, commit);
    assert.equal(info.dirty, false);
    assert.deepEqual((await api("/api/vdt/projects")).projects, []);
    for (const agent of ["claude", "codex"]) records[agent] = await exerciseChat(api, agent, report[agent] = {});
  });
  report.phase = "reopen";
  await withHost(installed, env, async api => {
    for (const [agent, { runId, tree }] of Object.entries(records)) {
      const { snapshot } = await api(runs + "/" + runId);
      assert.equal(snapshot.runId, runId);
      verifyEdit(snapshot, await api(tree), agent);
      report[agent].reopened = true;
    }
  });
  report.phase = "completed";
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = { phase: "profile", synthetic: true, liveInference: false, uiCovered: false };
  try { await main(process.argv[2], process.argv[3], process.argv[4], report); }
  catch { process.exitCode = 1; }
  console.log(JSON.stringify(report));
}
