import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ClaudeResumeCheckpointTransport,
  type ClaudeResumeCheckpointTransportOptions
} from "./claude-resume-checkpoint-transport";
import { VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "./persistent-cli-checkpoint-canaries";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const turn = {
  protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
  assistantMessage: null,
  action: { type: "action_batch", batch: {
    calls: [{ externalCallId: "call-1", toolName: "vdt.echo", args: { value: 1 } }]
  } }
};

// The fixture needs an open stdin and reports its pid alongside every input
// frame. Writing the log to private state also exercises post-init state checks.
async function fixture(options: Partial<ClaudeResumeCheckpointTransportOptions> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "claude-worker-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const executable = path.join(root, "fake-claude");
  await writeFile(executable, `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const sid = "session-" + process.pid;
const line = event => JSON.stringify(event) + "\\n";
const log = path.join(process.env.CLAUDE_CONFIG_DIR, "wire");
require("node:readline").createInterface({ input: process.stdin }).on("line", raw => {
  const input = JSON.parse(raw);
  const argv = process.argv.slice(2);
  fs.appendFileSync(log, line({ pid: process.pid, argv, input }));
  if (input.type === "control_request") {
    if (argv.includes("bad-init")) return process.stdout.write(line({type:"assistant"}));
    if (argv.includes("hang-init")) return;
    return process.stdout.write(line({ type: "control_response", response: {
      request_id: input.request_id, subtype: "success", response: {}
    }}));
  }
  const prompt = input.message.content;
  if (prompt === "exit") return process.exit(1);
  if (prompt === "hang") return;
  if (prompt === "permission") {
    return process.stdout.write(line({ type: "control_request", request: { subtype: "can_use_tool" } }));
  }
  if (prompt === "oversize") return process.stdout.write("x".repeat(5000));
  if (prompt === "write") fs.writeFileSync("unexpected", "test");
  if (prompt === "stderr") process.stderr.write(process.env.ANTHROPIC_API_KEY);
  const cwd = prompt === "cwd" ? process.env.HOME : process.cwd();
  const session_id = prompt === "foreign" ? "someone-else" : sid;
  const init = line({ type: "system", subtype: "init", session_id, cwd, tools: prompt === "enabled" ? ["Bash"] : [] });
  const assistant = line({ type:"assistant", session_id, message:{content:[
    prompt === "tool" ? { type:"tool_use", name:"Bash" } :
    { type:"text", text:prompt === "stdout" ? process.env.ANTHROPIC_API_KEY : "OK" }
  ]}});
  const response = ${JSON.stringify(turn)};
  if (prompt === "mixed") response.action.batch.calls.push({externalCallId:"select",toolName:"skill.select",args:{}});
  if (prompt.includes("checkpoint_batch_correction")) response.action.batch.calls = [{externalCallId:"select",toolName:"skill.select",args:{}}];
  const result = line({ type:"result", session_id, subtype:"success", is_error:prompt === "expired",
    result:prompt === "expired" ? "OAuth session has expired" : JSON.stringify(response) });
  process.stdout.write(init.slice(0, 4));
  setImmediate(() => process.stdout.write(init.slice(4) + assistant + result + (prompt === "duplicate" ? result : "")));
});`, { mode: 0o700 });
  const transport = new ClaudeResumeCheckpointTransport({
    executable, validatedCliVersion: "2.1.323", timeoutMs: 3000, ...options
  });
  async function createRun(model = "auto") {
    const privateWorkspacePath = await mkdtemp(path.join(root, "empty-"));
    const privateStatePath = await mkdtemp(path.join(root, "state-"));
    const forbidden = path.join(root, "project");
    await mkdir(forbidden, { recursive: true });
    const environment = {
      environmentId: "same-logical-id",
      privateWorkspacePath, privateStatePath, forbiddenRoots: [forbidden],
      credentialEnvironment: [{ name: "ANTHROPIC_API_KEY", value: "synthetic-test-secret" }]
    };
    const release = () => transport.release(environment);
    cleanups.push(release);
    return {
      environment, release,
      warm: () => transport.warm(environment, model),
      ready: () => transport.isWarm(environment),
      async logs() {
        return (await readFile(path.join(privateStatePath, "wire"), "utf8")).trim().split("\n")
          .map(line => JSON.parse(line) as { pid: number; argv: string[]; input: unknown });
      },
      segment: (prompt: string, expectedSessionId?: string, signal = new AbortController().signal) =>
        transport.executeSegment({
          ...expectedSessionId ? { mode: "resume", expectedSessionId } : { mode: "open" },
          environment, model, prompt, signal
        }, ["vdt.echo", "skill.select"])
    };
  }
  return { transport, createRun };
}

// A shebang fixture exercises real Node pipes on POSIX hosts.
describe.skipIf(process.platform === "win32")("persistent Claude checkpoints", () => {
  it("corrects a mixed resume in the same worker and retains the session for the next turn", async () => {
    const { createRun, transport } = await fixture();
    const run = await createRun();
    await run.warm();
    const { sessionId } = await run.segment("open");
    const corrected = await run.segment("mixed", sessionId);
    expect(corrected).toMatchObject({ sessionId, processSpawnCount: 0,
      turn: { action: { batch: { calls: [{ toolName: "skill.select" }] } } } });
    await expect(run.segment("after correction", sessionId)).resolves.toMatchObject({ sessionId, turn });
    const log = await run.logs();
    expect(log).toHaveLength(5);
    expect(log[3]?.input).toMatchObject({ session_id: sessionId, message: { content: expect.stringContaining("checkpoint_batch_correction") } });
    expect(new Set(log.map(entry => entry.pid)).size).toBe(1);
    expect(transport.processSpawnCount).toBe(1);
  });

  it("initializes without inference and sends two delimited prompts on the same private worker", async () => {
    const { transport, createRun } = await fixture({ reasoningEffort: "high" });
    const run = await createRun("claude-test");
    await Promise.all([run.warm(), run.warm()]);
    expect(run.ready()).toBe(true);
    expect(await run.logs()).toEqual([expect.objectContaining({
      input: { type: "control_request", request_id: expect.any(String), request: { subtype: "initialize" } },
      argv: expect.arrayContaining([
        "--model", "claude-test", "--effort", "high", "--tools", "", "--permission-mode", "dontAsk",
        "--await-initialize", "--input-format", "stream-json", "--no-chrome", "--disable-slash-commands",
        "--strict-mcp-config", '{"mcpServers":{}}', '{"disableAllHooks":true}'
      ])
    })]);
    run.environment.environmentId = "checked-out";
    const { argv } = (await run.logs())[0]!;
    expect(argv[argv.indexOf("--append-system-prompt") + 1]).toContain("vdt.set_decomposition_plan alone");
    expect(argv).not.toContain("--json-schema");
    const first = await run.segment("open\nтест");
    expect(first).toMatchObject({ processSpawnCount: 0, turn });
    expect(run.ready()).toBe(false);
    await expect(run.segment("second open")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
    await expect(run.segment("wrong", "other")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
    const second = await run.segment("resume", first.sessionId);
    expect(second).toMatchObject({ processSpawnCount: 0, sessionId: first.sessionId, turn });
    expect(second.outputBytes).toBeGreaterThan(0);
    expect(transport.processSpawnCount).toBe(1);
    const logs = await run.logs();
    expect(new Set(logs.map(log => log.pid)).size).toBe(1);
    expect(logs.slice(1).map(log => log.input)).toEqual([
      { type: "user", message: { role: "user", content: "open\nтест" }, session_id: "", parent_tool_use_id: null },
      { type: "user", message: { role: "user", content: "resume" }, session_id: first.sessionId, parent_tool_use_id: null }
    ]);
    await run.release();
    expect(() => process.kill(logs[0]!.pid, 0)).toThrow();
  });

  it("keeps a second standby isolated even with the same environment ID", async () => {
    const { transport, createRun } = await fixture();
    const a = await createRun();
    const b = await createRun();
    await Promise.all([a.warm(), b.warm()]);
    const first = await a.segment("tree A");
    expect(b.ready()).toBe(true);
    expect(await b.logs()).toHaveLength(1);
    await a.release();
    const second = await b.segment("tree B");
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(transport.processSpawnCount).toBe(2);
    expect((await b.logs())[0]?.argv).not.toContain("--model");
  });

  it.each([
    ["tool", "SECURITY_BOUNDARY_BREACH"], ["cwd", "SECURITY_BOUNDARY_BREACH"],
    ["enabled", "SECURITY_BOUNDARY_BREACH"], ["permission", "SECURITY_BOUNDARY_BREACH"],
    ["write", "SECURITY_BOUNDARY_BREACH"], ["stdout", "SECURITY_BOUNDARY_BREACH"],
    ["stderr", "SECURITY_BOUNDARY_BREACH"], ["expired", "CLAUDE_CHECKPOINT_AUTH_EXPIRED"],
    ["duplicate", "CLAUDE_CHECKPOINT_PROTOCOL_INVALID"], ["foreign", "CLAUDE_CHECKPOINT_SESSION_MISMATCH"],
    ["exit", "CLAUDE_CHECKPOINT_PROCESS_FAILED"], ["oversize", "CLAUDE_CHECKPOINT_OUTPUT_TOO_LARGE"]
  ])("retires a worker on %s without replaying its prompt", async (prompt, code) => {
    const { transport, createRun } = await fixture({ maxOutputBytes: 1024 });
    const run = await createRun();
    await run.warm();
    const first = await run.segment("open");
    await expect(run.segment(prompt, first.sessionId)).rejects.toMatchObject({ code });
    await expect(run.segment("reuse", first.sessionId)).rejects.toThrow();
    expect(await run.logs()).toHaveLength(3);
    expect(transport.processSpawnCount).toBe(1);
  });

  it("rechecks model and private paths before sending any prompt", async () => {
    const { transport, createRun } = await fixture();
    const run = await createRun();
    await run.warm();
    await expect(transport.executeSegment({
      mode: "open", environment: run.environment, model: "other", prompt: "changed", signal: new AbortController().signal
    }, [])).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
    run.environment.privateWorkspacePath = (await createRun()).environment.privateWorkspacePath;
    await expect(run.segment("changed")).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect(await run.logs()).toHaveLength(1);
  });

  it("allows release while the CLI is still initializing", async () => {
    const { createRun } = await fixture();
    const run = await createRun("hang-init");
    const aborted = expect(run.warm()).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_CANCELLED" });
    await vi.waitFor(async () => expect(await run.logs()).toHaveLength(1));
    expect(run.ready()).toBe(false);
    await run.release();
    await aborted;
    await run.release();
  });

  it("bounds initialization, prompt, reply line count and per-turn time", async () => {
    const { createRun } = await fixture({ maxPromptBytes: 4, maxLines: 2, timeoutMs: 500 });
    const bad = await createRun("bad-init");
    await expect(bad.warm()).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID" });
    const timeout = await createRun("hang-init");
    await expect(timeout.warm()).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_TIMEOUT" });
    expect(timeout.ready()).toBe(false);
    const run = await createRun();
    await run.warm();
    await expect(run.segment("too long")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_PROMPT_TOO_LARGE" });
    await expect(run.segment("open")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_OUTPUT_TOO_LARGE" });
    expect(await run.logs()).toHaveLength(2);
    const hanging = await createRun();
    await hanging.warm();
    await expect(hanging.segment("hang")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_TIMEOUT" });
  });

  it("blocks concurrent turns and tears down real pipes on cancellation", async () => {
    const { createRun } = await fixture();
    const run = await createRun();
    await run.warm();
    const controller = new AbortController();
    const pending = run.segment("hang", undefined, controller.signal);
    await vi.waitFor(async () => expect(await run.logs()).toHaveLength(2));
    await expect(run.segment("race")).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_CANCELLED" });
    expect(run.ready()).toBe(false);
    expect(await run.logs()).toHaveLength(2);
  });
});
