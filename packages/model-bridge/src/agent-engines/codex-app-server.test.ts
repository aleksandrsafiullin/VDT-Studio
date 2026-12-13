import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexResumeCheckpointTransport, type CodexResumeCheckpointTransportOptions } from "./codex-resume-checkpoint-transport";
import { VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "./persistent-cli-checkpoint-canaries";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(mode = "ok", options: Partial<CodexResumeCheckpointTransportOptions> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "vdt-codex-app-server-"));
  const workspace = path.join(root, "workspace");
  const state = path.join(root, "state");
  const auth = path.join(root, ".codex");
  const executable = path.join(root, "codex.cjs");
  const log = path.join(root, "events");
  const environment = {
    environmentId: "fixture", privateWorkspacePath: workspace, privateStatePath: state,
    trustedSubscriptionAuthHomePath: root, forbiddenRoots: [auth],
    credentialEnvironment: [{ name: "HTTPS_PROXY", value: "fixture-private-proxy" }]
  };
  const model = "test-model";
  const transport = new CodexResumeCheckpointTransport({
    executable, validatedCliVersion: "codex-cli 0.177.1", reasoningEffort: "low", timeoutMs: 4_000, ...options
  });
  cleanup.push(async () => {
    await transport.release(environment);
    await rm(root, { recursive: true, force: true });
  });
  for (const dir of [workspace, state, auth, path.join(auth, "sessions")]) await mkdir(dir, { mode: 0o700 });
  await writeFile(path.join(auth, "auth.json"), "fake-login", { mode: 0o600 });
  await writeFile(path.join(auth, "config.toml"), "must not be inherited");
  await writeFile(executable, `#!${process.execPath}
const fs = require("node:fs");
const mode = ${JSON.stringify(mode)}, log = ${JSON.stringify(log)};
const emit = packet => process.stdout.write(JSON.stringify(packet) + "\\n");
const note = packet => fs.appendFileSync(log, JSON.stringify(packet) + "\\n");
const home = process.env.CODEX_HOME;
note({ args: process.argv.slice(2), cwd: process.cwd(), home });
let threads = 0, turns = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params } = JSON.parse(line);
  note({ method, params });
  if (method === "initialize") return emit({ id, result: { codexHome: home } });
  if (method === "initialized") return;
  if (method === "thread/start") {
    const thread = { id: "thread-" + (++threads), ephemeral: false, environments: [] };
    if (mode === "rollout") fs.writeFileSync(home + "/sessions/checkpoint", thread.id);
    emit({ id, result: {
      model: mode === "substitute" ? "other" : params.model, modelProvider: "openai", thread,
      cwd: params.cwd, reasoningEffort: "low", approvalPolicy: "never", instructionSources: [],
      sandbox: { type: "readOnly", networkAccess: mode === "network" }
    } });
    return emit({ method: "thread/started", params: { thread } });
  }
  if (method === "thread/unsubscribe") {
    const reply = { id, result: { status: mode === "stuck" ? "notSubscribed" : "unsubscribed" } };
    const closed = { method: "thread/closed", params: { threadId: params.threadId } };
    return process.stdout.write(JSON.stringify(reply) + "\\n" + JSON.stringify(closed) + "\\n");
  }
  if (method !== "turn/start") process.exit(8);
  const threadId = params.threadId, turnId = "turn-" + (++turns);
  const turn = { id: turnId, status: "inProgress", items: [] };
  emit({ id, result: { turn } });
  emit({ method: "turn/started", params: { threadId, turn } });
  if (mode === "quit") process.exit(1);
  if (mode === "wait") return;
  if (mode === "bad-json") return process.stdout.write("bad-json\\n");
  if (mode === "flood") return process.stdout.write("!".repeat(8192));
  if (mode === "secret") {
    process.stderr.write(process.env.HTTPS_PROXY.slice(0, 8));
    return setTimeout(() => process.stderr.write(process.env.HTTPS_PROXY.slice(8)), 10);
  }
  if (mode === "approve") return emit({ id: "approval", method: "item/commandExecution/requestApproval", params: {} });
  if (mode === "write") fs.writeFileSync("unexpected", "not allowed");
  if (mode === "wrong") return emit({ method: "item/started", params: { threadId, turnId: "other", item: { type: "reasoning" } } });
  if (mode === "mcp") return emit({ method: "item/started", params: { threadId, turnId, item: { type: "mcpToolCall" } } });
  const search = { type: "webSearch", id: "search", query: "synthetic query" };
  if (mode !== "review") for (const phase of ["started", "completed"]) emit({ method: "item/" + phase, params: { threadId, turnId, item: search } });
  const text = mode === "repair" && turns === 1 ? "{}" : JSON.stringify({
    protocolVersion: "${VDT_CHECKPOINT_TURN_PROTOCOL_VERSION}", assistantMessage: null,
    action: { type: "action_batch", batch: { calls: [{ toolName: "vdt.echo", externalCallId: "call", argsJson: '{"ack":true}' }] } }
  });
  const item = { type: "agentMessage", id: "message", text };
  emit({ method: "item/completed", params: { threadId, turnId, item } });
  turn.items = mode === "shell" ? [item, { type: "commandExecution" }] : [item];
  turn.status = mode === "failed" ? "failed" : "completed";
  emit({ method: "turn/completed", params: { threadId, turn } });
});
`, { mode: 0o700 });
  const events = async () => (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  const warm = () => transport.warm(environment, model);
  const controller = new AbortController();
  const open = () => transport.executeSegment({
    mode: "open", model, environment, prompt: "first", signal: controller.signal, forceNativeWebSearch: true
  }, ["vdt.echo"]);
  const resume = (expectedSessionId: string) => transport.executeSegment({
    mode: "resume", model, environment, prompt: "next", signal: controller.signal, expectedSessionId
  }, ["vdt.echo"]);
  return { environment, transport, auth, state, workspace, events, warm, open, resume, controller };
}

