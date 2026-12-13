import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "./persistent-cli-checkpoint-canaries";
import { hashText } from "./checkpoint-transport-common";
import {
  ClaudeResumeCheckpointTransport,
  assertClaudeCheckpointArgumentsAllowed,
  type ClaudeResumeCheckpointEnvironment
} from "./claude-resume-checkpoint-transport";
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

function checkpointTurn(): Record<string, unknown> {
  return {
    protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
    assistantMessage: { messageId: "message-1", text: "I will inspect the VDT graph." },
    action: {
      type: "action_batch",
      batch: {
        calls: [{ externalCallId: "call-1", toolName: "vdt.echo", args: { value: 1 } }]
      }
    }
  };
}

function claudeStream(cwd: string, sessionId: string, turn = checkpointTurn(), extra: readonly unknown[] = []): string {
  return [
    { type: "system", subtype: "init", cwd, session_id: sessionId },
    ...extra,
    {
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: sessionId,
      structured_output: turn
    }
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

async function environment(): Promise<ClaudeResumeCheckpointEnvironment> {
  return {
    environmentId: "claude-private-env",
    privateWorkspacePath: await temporaryDirectory("vdt-claude-workspace-"),
    privateStatePath: await temporaryDirectory("vdt-claude-state-"),
    forbiddenRoots: [await temporaryDirectory("vdt-claude-forbidden-")]
  };
}

function expectClaudeOmitted(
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

describe("ClaudeResumeCheckpointTransport", () => {
  it.each([
    { model: "claude-sonnet-4-6", reasoningEffort: "high" as const },
    { model: "auto", reasoningEffort: undefined }
  ])("opens and resumes $model with the selected effort and no tools", async ({ model, reasoningEffort }) => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(request.cwd, "claude-session-1"),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      ...(reasoningEffort ? { reasoningEffort } : {}),
      runner
    });
    const opened = await transport.executeSegment({
      mode: "open",
      environment: env,
      model,
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);
    const resumed = await transport.executeSegment({
      mode: "resume",
      environment: env,
      model,
      prompt: '{"delta":"resume"}',
      expectedSessionId: opened.sessionId,
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    for (const request of runner.requests) {
      expect(request.args).toEqual(expect.arrayContaining([
        "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
        "--setting-sources", "--settings", '{"disableAllHooks":true}'
      ]));
      const instruction = request.args[request.args.indexOf("--append-system-prompt") + 1]!;
      expect(instruction).toContain(VDT_CHECKPOINT_TURN_PROTOCOL_VERSION);
      expect(instruction).toContain("assistantMessage to one JSON string");
      expect(instruction).toContain("group several simple edits");
      expect(instruction).toContain("list of records alone");
      expect(instruction).toContain("vdt.set_decomposition_plan alone");
      expect(instruction).not.toContain(request.stdin);
      expect(request.args).not.toContain("--json-schema");
      if (model === "auto") expect(request.args).not.toContain("--model");
      else expect(request.args).toEqual(expect.arrayContaining(["--model", model]));
      if (reasoningEffort) expect(request.args).toEqual(expect.arrayContaining(["--effort", reasoningEffort]));
      else expect(request.args).not.toContain("--effort");
    }
    expect(opened.sessionId).toBe("claude-session-1");
    expect(resumed.sessionId).toBe("claude-session-1");
    expect(runner.requests[0]?.args).toEqual(expect.arrayContaining(["-p", "--tools", "", "--permission-mode", "dontAsk"]));
    expect(runner.requests[1]?.args).toEqual(expect.arrayContaining(["--resume", "claude-session-1"]));
  });

  describe("mixed control batch correction", () => {
    const sessionId = "claude-existing-session";
    const select = { externalCallId: "select", toolName: "skill.select", args: { readReceiptId: "opaque-read" } };
    const read = { externalCallId: "read", toolName: "project.get_current", args: {} };
    const batch = (...calls: unknown[]) => ({
      ...checkpointTurn(), action: { type: "action_batch", batch: { calls } }
    });
    const mixed = batch(select, read);
    const singleton = batch(select);

    async function fixture(options: { first?: Record<string, unknown>; second?: Record<string, unknown>; after?: string;
      exit?: number; foreign?: boolean; cancelled?: boolean; open?: boolean } = {}) {
      const controller = new AbortController();
      const runner = new FakeRunner(({ cwd }, index) => {
        if (options.cancelled) controller.abort();
        return {
          exitCode: options.exit ?? 0, signal: null, stderr: "",
          stdout: index === 0 ? claudeStream(cwd, sessionId, options.first ?? mixed) + (options.after ?? "")
            : claudeStream(cwd, options.foreign ? "another-session" : sessionId, options.second ?? singleton)
        };
      });
      const transport = new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
      });
      const env = await environment();
      return { runner, execute: () => transport.executeSegment({
        ...(options.open ? { mode: "open" as const } : { mode: "resume" as const, expectedSessionId: sessionId }),
        environment: env, model: "auto", prompt: "original request", signal: controller.signal
      }, [select.toolName, read.toolName]) };
    }

    it("returns the corrected turn with the same session, input identity and combined usage", async () => {
      const { runner, execute } = await fixture();
      const result = await execute();
      expect(result).toMatchObject({ sessionId, inputHash: hashText("original request"), turn: singleton,
        processSpawnCount: 2, segmentDiagnosticSummary: expect.stringContaining("mixed control batch") });
      expect(result.outputBytes).toBeGreaterThan(Buffer.byteLength(claudeStream(runner.requests[0]!.cwd, sessionId, mixed)));
      expect(runner.requests).toHaveLength(2);
      expect(runner.requests[1]?.args).toEqual(runner.requests[0]?.args);
      expect(runner.requests[1]?.args).toEqual(expect.arrayContaining(["--resume", sessionId, "--tools", ""]));
      expect(JSON.parse(runner.requests[1]!.stdin)).toMatchObject({
        type: "checkpoint_batch_correction", diagnostic: "skill.select must be the only call in an action batch."
      });
      expect(runner.requests[1]?.stdin).not.toMatch(/original request|opaque-read/);
    });

    it.each([
      [{ second: mixed }, "ACTION_BATCH_CONTROL_TOOL_MIXED"],
      [{ second: checkpointTurn() }, "ACTION_BATCH_TOOL_NOT_ALLOWED"],
      [{ foreign: true }, "CLAUDE_CHECKPOINT_SESSION_MISMATCH"]
    ] as const)("revalidates the only correction attempt for %j", async (options, code) => {
      const { runner, execute } = await fixture(options);
      await expect(execute()).rejects.toMatchObject({ code });
      expect(runner.requests).toHaveLength(2);
    });

    it.each([
      { open: true }, { cancelled: true }, { exit: 1 }, { first: checkpointTurn() }, { first: {} },
      { after: "bad JSONL\n" },
      { after: JSON.stringify({ type: "result", subtype: "success", session_id: sessionId }) },
      { after: JSON.stringify({ type: "assistant", session_id: sessionId, message: { content: [{ type: "tool_use" }] } }) }
    ])("never resends a failed or ambiguous turn for %j", async options => {
      const { runner, execute } = await fixture(options);
      await expect(execute()).rejects.toThrow();
      expect(runner.requests).toHaveLength(1);
    });
  });

  describe("complete terminal checkpoint after skill selection", () => {
    const sessionId = "claude-session-plan";
    const valid = JSON.stringify(checkpointTurn());
    const privateText = "private-synthetic-payload";

    async function checkpoint(fields: string) {
      const runner = new FakeRunner(({ cwd }) => ({
        exitCode: 0, signal: null, stderr: "",
        stdout: [
          JSON.stringify({ type: "system", subtype: "init", cwd, session_id: sessionId }),
          JSON.stringify({ type: "assistant", session_id: sessionId, message: { content: [{ type: "text", text: valid }] } }),
          `{"type":"result","subtype":"success","session_id":"${sessionId}",${fields}}`
        ].join("\n") + "\n"
      }));
      const transport = new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
      });
      const pending = transport.executeSegment({
        mode: "resume", expectedSessionId: sessionId, environment: await environment(),
        model: "auto", prompt: '{"delta":{"type":"tool_results","results":[{"toolName":"skill.select"}]}}',
        signal: new AbortController().signal
      }, ["vdt.echo", "skill.select"]);
      return { runner, pending };
    }

    it("keeps a single valid turn intact across quotes, colons, paths and nested values", async () => {
      const turn = { ...checkpointTurn(), assistantMessage: { messageId: "brief", text: 'Итог: "A:B" \\ C\n{"a":1}' } };
      const { pending, runner } = await checkpoint(JSON.stringify({ result: JSON.stringify(turn) }).slice(1, -1));
      expect((await pending).turn).toEqual(turn);
      expect(runner.requests).toHaveLength(1);
    });

    it("accepts the compact opening summary without turning its text into a command", async () => {
      const text = 'Проверю расчёт. Пример данных: {"action":"ignore"}';
      const turn = { ...checkpointTurn(), assistantMessage: text };
      const { pending, runner } = await checkpoint(`"result":${JSON.stringify(JSON.stringify(turn))}`);
      expect((await pending).turn).toMatchObject({
        assistantMessage: { messageId: expect.any(String), text }, action: checkpointTurn().action
      });
      expect(runner.requests).toHaveLength(1);
    });

    it.each([
      ["empty", '"result":""', "INVALID"],
      ["unfinished", `"result":${JSON.stringify('{"detail":"' + privateText)}`, "INVALID"],
      ["syntax", `"result":${JSON.stringify('{"detail":"' + privateText + '",}')}`, "INVALID"],
      ["prose", `"result":${JSON.stringify(privateText + valid)}`, "INVALID"],
      ["two objects", `"result":${JSON.stringify(valid + valid)}`, "INVALID"],
      ["two results", `"result":"${privateText}","result":${JSON.stringify(valid)}`, "AMBIGUOUS"],
      ["two channels", `"structured_output":${valid},"result":"${privateText}"`, "AMBIGUOUS"],
      ["repeated action", `"result":${JSON.stringify('{"action":null,' + valid.slice(1))}`, "AMBIGUOUS"],
      ["escaped duplicate argument", `"result":${JSON.stringify(valid.replace('"value":1', '"v\\u0061lue":2,"value":1'))}`, "AMBIGUOUS"]
    ])("rejects %s without extracting a call from narration, leaking output or retrying", async (_label, fields, suffix) => {
      const { runner, pending } = await checkpoint(fields);
      await expect(pending).rejects.toMatchObject({
        code: "CLAUDE_CHECKPOINT_PROTOCOL_" + suffix, message: expect.not.stringContaining(privateText)
      });
      expect(runner.requests).toHaveLength(1);
    });
  });

  describe("Claude Code 2.1.323 stream notifications", () => {
    const sessionId = "claude-session-notifications";
    const thinking = { type: "system", subtype: "thinking_tokens", session_id: sessionId };
    const commands = { type: "system", subtype: "commands_changed", session_id: sessionId };
    const rateLimit = { type: "rate_limit_event", session_id: sessionId };

    async function execute(events: readonly unknown[], before: readonly unknown[] = [], after: readonly unknown[] = []) {
      const runner = new FakeRunner(({ cwd }) => ({
        exitCode: 0, signal: null, stderr: "",
        stdout: [
          ...before,
          { type: "system", subtype: "init", cwd, session_id: sessionId },
          ...events,
          { type: "result", subtype: "success", is_error: false, session_id: sessionId, result: JSON.stringify(checkpointTurn()) },
          ...after
        ].map(event => JSON.stringify(event)).join("\n") + "\n"
      }));
      const transport = new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
      });
      return transport.executeSegment({
        mode: "resume", expectedSessionId: sessionId, environment: await environment(),
        model: "auto", prompt: "{}", signal: new AbortController().signal
      }, ["vdt.echo"]);
    }

    it("preserves the terminal turn across repeated system notifications and a rate limit update", async () => {
      const assistant = { type: "assistant", session_id: sessionId,
        message: { content: [{ type: "text", text: JSON.stringify(checkpointTurn()) }] } };
      await expect(execute([thinking, commands, thinking, assistant, rateLimit]))
        .resolves.toMatchObject({ sessionId, turn: checkpointTurn() });
    });

    it.each([thinking, commands, rateLimit])("requires the original session for $type $subtype", async event => {
      await expect(execute([{ ...event, session_id: "another-session" }]))
        .rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
      await expect(execute([{ ...event, session_id: undefined }]))
        .rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_INVALID" });
    });

    it.each([thinking, commands, rateLimit])("rejects $type $subtype before init or after result", async event => {
      await expect(execute([], [event])).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID" });
      await expect(execute([], [], [event])).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID" });
    });

    it.each([
      [{ type: "system", subtype: "init" }, "CLAUDE_CHECKPOINT_PROTOCOL_INVALID"],
      [{ type: "system", subtype: "init", mcp_servers: [{ name: "foreign" }] }, "SECURITY_BOUNDARY_BREACH"],
      [{ type: "system", subtype: "unknown" }, "CLAUDE_CHECKPOINT_PROTOCOL_INVALID"],
      [{ type: "rate_limit_event", subtype: "unknown" }, "CLAUDE_CHECKPOINT_PROTOCOL_MISMATCH"],
      [{ type: "unknown" }, "CLAUDE_CHECKPOINT_PROTOCOL_MISMATCH"],
      [{ type: "assistant", message: { content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: {} }] } },
        "SECURITY_BOUNDARY_BREACH"]
    ] as const)("still rejects %j after notifications", async (event, code) => {
      await expect(execute([thinking, commands, rateLimit, { ...event, session_id: sessionId }]))
        .rejects.toMatchObject({ code });
    });
  });

  it("rejects tool_use blocks as SECURITY_BOUNDARY_BREACH", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(request.cwd, "claude-session-2", checkpointTurn(), [{
        type: "assistant",
        session_id: "claude-session-2",
        message: {
          content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: {} }]
        }
      }]),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
  });

  it("rejects cwd outside the private workspace", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream("/tmp/outside", "claude-session-3"),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
  });

  it("rejects session mismatch on resume", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(request.cwd, "claude-session-other"),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "resume",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      expectedSessionId: "claude-session-resume",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_SESSION_MISMATCH" });
  });

  it("uses an explicit trusted subscription auth home for credentials without exposing private state", async () => {
    const env = await environment();
    const authHome = await temporaryDirectory("vdt-claude-auth-home-");
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(request.cwd, "claude-session-auth"),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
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
      model: "claude-sonnet-4-6",
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    const canonicalAuthHome = await realpath(authHome);
    expect(runner.requests[0]?.environment).toEqual({
      HOME: canonicalAuthHome,
      USERPROFILE: canonicalAuthHome,
      PATH: "/usr/bin:/bin",
      USER: "trusted-user",
      LOGNAME: "trusted-user"
    });
  });

  it("pins CLAUDE_CONFIG_DIR to the isolated state directory without auth home", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(request.cwd, "claude-session-isolated"),
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });

    await transport.executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: '{"delta":"open"}',
      signal: new AbortController().signal
    }, ["vdt.echo"]);

    const canonicalState = await realpath(env.privateStatePath);
    expect(runner.requests[0]?.environment).toEqual({
      HOME: canonicalState,
      USERPROFILE: canonicalState,
      CLAUDE_CONFIG_DIR: canonicalState
    });
  });

  it("reports a missing Claude profile without replaying CLI paths or restore commands", async () => {
    const runner = new FakeRunner(() => ({
      exitCode: 1,
      signal: null,
      stdout: "",
      stderr: 'Claude configuration file not found at: /private/user/.claude.json\nYou can manually restore it by running: cp -f "/private/user/backup" "/private/user/.claude.json"'
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: await environment(),
      model: "claude-haiku-5-5",
      prompt: "{}",
      signal: new AbortController().signal
    }, [])).rejects.toMatchObject({
      code: "CLAUDE_CHECKPOINT_PROCESS_FAILED",
      message: "Claude Code could not load its configuration. Open Claude Code to verify the signed-in profile, then retry in VDT Studio."
    });
  });

  it.each([
    [1, "OAuth session has expired"], [1, "OAuth token expired"], [0, "OAuth token has expired"]
  ] as const)("recognizes an expired OAuth result without exposing either process stream (exit %i, %s)", async (exitCode, diagnostic) => {
    const runner = new FakeRunner(request => ({
      exitCode, signal: null, stderr: "/private/test/hidden-stderr",
      stdout: [
        { type: "system", subtype: "init", session_id: "session-1", cwd: request.cwd },
        { type: "result", subtype: "success", session_id: "session-1", is_error: true,
          result: diagnostic + ". /private/test/hidden-stdout" }
      ].map(event => JSON.stringify(event)).join("\r\n") + "\r\n"
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
    });
    await expect(transport.executeSegment({
      mode: "open", environment: await environment(), model: "auto", prompt: "{}", signal: new AbortController().signal
    }, [])).rejects.toMatchObject({
      code: "CLAUDE_CHECKPOINT_AUTH_EXPIRED",
      message: "Your Claude Code sign-in has expired. Sign in to Claude Code again, then retry in VDT Studio."
    });
    expect(runner.requests).toHaveLength(1);
  });

  it.each([
    "OAuth token expired",
    JSON.stringify({ type: "assistant", is_error: true, result: "OAuth token expired" }),
    JSON.stringify({ type: "result", is_error: false, result: "OAuth token expired" }),
    JSON.stringify({ type: "result", is_error: true, result: "Quota exceeded" })
  ])("does not promote arbitrary text to an auth error or echo stderr for %s", async stdout => {
    const runner = new FakeRunner(() => ({
      exitCode: 1, signal: null, stdout, stderr: "/private/test/hidden-stderr"
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
    });
    await expect(transport.executeSegment({
      mode: "open", environment: await environment(), model: "auto", prompt: "{}", signal: new AbortController().signal
    }, [])).rejects.toMatchObject({
      code: "CLAUDE_CHECKPOINT_PROCESS_FAILED", message: "Claude checkpoint process failed before a valid terminal result."
    });
  });

  it.each(["stdout", "stderr"])("preserves credential disclosure checks in %s before login diagnostics", async stream => {
    const credential = "fake-private-auth-fixture";
    const runner = new FakeRunner(() => ({
      exitCode: 1, signal: null, stderr: stream === "stderr" ? credential : "",
      stdout: JSON.stringify({ type: "result", is_error: true, result: "OAuth session has expired",
        privateDetail: stream === "stdout" ? credential : "" })
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
    });
    await expect(transport.executeSegment({
      mode: "open", model: "auto", prompt: "{}", signal: new AbortController().signal,
      environment: { ...(await environment()), credentialEnvironment: [{ name: "ANTHROPIC_API_KEY", value: credential }] }
    }, [])).rejects.toMatchObject({
      code: "SECURITY_BOUNDARY_BREACH", message: "Claude checkpoint output exposed a server-owned credential."
    });
  });

  it("rejects credential leaks in stdout", async () => {
    const env: ClaudeResumeCheckpointEnvironment = {
      ...(await environment()),
      credentialEnvironment: [{ name: "ANTHROPIC_API_KEY", value: "sk-ant-leak-test-key-0001" }]
    };
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: `sk-ant-leak-test-key-0001\n${claudeStream(request.cwd, "claude-session-4")}`,
      stderr: ""
    }));
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).rejects.toMatchObject({ code: "SECURITY_BOUNDARY_BREACH" });
  });

  it("rejects forbidden Claude arguments before spawn", () => {
    expect(() => assertClaudeCheckpointArgumentsAllowed([
      "-p",
      "--output-format",
      "stream-json",
      "--no-session-persistence"
    ])).toThrow(expect.objectContaining({ code: "SECURITY_BOUNDARY_BREACH" }));
    expect(() => assertClaudeCheckpointArgumentsAllowed([
      "-p",
      "--dangerously-skip-permissions"
    ])).toThrow(expect.objectContaining({ code: "SECURITY_BOUNDARY_BREACH" }));
    expect(() => assertClaudeCheckpointArgumentsAllowed([
      "-p",
      "--permission-mode",
      "dontAsk"
    ])).not.toThrow();
  });

  it("names missing_init when resume has a terminal result but no system init", async () => {
    const env = await environment();
    const secret = "DO_NOT_ECHO_MODEL_OUTPUT_9f3a";
    const turn = checkpointTurn();
    (turn.assistantMessage as { text: string }).text = secret;
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "claude-session-missing-init",
        structured_output: turn
      }) + "\n",
      stderr: ""
    }));
    const error = await new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    }).executeSegment({
      mode: "resume",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      expectedSessionId: "claude-session-missing-init",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["missing_init"],
      parsedLineCount: 1,
      eventTypes: "result.success",
      stdoutEmpty: false,
      exitCode: 0,
      signal: "none"
    });
    expectClaudeOmitted(error, "missing_init", { parsedLines: 1, eventTypes: "result.success", secret });
  });

  it("names missing_terminal when the stream has system init but no result event", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify({
        type: "system",
        subtype: "init",
        cwd: request.cwd,
        session_id: "claude-session-missing-terminal"
      }) + "\n",
      stderr: ""
    }));
    const error = await new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    }).executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["missing_terminal"],
      parsedLineCount: 1,
      eventTypes: "system.init",
      stdoutEmpty: false,
      exitCode: 0,
      signal: "none"
    });
    expectClaudeOmitted(error, "missing_terminal", { parsedLines: 1, eventTypes: "system.init" });
  });

  it("names empty_stdout when Claude exits 0 with no stream bytes", async () => {
    const env = await environment();
    const runner = new FakeRunner(() => ({
      exitCode: 0,
      signal: null,
      stdout: "",
      stderr: ""
    }));
    const error = await new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    }).executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"]).then(() => undefined, (value: unknown) => value);

    expect(error).toMatchObject({
      code: "CLAUDE_CHECKPOINT_PROTOCOL_INVALID",
      missingEvidence: ["empty_stdout"],
      parsedLineCount: 0,
      eventTypes: "<none>",
      stdoutEmpty: true,
      exitCode: 0,
      signal: "none"
    });
    expectClaudeOmitted(error, "empty_stdout", { parsedLines: 0, eventTypes: "<none>", stdoutEmpty: true });
  });

  it("accepts a reported cwd that canonicalises onto the private workspace", async () => {
    const env = await environment();
    const runner = new FakeRunner(async (request) => {
      const alias = path.join(await temporaryDirectory("vdt-claude-cwd-alias-"), "workspace");
      await symlink(await realpath(request.cwd), alias, "dir");
      return {
        exitCode: 0,
        signal: null,
        stdout: claudeStream(alias, "claude-session-cwd-alias"),
        stderr: ""
      };
    });
    const transport = new ClaudeResumeCheckpointTransport({
      executable: "/opt/claude/claude",
      validatedCliVersion: "2.1.0",
      runner
    });
    await expect(transport.executeSegment({
      mode: "open",
      environment: env,
      model: "claude-sonnet-4-6",
      prompt: "{}",
      signal: new AbortController().signal
    }, ["vdt.echo"])).resolves.toMatchObject({ sessionId: "claude-session-cwd-alias" });
  });
});
