import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const model = "qwen3:0.6b";
const digest = "7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435";
const check = valid => { if (!valid) throw new Error("Connection evidence missing or invalid."); };

export async function checkPull(lines) {
  const layers = new Map();
  let bytes = 0;
  let pulled = false;
  for await (const line of lines) {
    bytes += Buffer.byteLength(line);
    check(bytes <= 4 * 1024 * 1024 && !pulled);
    const progress = JSON.parse(line);
    check(!progress.error);
    if (progress.total !== undefined) {
      check(typeof progress.digest === "string" && Number.isSafeInteger(progress.total) && progress.total > 0);
      layers.set(progress.digest, progress.total);
      check(layers.size <= 5 && [...layers.values()].reduce((a, b) => a + b, 0) <= 522_653_767);
    }
    pulled = progress.status === "success";
  }
  check(pulled);
}

async function pullModel() {
  const response = await fetch("http://127.0.0.1:11434/api/pull", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, stream: true }),
    signal: AbortSignal.timeout(360_000), redirect: "error"
  });
  check(response.ok);
  const input = Readable.fromWeb(response.body);
  const lines = createInterface({ input });
  try { await checkPull(lines); }
  finally { lines.close(); input.destroy(); }
}

async function localState(endpoint) {
  const response = await fetch("http://127.0.0.1:11434/api/" + endpoint, {
    signal: AbortSignal.timeout(5_000), redirect: "error"
  });
  check(response.ok);
  return response.json();
}

export function verifyModel(state) {
  check(Array.isArray(state?.models) && state.models.length === 1
    && state.models[0]?.name === model && state.models[0].digest === digest);
}

export function verifyCompletion(payload) {
  const run = payload?.run;
  const exact = value => value?.ok === true && Object.keys(value).length === 1;
  check(payload?.ok === true && run?.backendId === "ollama" && run.taskType === "generate_tree"
    && run.schemaId === "connection-test-v1" && run.status === "succeeded" && run.schemaValid === true
    && !run.repaired && !run.repairAttempted && !run.repairSucceeded
    && Number.isSafeInteger(run.outputBytes) && run.outputBytes > 0
    && Number.isSafeInteger(run.latencyMs) && run.latencyMs >= 0
    && exact(run.output) && exact(payload.output));
  return { schemaId: run.schemaId, schemaValid: true, latencyMs: run.latencyMs, outputBytes: run.outputBytes };
}

export function checkedResponse(frame, requestId) {
  check(frame?.protocolVersion === 1 && frame.type === "response" && frame.requestId === requestId
    && frame.ok === true && frame.payload?.ok === true);
  return frame.payload;
}

// Both subscription adapters can fall back to a paid connection test when
// auth status is ambiguous. Only exercise the missing-CLI path on this host.
export async function checkCli(agentId, env, request) {
  const extensions = ["", ".exe", ".cmd", ...(env.PATHEXT ?? ".COM;.BAT").split(";").map(item => item.trim().toLowerCase())];
  const directories = env.PATH.split(";");
  if (agentId === "claude" && env.USERPROFILE) directories.push(join(env.USERPROFILE, ".local", "bin"));
  if (directories.some(dir => dir && extensions.some(ext => existsSync(resolve(dir, agentId + ext))))) {
    return "present_probe_skipped";
  }
  const { agents } = await request("detect_clis", { agentId, excludeCursor: true });
  check(Array.isArray(agents) && agents.length === 1 && agents[0]?.id === agentId
    && agents[0].backendId === agentId + "_subscription"
    && agents[0].installed === false && agents[0].status === "not_installed");
  return "not_installed";
}

async function probeInstalledSidecar(installed, report) {
  const env = {};
  for (const key of ["PATH", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
    "SystemRoot", "ComSpec", "WINDIR", "VDT_DATA_DIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.VDT_BUNDLED_SKILLS_DIR = join(installed, "sidecars/vdt-agent-skills");
  env.VDT_HARNESS_CONFIG = join(env.VDT_DATA_DIR, "harnesses.json");
  const child = spawn(process.execPath, [join(installed, "windows-runtime.cjs"), "sidecar"], {
    env, cwd: join(installed, "web/apps/web"), stdio: ["pipe", "pipe", "ignore"], windowsHide: true
  });
  const closed = new Promise(done => child.once("close", code => done(code)));
  const stop = () => child.kill();
  child.once("error", stop);
  child.stdin.on("error", stop);
  const deadline = setTimeout(stop, 120_000);
  let bytes = 0;
  child.stdout.on("data", data => { if ((bytes += data.length) > 1024 * 1024) stop(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  const send = value => child.stdin.write(JSON.stringify({ protocolVersion: 1, ...value }) + "\n");
  const request = async (method, payload) => {
    const requestId = randomUUID();
    send({ type: "request", requestId, method, payload });
    return checkedResponse(await read(), requestId);
  };
  try {
    report.phase = "handshake";
    child.stdin.write("start\n");
    const hello = await read();
    check(hello.protocolVersion === 1 && hello.type === "hello" && typeof hello.nonce === "string" && hello.nonce.length);
    send({ type: "ready", nonce: hello.nonce });
    const ready = await read();
    check(ready.protocolVersion === 1 && ready.type === "event" && ready.event === "runtime_ready");
    for (const id of ["claude", "codex"]) {
      report.phase = "detect-" + id;
      report[id] = await checkCli(id, env, request);
    }
    report.phase = "catalog";
    const catalog = await request("list_models", { backendId: "ollama" });
    check(catalog.backendId === "ollama" && Array.isArray(catalog.models) && catalog.models.includes(model));
    report.phase = "cold-model";
    verifyModel(await localState("tags"));
    const cold = await localState("ps");
    check(Array.isArray(cold.models) && cold.models.length === 0);
    report.model = model;
    report.digest = digest;
    report.phase = "test-backend";
    const result = await request("test_backend", { backendId: "ollama", model, modelReasoning: "vdt-fast" });
    report.completion = verifyCompletion(result);
    report.phase = "loaded-model";
    verifyModel(await localState("ps"));
    report.inference = true;
    report.phase = "shutdown";
    child.stdin.end();
    check((await closed) === 0);
    report.phase = "completed";
  } finally {
    clearTimeout(deadline);
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = { phase: "runtime", inference: false };
  try {
    const installed = process.argv[2];
    check(process.platform === "win32" && process.arch === "x64" && process.version === "v24.22.2"
      && process.execPath.toLowerCase() === join(installed, "runtime/node.exe").toLowerCase());
    check((await localState("version")).version === "0.40.22");
    report.phase = "ollama-pull";
    await pullModel();
    await probeInstalledSidecar(installed, report);
  } catch {
    // Never upload raw provider errors, command output or paths.
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
}