describe.skipIf(process.platform === "win32")("Codex app-server stdio checkpoint worker", () => {
  it("warms without inference and binds an isolated process to the environment object", async () => {
    const { warm, environment, transport, state, events, workspace, auth } = await fixture();
    await Promise.all([warm(), warm()]);
    expect(transport.processSpawnCount).toBe(1);
    expect(transport.isWarm(environment)).toBe(true);
    expect(transport.isWarm({ ...environment })).toBe(false);
    await expect.poll(async () => (await events()).map(event => event.method)).toEqual([undefined, "initialize", "initialized"]);
    const [start] = await events();
    expect(start.cwd).toBe(await realpath(workspace));
    expect(path.dirname(start.home)).toBe(await realpath(state));
    expect((await lstat(path.join(start.home, "auth.json"))).isSymbolicLink()).toBe(true);
    expect(await realpath(path.join(start.home, "sessions"))).toBe(await realpath(path.join(state, "sessions")));
    expect(await readdir(start.home)).not.toContain("config.toml");
    expect(start.args).toEqual(expect.arrayContaining(["app-server", "--stdio", "--strict-config", "mcp_servers={}",
      'sandbox_mode="read-only"', 'approval_policy="never"', "shell_tool", "hooks", "apps", "plugins", "multi_agent"]));
    await transport.release(environment);
    expect(await readdir(state)).toEqual([]);
    expect(await readFile(path.join(auth, "auth.json"), "utf8")).toBe("fake-login");
  });

  it("reuses a process and thread across segments, then detaches and opens a new independent thread", async () => {
    const { warm, open, resume, environment, transport, events } = await fixture();
    await warm();
    environment.environmentId = "checkout";
    const first = await open();
    expect(first).toMatchObject({
      sessionId: "thread-1", processSpawnCount: 0, nativeWebSearch: { count: 1, queries: ["synthetic query"] },
      turn: { action: { batch: { calls: [{ args: { ack: true } }] } } }
    });
    expect(transport.isWarm(environment)).toBe(false);
    expect(await resume(first.sessionId)).toMatchObject({ sessionId: first.sessionId, processSpawnCount: 0 });
    expect(await transport.reset(environment)).toBe(true);
    expect(transport.isWarm(environment)).toBe(true);
    expect((await open()).sessionId).toBe("thread-2");
    expect(transport.processSpawnCount).toBe(1);
    const trace = await events();
    expect(trace.slice(3).map(e => e.method)).toEqual(["thread/start", "turn/start", "turn/start", "thread/unsubscribe", "thread/start", "turn/start"]);
    expect(trace[3].params).toMatchObject({ sandbox: "read-only", approvalPolicy: "never", model: "test-model",
      environments: [], useSearchMcp: false, config: { web_search: "live", model_reasoning_effort: "low" } });
    expect(trace[5].params).toMatchObject({ threadId: first.sessionId, effort: "low", input: [{ type: "text", text: "next" }] });
    expect(JSON.stringify(trace[5].params.outputSchema)).toContain("argsJson");
  });

  it("pins disabled search to one review thread and restores the regular policy on reset", async () => {
    const { warm, events, environment, transport, open } = await fixture("review");
    await warm();
    const input = { model: "test-model", environment, prompt: "review", signal: AbortSignal.timeout(5000),
      disableNativeWebSearch: true };
    const first = await transport.executeSegment({ ...input, mode: "open" }, ["vdt.echo"]);
    await transport.executeSegment({ ...input, mode: "resume", expectedSessionId: first.sessionId }, ["vdt.echo"]);
    expect(await transport.reset(environment)).toBe(true);
    await open();
    const threads = (await events()).filter(event => event.method === "thread/start");
    expect(threads[0].params).toMatchObject({ useSearchMcp: false, config: { web_search: "disabled" } });
    expect(threads[0].params.developerInstructions).toContain("Native web search is disabled");
    expect(threads[1].params.config.web_search).toBe("live");
  });

  it("rejects search events in an isolated review", async () => {
    const { warm, environment, transport } = await fixture();
    await warm();
    await expect(transport.executeSegment({ mode: "open", model: "test-model", environment, prompt: "review",
      signal: AbortSignal.timeout(5000), disableNativeWebSearch: true }, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
  });

  it("keeps private rollouts for cold recovery without exposing the subscription history", async () => {
    const { warm, open, auth, environment, transport, state } = await fixture("rollout", {
      runner: {
        async run(request) {
          const home = request.environment.CODEX_HOME!;
          expect(await readFile(path.join(home, "sessions/checkpoint"), "utf8")).toBe("thread-1");
          expect(await readFile(path.join(home, "auth.json"), "utf8")).toBe("fake-login");
          expect(await readdir(home)).not.toContain("config.toml");
          expect(request.args).toContain("resume");
          const text = JSON.stringify({
            protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION, assistantMessage: null,
            action: { type: "action_batch", batch: { calls: [{ toolName: "vdt.echo", externalCallId: "call", argsJson: "{}" }] } }
          });
          const stdout = [{ type: "thread.started", thread_id: "thread-1" }, { type: "turn.started" },
            { type: "item.completed", item: { type: "agent_message", text } }, { type: "turn.completed" }]
            .map(event => JSON.stringify(event)).join("\n");
          return { stdout, stderr: "", exitCode: 0, signal: null };
        }
      }
    });
    await warm();
    const first = await open();
    await transport.release(environment);
    expect(await readdir(state)).toEqual(["sessions"]);
    expect(await readdir(path.join(auth, "sessions"))).toEqual([]);
    const restored = await transport.executeSegment({
      mode: "resume", environment: { ...environment, workspaceNonce: "a".repeat(32) }, expectedSessionId: first.sessionId,
      model: "test-model", prompt: "continue", signal: AbortSignal.timeout(5000)
    }, ["vdt.echo"]);
    expect(restored).toMatchObject({ sessionId: first.sessionId, processSpawnCount: 1 });
    expect(await readdir(state)).toEqual(["sessions"]);
  });

  it("permits one corrective turn for a completed malformed envelope only", async () => {
    const { warm, open, events } = await fixture("repair");
    await warm();
    expect(await open()).toMatchObject({ sessionId: "thread-1", processSpawnCount: 0, nativeWebSearch: { count: 2 } });
    const turns = (await events()).filter(e => e.method === "turn/start");
    expect(turns).toHaveLength(2);
    expect(turns[1].params.input[0].text).toContain("checkpoint_envelope_correction");
    expect(turns[1].params.threadId).toBe(turns[0].params.threadId);
  });

  it.each([
    ["approve", "SECURITY_BOUNDARY_BREACH"], ["mcp", "SECURITY_BOUNDARY_BREACH"], ["shell", "SECURITY_BOUNDARY_BREACH"],
    ["write", "SECURITY_BOUNDARY_BREACH"], ["secret", "SECURITY_BOUNDARY_BREACH"],
    ["wrong", "CODEX_CHECKPOINT_SESSION_MISMATCH"], ["quit", "CODEX_CHECKPOINT_PROCESS_FAILED"],
    ["failed", "CODEX_CHECKPOINT_PROCESS_FAILED"], ["bad-json", "CODEX_CHECKPOINT_PROTOCOL_INVALID"],
    ["flood", "CODEX_CHECKPOINT_OUTPUT_TOO_LARGE"], ["wait", "CODEX_CHECKPOINT_TIMEOUT"]
  ])("fails closed after dispatch on %s without retrying", async (mode, code) => {
    const { warm, open, environment, transport, events } = await fixture(mode, { maxOutputBytes: 4096, timeoutMs: 1000 });
    await warm();
    await expect(open()).rejects.toMatchObject({ code });
    expect(transport.isWarm(environment)).toBe(false);
    await expect(open()).rejects.toMatchObject({ code: "CODEX_CHECKPOINT_SESSION_MISMATCH" });
    expect((await events()).filter(e => e.method === "turn/start")).toHaveLength(1);
    expect(transport.processSpawnCount).toBe(1);
  });

  it.each(["network", "substitute"])("rejects %s before sending a prompt", async mode => {
    const { warm, open, events } = await fixture(mode);
    await warm();
    await expect(open()).rejects.toThrow();
    expect((await events()).some(e => e.method === "turn/start")).toBe(false);
  });

  it("rejects concurrent writes, cancels the dispatched turn and disposes its private home", async () => {
    const { warm, open, events, controller, state } = await fixture("wait");
    await warm();
    const pending = open();
    await expect.poll(async () => (await events()).at(-1)?.method).toBe("turn/start");
    await expect(open()).rejects.toMatchObject({ code: "CODEX_CHECKPOINT_SESSION_MISMATCH" });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CODEX_CHECKPOINT_CANCELLED" });
    expect(await readdir(state)).toEqual([]);
  });

  it("bounds wire lines and rejects a changed launch environment", async () => {
    const crowded = await fixture("ok", { maxLines: 4 });
    await crowded.warm();
    await expect(crowded.open()).rejects.toMatchObject({ code: "CODEX_CHECKPOINT_OUTPUT_TOO_LARGE" });
    const changed = await fixture();
    await changed.warm();
    changed.environment.credentialEnvironment[0]!.value = "another-proxy";
    await expect(changed.open()).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect((await changed.events()).some(e => e.method === "turn/start")).toBe(false);
  });

  it("discards a process when the previous thread cannot be detached", async () => {
    const { warm, open, environment, transport } = await fixture("stuck");
    await warm();
    await open();
    expect(await transport.reset(environment)).toBe(false);
    expect(transport.isWarm(environment)).toBe(false);
  });

  it("rejects an unsafe auth link and an unsupported CLI before spawning", async () => {
    const { auth, warm, transport } = await fixture();
    await rm(path.join(auth, "auth.json"));
    await symlink(path.join(auth, "config.toml"), path.join(auth, "auth.json"));
    await expect(warm()).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect(transport.processSpawnCount).toBe(0);
    const older = await fixture("ok", { validatedCliVersion: "0.146.0" });
    await expect(older.warm()).rejects.toMatchObject({ code: "CODEX_CHECKPOINT_VERSION_UNSUPPORTED" });
    expect(older.transport.processSpawnCount).toBe(0);
  });
});
