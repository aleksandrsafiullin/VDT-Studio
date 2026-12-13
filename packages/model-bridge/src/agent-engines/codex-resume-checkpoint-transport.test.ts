import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  VDT_CHECKPOINT_TURN_PROTOCOL_VERSION
} from "./persistent-cli-checkpoint-canaries";
import {
  CodexResumeCheckpointTransport,
  type CodexResumeCheckpointEnvironment
} from "./codex-resume-checkpoint-transport";
import type { CheckpointProcessRequest, CheckpointProcessResult, CheckpointProcessRunner } from "./checkpoint-transport-common";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function checkpointTurn(): string {
  return JSON.stringify({
    protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
    assistantMessage: { messageId: "message-1", text: "I will inspect the VDT graph." },
    action: {
      type: "action_batch",
      batch: {
        calls: [{ externalCallId: "call-1", toolName: "vdt.echo", args: { value: 1 } }]
      }
    }
  });
}

const OPENING_SUMMARY = "Accepted: build a VDT model for Ore haulage (tonnes/year) using your provided trucking inputs.";

function codexStream(sessionId: string, turn = checkpointTurn(), extra: readonly unknown[] = []): string {
  return [
    { type: "thread.started", thread_id: sessionId },
    { type: "turn.started" },
    ...extra,
    { type: "item.completed", item: { id: "item-1", type: "agent_message", text: turn } },
    { type: "turn.completed" }
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
}

function codexAgentMessageStream(sessionId: string, texts: readonly string[]): string {
  return [
    { type: "thread.started", thread_id: sessionId },
    { type: "turn.started" },
    ...texts.map((text, index) => ({
      type: "item.completed",
      item: { id: `item-${index + 1}`, type: "agent_message", text }
    })),
    { type: "turn.completed" }
  ].map((event) => JSON.stringify(event)).join("\n") + "\n";
}

class FakeRunner implements CheckpointProcessRunner {
  readonly requests: CheckpointProcessRequest[] = [];
  readonly #respond: (request: CheckpointProcessRequest, index: number) => CheckpointProcessResult | Promise<CheckpointProcessResult>;

  constructor(respond: (request: CheckpointProcessRequest, index: number) => CheckpointProcessResult | Promise<CheckpointProcessResult>) {
    this.#respond = respond;
  }

  async run(request: CheckpointProcessRequest): Promise<CheckpointProcessResult> {
    const copy = { ...request, args: [...request.args], environment: { ...request.environment } };
    this.requests.push(copy);
    return this.#respond(copy, this.requests.length - 1);
  }
}

async function environment(): Promise<CodexResumeCheckpointEnvironment> {
  return {
    environmentId: "codex-private-env",
    privateWorkspacePath: await temporaryDirectory("vdt-codex-workspace-"),
    privateStatePath: await temporaryDirectory("vdt-codex-state-"),
    forbiddenRoots: [await temporaryDirectory("vdt-codex-forbidden-")]
  };
}

async function reviewEnvironment() {
  const root = await temporaryDirectory("vdt-codex-review-fixture-");
  const profile = path.join(root, ".codex");
  await mkdir(profile, { mode: 0o700 });
  await writeFile(path.join(profile, "auth.json"), "fake-login", { mode: 0o600 });
  await writeFile(path.join(profile, "AGENTS.md"), "private instruction");
  await writeFile(path.join(profile, "config.toml"), 'web_search="live"');
  return { ...await environment(), trustedSubscriptionAuthHomePath: root };
}

function expectCodexOmitted(
  error: unknown,
  missing: string,
  extras: {
    parsedLines: number;
    eventTypes: string;
    stdoutEmpty?: boolean;
    secret?: string;
  }
): void {
  const failure = error as Error;
  const stdoutEmpty = extras.stdoutEmpty ?? false;
  expect(failure.message).toContain(`(${missing})`);
  expect(failure.message).toContain(`parsed_lines=${extras.parsedLines}`);
  expect(failure.message).toContain(`event_types=${extras.eventTypes}`);
  expect(failure.message).toContain(`stdout_empty=${stdoutEmpty}`);
  expect(failure.message).toContain("exit=0");
  expect(failure.message).toContain("signal=none");
  if (missing !== "missing_init") expect(failure.message).not.toContain("missing_init");
  if (missing !== "missing_terminal") expect(failure.message).not.toContain("missing_terminal");
  if (missing !== "empty_stdout") expect(failure.message).not.toContain("empty_stdout");
  if (extras.secret) expect(failure.message).not.toContain(extras.secret);
}

describe("CodexResumeCheckpointTransport", () => {
  it.each(["low", "high", "max"] as const)("passes the host-pinned %s reasoning effort to both open and resume", async (reasoningEffort) => {
    const env = await environment();
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stderr: "", stdout: codexStream("reasoning-session") }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.146.0", runner, reasoningEffort });
    for (const mode of ["open", "resume"] as const) {
      await transport.executeSegment({ mode, environment: env, model: "gpt-test", prompt: "task", signal: new AbortController().signal,
        ...(mode === "resume" ? { expectedSessionId: "reasoning-session" } : {}) }, ["vdt.echo"]);
    }
    expect(runner.requests).toHaveLength(2);
    for (const request of runner.requests) {
      expect(request.args).toContain(`model_reasoning_effort="${reasoningEffort}"`);
      expect(request.args).toContain("features.shell_tool=false");
      expect(request.args).toContain("gpt-test");
    }
  });

  it.each(["ultra", 'high" -c features.shell_tool=true'])("rejects unsupported or unbounded effort %s before a child can spawn", (reasoningEffort) => {
    expect(() => new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.146.0",
      reasoningEffort: reasoningEffort as "high" })).toThrow("reasoning effort is not supported");
  });

  it("decodes serialized arguments in the already accepted direct-calls envelope without repair", async () => {
    const env = await environment();
    const turn = JSON.parse(checkpointTurn());
    const calls = turn.action.batch.calls;
    for (const call of calls) { call.argsJson = JSON.stringify(call.args); delete call.args; }
    turn.action = { type: "tool_calls", calls };
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stderr: "", stdout: codexStream("direct-wire", JSON.stringify(turn)) }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    const result = await transport.executeSegment({ mode: "open", environment: env, model: "gpt-6-luna", prompt: "task", signal: new AbortController().signal }, ["vdt.echo"]);
    expect(result.turn.action).toMatchObject({ type: "action_batch", batch: { calls: [{ args: { value: 1 } }] } });
    expect(runner.requests).toHaveLength(1);
  });
  it("supplies a private strict output schema and decodes serialized arguments before canonical validation", async () => {
    const env = await environment();
    const runner = new FakeRunner(async (request) => {
      const schemaPath = request.args[request.args.indexOf("--output-schema") + 1]!;
      expect(path.dirname(schemaPath)).toBe(await realpath(env.privateStatePath));
      const schema = JSON.parse(await readFile(schemaPath, "utf8"));
      expect(schema.properties.action.anyOf[0].properties.batch.properties.calls.maxItems).toBe(3);
      const turn = JSON.parse(checkpointTurn());
      const call = turn.action.batch.calls[0];
      call.argsJson = JSON.stringify(call.args); delete call.args;
      return { exitCode: 0, signal: null, stderr: "", stdout: codexStream("schema-thread", JSON.stringify(turn)) };
    });
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    const result = await transport.executeSegment({ mode: "open", environment: env, model: "gpt-6-luna", prompt: "task", signal: new AbortController().signal }, ["vdt.echo"]);
    expect(result.turn.action).toMatchObject({ type: "action_batch", batch: { calls: [{ toolName: "vdt.echo", args: { value: 1 } }] } });
    expect(await readdir(env.privateStatePath)).toEqual([]);
  });

  it("repairs the observed actionType/missing-call-id envelope once in the same session before admitting calls", async () => {
    const env = await environment();
    const malformed = JSON.stringify({ protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
      assistantMessage: null, action: { actionType: "action_batch", calls: [{ toolName: "vdt.echo", args: { value: 1 } }] } });
    const runner = new FakeRunner((_request, index) => ({ exitCode: 0, signal: null, stderr: "",
      stdout: index === 0 ? codexAgentMessageStream("repair-thread", ["I will build the tree.", malformed]) : codexStream("repair-thread") }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    const result = await transport.executeSegment({ mode: "open", environment: env, model: "gpt-6-luna", prompt: "original task", signal: new AbortController().signal }, ["vdt.echo"]);
    expect(result.sessionId).toBe("repair-thread");
    expect(result.turn.action.type).toBe("action_batch");
    expect(result.processSpawnCount).toBe(2);
    expect(runner.requests).toHaveLength(2);
    expect(runner.requests[1]!.args).toContain("resume");
    expect(runner.requests[1]!.args).toContain("repair-thread");
    expect(runner.requests[1]!.args).toContain("gpt-6-luna");
    expect(runner.requests[1]!.stdin).toContain("NO proposed VDT calls were executed");
    expect(runner.requests[1]!.stdin).toContain("externalCallId");
  });

  it("uses a private one-shot Codex review with a verified ChatGPT login and no protocol retry", async () => {
    const env = await reviewEnvironment();
    const runner = new FakeRunner(async (request, index) => {
      const home = request.environment.CODEX_HOME!;
      expect(home).toBe(request.environment.HOME);
      expect(home).not.toBe(path.join(env.trustedSubscriptionAuthHomePath, ".codex"));
      expect(await readFile(path.join(home, "auth.json"), "utf8")).toBe("fake-login");
      expect(await readdir(home)).not.toContain("AGENTS.md");
      expect(await readdir(home)).not.toContain("config.toml");
      if (index === 0) {
        expect(request.args).toEqual(["login", "status"]);
        expect(request.stdin).toBe("");
        return { exitCode: 0, signal: null, stderr: "Logged in using ChatGPT\n", stdout: "" };
      }
      expect(request.args).toEqual(expect.arrayContaining(["exec", "--ephemeral", "--ignore-rules",
        "--ignore-user-config", "project_doc_max_bytes=0", 'web_search="disabled"']));
      expect(request.args).not.toContain("resume");
      expect(request.stdin).toBe("synthetic evidence");
      return { exitCode: 0, signal: null, stderr: "", stdout: codexStream("review-once", "prose only") };
    });
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.177.1", runner });
    const input = { mode: "open" as const, environment: env, model: "auto", prompt: "synthetic evidence",
      signal: new AbortController().signal, disableNativeWebSearch: true, isolatedReview: true };
    await expect(transport.executeSegment({ ...input, mode: "resume", expectedSessionId: "other" }, ["vdt.review_result"]))
      .rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    await expect(transport.executeSegment({ ...input, disableNativeWebSearch: false }, ["vdt.review_result"]))
      .rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect(runner.requests).toHaveLength(0);
    await expect(transport.executeSegment(input, ["vdt.review_result"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_PROTOCOL_INVALID" });
    expect(runner.requests).toHaveLength(2);
    expect(await readdir(env.privateStatePath)).toEqual([]);
  });

  it("withholds review inputs when authentication is not a verified ChatGPT login", async () => {
    const env = await reviewEnvironment();
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stdout: "", stderr: "Logged in using API key" }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.177.1", runner });
    const input = { mode: "open" as const, environment: env, model: "auto", prompt: "synthetic evidence",
      signal: new AbortController().signal, disableNativeWebSearch: true, isolatedReview: true };
    await expect(transport.executeSegment({ ...input, environment: { ...env,
      credentialEnvironment: [{ name: "OPENAI_API_KEY", value: "fake-key" }] } }, ["vdt.review_result"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_UNSAFE_ENVIRONMENT" });
    expect(runner.requests).toHaveLength(0);
    await expect(transport.executeSegment(input, ["vdt.review_result"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_UNSAFE_ENVIRONMENT" });
    expect(runner.requests).toHaveLength(1);
    expect(runner.requests[0]?.stdin).toBe("");
    expect(await readdir(env.privateStatePath)).toEqual([]);
  });

  it("keeps a disabled search policy on a normal durable thread during envelope correction", async () => {
    const env = await environment();
    const runner = new FakeRunner((_request, index) => ({ exitCode: 0, signal: null, stderr: "",
      stdout: codexStream("review-thread", index === 0 ? "prose" : checkpointTurn()) }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    const input = { mode: "open" as const, environment: env, model: "auto", prompt: "review",
      signal: new AbortController().signal, disableNativeWebSearch: true };
    await expect(transport.executeSegment({ ...input, forceNativeWebSearch: true }, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_CONFIGURATION_INVALID" });
    expect(runner.requests).toHaveLength(0);
    await transport.executeSegment(input, ["vdt.echo"]);
    expect(runner.requests).toHaveLength(2);
    for (const { args } of runner.requests) {
      expect(args).toContain("--ignore-user-config");
      expect(args).toContain('web_search="disabled"');
      expect(args).not.toContain("--search");
      expect(args.join(" ")).toContain("Native web search is disabled");
    }
  });

  it.each(["web_search", "webSearch"])("stops isolated reviews on unexpected %s without repair", async type => {
    const env = await environment();
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stderr: "",
      stdout: codexStream("review-thread", "prose", [{ type: "item.started", item: { type, id: "search" } }]) }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    await expect(transport.executeSegment({ mode: "open", environment: env, model: "auto", prompt: "review",
      signal: new AbortController().signal, disableNativeWebSearch: true }, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect(runner.requests).toHaveLength(1);
  });

  it("stops after one invalid-envelope repair rather than looping", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stderr: "", stdout: codexStream("repair-limit", "prose only") }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
    await expect(transport.executeSegment({ mode: "open", environment: env, model: "gpt-6-luna", prompt: "task", signal: new AbortController().signal }, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_PROTOCOL_INVALID", sessionId: "repair-limit" });
    expect(runner.requests).toHaveLength(2);
  });

  it("never repairs ambiguous envelopes or forbidden native tool streams", async () => {
    for (const stdout of [codexAgentMessageStream("ambiguous-thread", [checkpointTurn(), checkpointTurn()]),
      codexStream("unsafe-thread", checkpointTurn(), [{ type: "item.completed", item: { type: "command_execution", command: "pwd" } }])]) {
      const env = await environment();
      const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stderr: "", stdout }));
      const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.162.0", runner });
      await expect(transport.executeSegment({ mode: "open", environment: env, model: "gpt-6-luna", prompt: "task", signal: new AbortController().signal }, ["vdt.echo"])).rejects.toBeInstanceOf(Error);
      expect(runner.requests).toHaveLength(1);
    }
  });

  it("uses the provider default without passing a literal auto model on open and resume", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({ exitCode: 0, signal: null, stdout: codexStream("default-thread"), stderr: "" }));
    const transport = new CodexResumeCheckpointTransport({ executable: "/opt/codex/codex", validatedCliVersion: "0.146.0", runner });
    const opened = await transport.executeSegment({
      mode: "open", environment: env, model: "auto", prompt: "open", signal: new AbortController().signal
    }, ["vdt.echo"]);
    await transport.executeSegment({
      mode: "resume", environment: env, model: "auto", prompt: "resume", expectedSessionId: opened.sessionId,
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    for (const request of runner.requests) {
      expect(request.args).not.toContain("--model");
      expect(request.args).not.toContain("auto");
    }
  });

  it("opens and resumes with stdin prompt and no MCP configuration", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-1"),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const opened = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    const resumed = await transport.executeSegment({
      mode: "resume",
      environment: env,
      model: "gpt-5.4",
      prompt: '{"delta":"resume"}',
      expectedSessionId: opened.sessionId,
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    expect(opened.sessionId).toBe("codex-thread-1");
    expect(resumed.sessionId).toBe("codex-thread-1");
    expect(opened.processSpawnCount).toBe(1);
    expect(resumed.processSpawnCount).toBe(1);
    expect(transport.processSpawnCount).toBe(runner.requests.length);
    expect(transport.processSpawnCount).toBe(2);
    expect(typeof opened.inferenceMs).toBe("number");
    expect(opened.outputBytes).toBeGreaterThan(0);
    expect(runner.requests[0]?.args).toEqual([
      "exec",
      "--json",
      "--color",
      "never",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--output-schema", expect.stringContaining("checkpoint-response-"),
      "--sandbox",
      "read-only",
      "-c", "features.shell_tool=false",
      "-c", "features.apply_patch_freeform=false",
      "-c", expect.stringContaining("developer_instructions="),
      "--model",
      "gpt-5.4",
      "-C",
      runner.requests[0]!.cwd,
      "-"
    ]);
    expect(runner.requests[1]?.args).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--output-schema", expect.stringContaining("checkpoint-response-"),
      "-c",
      'sandbox_mode="read-only"',
      "-c", "features.shell_tool=false",
      "-c", "features.apply_patch_freeform=false",
      "-c", expect.stringContaining("developer_instructions="),
      "--model",
      "gpt-5.4",
      "codex-thread-1",
      "-"
    ]);
    expect(runner.requests[0]?.args).not.toEqual(expect.arrayContaining(["--ephemeral", "--yolo"]));
  });

  it("builds resume args with a config sandbox pin and without open-only flags", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-resume-args"),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });

    await transport.executeSegment({
      mode: "resume",
      environment: env,
      model: "gpt-5.4",
      prompt: '{"delta":"resume"}',
      expectedSessionId: "codex-thread-resume-args",
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    const resumeArgs = runner.requests[0]?.args ?? [];
    expect(resumeArgs).toContain("-c");
    expect(resumeArgs).toContain('sandbox_mode="read-only"');
    expect(resumeArgs).not.toContain("--color");
    expect(resumeArgs).not.toContain("--sandbox");
    expect(resumeArgs).not.toContain("-C");
  });

  it("names unknown item types in protocol mismatch errors without echoing hostile discriminators", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-unknown-item", checkpointTurn(), [
        { type: "item.completed", item: { id: "bad", type: "foreign_tool" } }
      ]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_MISMATCH",
      message: "Codex emitted an unknown item type: foreign_tool."
    });
  });

  it("replaces hostile unknown stream event discriminators with <unrecognized>", async () => {
    const env = await environment();
    const hostileEvent = JSON.stringify({
      type: `evil"\n${"x".repeat(80)}`,
      thread_id: "codex-thread-hostile-event"
    });
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: [
        { type: "thread.started", thread_id: "codex-thread-hostile-event" },
        { type: "turn.started" },
        JSON.parse(hostileEvent),
        { type: "item.completed", item: { id: "item-1", type: "agent_message", text: checkpointTurn() } },
        { type: "turn.completed" }
      ].map((event) => JSON.stringify(event)).join("\n") + "\n",
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_MISMATCH",
      message: "Codex emitted an unknown stream event: <unrecognized>."
    });
  });

  it("skips informational error items and parses a healthy turn", async () => {
    const env = await environment();
    const diagnostic = "Skill descriptions were shortened to fit the 2% skills context budget.";
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-error-item", checkpointTurn(), [
        {
          type: "item.completed",
          item: {
            id: "diag-1",
            type: "error",
            text: diagnostic
          }
        }
      ]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const result = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    expect(result.turn.action.type).toBe("action_batch");
    expect(result.segmentDiagnosticSummary).toBe(`error bytes=${Buffer.byteLength(diagnostic, "utf8")}`);
    expect(result.segmentDiagnosticSummary).not.toContain("Skill");
  });

  it("still fails top-level error and turn.failed events", async () => {
    const env = await environment();
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner: new FakeRunner((request, index) => ({
        exitCode: 0,
        signal: null,
        stdout: index === 0
          ? [
            { type: "thread.started", thread_id: "codex-thread-top-error" },
            { type: "turn.started" },
            { type: "error", message: "Authentication required." },
            { type: "turn.completed" }
          ].map((event) => JSON.stringify(event)).join("\n") + "\n"
          : [
            { type: "thread.started", thread_id: "codex-thread-turn-failed" },
            { type: "turn.started" },
            { type: "turn.failed" },
            { type: "turn.completed" }
          ].map((event) => JSON.stringify(event)).join("\n") + "\n",
        stderr: ""
      }))
    });
    const common = {
      mode: "open" as const,
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    };
    await expect(transport.executeSegment(common, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_PROCESS_FAILED" });
    await expect(transport.executeSegment(common, ["vdt.echo"]))
      .rejects.toMatchObject({ code: "CODEX_CHECKPOINT_PROCESS_FAILED" });
  });

  it("fails when an error item is the only terminal evidence", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: [
        { type: "thread.started", thread_id: "codex-thread-error-only" },
        { type: "turn.started" },
        {
          type: "item.completed",
          item: {
            id: "diag-only",
            type: "error",
            text: "Model metadata for gpt-5.4 not found."
          }
        },
        { type: "turn.completed" }
      ].map((event) => JSON.stringify(event)).join("\n") + "\n",
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["missing_agent_message"],
      stdoutEmpty: false
    });
  });

  it("treats disagreeing item type and item_type as SECURITY_BOUNDARY_BREACH", async () => {
    const env = await environment();
    const leak = "DO_NOT_ECHO_MODEL_OUTPUT_9f3a";
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-type-disagree", checkpointTurn(), [
        { type: "item.completed", item: { id: "masked", type: "error", item_type: "web_search", text: leak } }
      ]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const error = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);
    expect(error).toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    expect((error as Error).message).toBe("Codex item type fields disagreed.");
    expect((error as Error).message).not.toContain(leak);
  });

  it("records Codex native web_search items instead of treating them as SECURITY_BOUNDARY_BREACH", async () => {
    // Policy 2026-09-14: native web search is allowed; this previously asserted a breach.
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-2", checkpointTurn(), [
        {
          type: "item.started",
          item: { id: "search-1", type: "web_search", query: "haulage cycle time" }
        },
        {
          type: "item.completed",
          item: { id: "search-1", type: "web_search", query: "haulage cycle time" }
        }
      ]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const result = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    expect(result.turn.action.type).toBe("action_batch");
    expect(result.nativeWebSearch).toEqual({
      count: 1,
      queries: ["haulage cycle time"]
    });
  });

  it("keeps native web search on a later protocol failure so the run can still record it", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-search-then-dup", checkpointTurn(), [
        {
          type: "item.completed",
          item: { id: "search-1", type: "web_search", query: "haulage cycle time" }
        },
        {
          type: "item.completed",
          item: { id: "msg-a", type: "agent_message", text: checkpointTurn() }
        }
      ]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const error = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);
    expect(error).toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_AMBIGUOUS",
      nativeWebSearch: {
        count: 1,
        queries: ["haulage cycle time"]
      }
    });
  });

  it("treats opening-summary prose plus a checkpoint envelope as one turn", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexAgentMessageStream("codex-thread-prose-then-envelope", [OPENING_SUMMARY, checkpointTurn()]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const result = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    expect(result.turn.action.type).toBe("action_batch");
    expect(result.turn.assistantMessage?.text).toContain(OPENING_SUMMARY);
    expect(result.turn.assistantMessage?.text).toContain("I will inspect the VDT graph.");
  });

  it("selects an envelope even when prose comes after it", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexAgentMessageStream("codex-thread-envelope-then-prose", [checkpointTurn(), OPENING_SUMMARY]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    const result = await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    expect(result.turn.action.type).toBe("action_batch");
    if (result.turn.action.type !== "action_batch") throw new Error("expected action_batch");
    expect(result.turn.action.batch.calls[0]?.externalCallId).toBe("call-1");
    expect(result.turn.assistantMessage?.text).toContain(OPENING_SUMMARY);
  });

  it("rejects two parseable envelopes as PROTOCOL_AMBIGUOUS", async () => {
    const env = await environment();
    const second = checkpointTurn().replace("message-1", "message-2").replace("call-1", "call-2");
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexAgentMessageStream("codex-thread-two-envelopes", [checkpointTurn(), second]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_AMBIGUOUS",
      message: expect.stringMatching(/ambiguous: found 2 candidate JSON objects/)
    });
  });

  it("keeps today's diagnostic when no agent message is a parseable envelope", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexAgentMessageStream("codex-thread-prose-only", [OPENING_SUMMARY, "Still just prose."]),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_INVALID",
      message: "Checkpoint result must be exactly one JSON object without prose or fences."
    });
  });

  it("still rejects forbidden Codex tool events as SECURITY_BOUNDARY_BREACH", async () => {
    const env = await environment();
    for (const type of ["command_execution", "file_change", "collab_tool_call", "mcp_tool_call"] as const) {
      const runner = new FakeRunner(() => ({
        exitCode: 0,
        signal: null,
        stdout: codexStream("codex-thread-forbidden", checkpointTurn(), [
          { type: "item.completed", item: { id: "bad", type } }
        ]),
        stderr: ""
      }));
      const transport = new CodexResumeCheckpointTransport({
        executable: "/opt/codex/codex",
        validatedCliVersion: "0.146.0",
        runner
      });
      await expect(transport.executeSegment({
        mode: "open",
        environment: env,
        model: "gpt-5.4",
        prompt: "{}",
        signal: new AbortController().signal
      }, ["vdt.echo"])).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
    }
  });

  it("passes --search only when native web search is forced on", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-search-flag"),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal,
      forceNativeWebSearch: true
    }, ["vdt.echo"]);
    expect(runner.requests[0]?.args).toEqual(expect.arrayContaining(["--search"]));
    expect(runner.requests[0]?.args.indexOf("--search")).toBeLessThan(runner.requests[0]!.args.indexOf("exec"));
  });

  it("uses an explicit trusted subscription auth home for credentials without exposing private state", async () => {
    const env = await environment();
    const authHome = await temporaryDirectory("vdt-codex-auth-home-");
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-auth"),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });

    await transport.executeSegment({
      mode: "open",
      environment: {
        ...env,
        trustedSubscriptionAuthHomePath: authHome,
        preauthorizeEmptyWorkspace: true,
        credentialEnvironment: [
          { name: "PATH", value: "/usr/bin:/bin" },
          { name: "USER", value: "trusted-user" },
          { name: "LOGNAME", value: "trusted-user" }
        ]
      },
      model: "gpt-5.4",
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    const canonicalAuthHome = await realpath(authHome);
    expect(runner.requests[0]?.environment).toEqual({
      HOME: canonicalAuthHome,
      USERPROFILE: canonicalAuthHome,
      CODEX_HOME: path.join(canonicalAuthHome, ".codex"),
      PATH: "/usr/bin:/bin",
      USER: "trusted-user",
      LOGNAME: "trusted-user"
    });
  });

  it("pins CODEX_HOME to the isolated state directory without auth home", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: codexStream("codex-thread-isolated"),
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });

    await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    const canonicalState = await realpath(env.privateStatePath);
    expect(runner.requests[0]?.environment).toEqual({
      HOME: canonicalState,
      USERPROFILE: canonicalState,
      CODEX_HOME: canonicalState
    });
  });

  it("rejects credential leaks in stdout", async () => {
    const env: CodexResumeCheckpointEnvironment = {
      ...(await environment()),
      credentialEnvironment: [{ name: "OPENAI_API_KEY", value: "sk-live-leak-test-key-0001" }]
    };
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: `sk-live-leak-test-key-0001\n${codexStream("codex-thread-3")}`,
      stderr: ""
    }));
    const transport = new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
  });

  it("names missing_init when resume has a completed turn but no thread.started", async () => {
    const env = await environment();
    const secret = "DO_NOT_ECHO_MODEL_OUTPUT_9f3a";
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: [
        { type: "turn.started" },
        { type: "item.completed", item: { id: "item-1", type: "agent_message", text: checkpointTurn().replace("I will inspect the VDT graph.", secret) } },
        { type: "turn.completed" }
      ].map((event) => JSON.stringify(event)).join("\n") + "\n",
      stderr: ""
    }));
    const error = await new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    }).executeSegment({
      mode: "resume",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      expectedSessionId: "codex-thread-missing-init",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["missing_init"],
      parsedLineCount: 3,
      eventTypes: "turn.started,item.completed,turn.completed",
      stdoutEmpty: false,
      exitCode: 0,
      signal: "none"
    });
    expectCodexOmitted(error, "missing_init", {
      parsedLines: 3,
      eventTypes: "turn.started,item.completed,turn.completed",
      secret
    });
  });

  it("names missing_terminal when the stream has thread.started but no turn.completed", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: [
        { type: "thread.started", thread_id: "codex-thread-missing-terminal" },
        { type: "turn.started" },
        { type: "item.completed", item: { id: "item-1", type: "agent_message", text: checkpointTurn() } }
      ].map((event) => JSON.stringify(event)).join("\n") + "\n",
      stderr: ""
    }));
    const error = await new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    }).executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["missing_terminal"],
      parsedLineCount: 3,
      eventTypes: "thread.started,turn.started,item.completed",
      stdoutEmpty: false,
      exitCode: 0,
      signal: "none"
    });
    expectCodexOmitted(error, "missing_terminal", {
      parsedLines: 3,
      eventTypes: "thread.started,turn.started,item.completed"
    });
  });

  it("names empty_stdout when Codex exits 0 with no stream bytes", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: "",
      stderr: ""
    }));
    const error = await new CodexResumeCheckpointTransport({
      executable: "/opt/codex/codex",
      validatedCliVersion: "0.146.0",
      runner
    }).executeSegment({
      mode: "open",
      environment: env,
      model: "gpt-5.4",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CODEX_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["empty_stdout"],
      parsedLineCount: 0,
      eventTypes: "<none>",
      stdoutEmpty: true,
      exitCode: 0,
      signal: "none"
    });
    expectCodexOmitted(error, "empty_stdout", {
      parsedLines: 0,
      eventTypes: "<none>",
      stdoutEmpty: true
    });
  });
});
