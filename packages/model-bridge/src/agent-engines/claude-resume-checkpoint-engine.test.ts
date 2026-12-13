import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentEngineEvent,
  AgentEngineHost,
  AgentSessionBinding,
  VdtGatewayToolCall,
  VdtGatewayToolResult
} from "@vdt-studio/vdt-agent-runtime";
import { afterEach, describe, expect, it } from "vitest";
import { VDT_CHECKPOINT_TURN_PROTOCOL_VERSION } from "./persistent-cli-checkpoint-canaries";
import { parseCheckpointTurn } from "./checkpoint-turn";
import {
  ClaudeResumeCheckpointEngine,
  claudeResumeCheckpointCapabilityHash
} from "./claude-resume-checkpoint-engine";
import {
  ClaudeResumeCheckpointTransport,
  type ClaudeResumeCheckpointEnvironment
} from "./claude-resume-checkpoint-transport";
import type { CheckpointProcessRequest, CheckpointProcessResult, CheckpointProcessRunner } from "./checkpoint-transport-common";
import type { CheckpointProposalPlan, ResumeCheckpointEnvironment } from "./resume-checkpoint-engine-core";

const TOOL_CATALOG_HASH = `sha256:${"b".repeat(64)}`;
const temporaryDirectories: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function hashText(value: string): string {
  return `sha256:${createHash("sha256").update(value, "utf8").digest("hex")}`;
}

function turn(action: unknown, assistantMessage: unknown = null): Record<string, unknown> {
  return {
    protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
    assistantMessage,
    action
  };
}

function claudeStream(cwd: string, sessionId: string, turn: Record<string, unknown>): string {
  return [
    { type: "system", subtype: "init", cwd, session_id: sessionId },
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

class EmptyRunner implements CheckpointProcessRunner {
  run(): Promise<CheckpointProcessResult> {
    return Promise.resolve({ exitCode: 0, signal: null, stdout: "", stderr: "" });
  }
}

async function environment(): Promise<ClaudeResumeCheckpointEnvironment> {
  return {
    environmentId: "claude-env",
    privateWorkspacePath: await temporaryDirectory("vdt-claude-engine-workspace-"),
    privateStatePath: await temporaryDirectory("vdt-claude-engine-state-"),
    forbiddenRoots: [await temporaryDirectory("vdt-claude-engine-forbidden-")]
  };
}

function bindingFor(engine: ClaudeResumeCheckpointEngine): AgentSessionBinding {
  return {
    schemaVersion: 2,
    bindingId: "binding-claude",
    runId: "run-1",
    projectId: "project-1",
    executionProfile: "external_cli_agent",
    engineId: engine.capability.engineId,
    engineAdapterId: engine.capability.engineAdapterId,
    backendId: engine.capability.backendId,
    modelId: "claude-sonnet-4-6",
    protocolVersion: engine.capability.protocolVersion,
    cliVersion: engine.capability.cli.version,
    toolIsolation: "unverified",
    qualificationStatus: "unverified",
    capabilityEvidenceHash: null,
    settingsHash: TOOL_CATALOG_HASH,
    capabilityProfileHash: claudeResumeCheckpointCapabilityHash(engine.capability),
    toolCatalogHash: TOOL_CATALOG_HASH,
    externalSessionId: null,
    sessionEpoch: 1,
    boundAt: "2026-08-26T10:00:00.000Z"
  };
}

function gatewayResult(call: VdtGatewayToolCall, input: Partial<VdtGatewayToolResult> = {}): VdtGatewayToolResult {
  return {
    externalCallId: call.externalCallId,
    toolName: call.toolName,
    status: "succeeded",
    resultCode: "OK",
    resultHash: hashText(`${call.externalCallId}:${call.toolName}`),
    payload: { ok: true },
    ...input
  };
}

async function collect(events: AsyncIterable<AgentEngineEvent>): Promise<AgentEngineEvent[]> {
  const output: AgentEngineEvent[] = [];
  for await (const event of events) output.push(event);
  return output;
}

describe("run-scoped Claude checkpoint proposals", () => {
  const nonce = "0123456789abcdef0123456789abcdef";
  const sessionId = "claude-proposal-session";
  const context = { brief: "Set the price to 12 USD." };
  const compact = JSON.stringify({ candidate: "price", value: 12 });
  const offer = { externalCallId: "offer", toolName: "private.propose", args: { value: 12 } };
  const write = { externalCallId: "write", toolName: "vdt.update_node", args: { nodeId: "price", patch: { value: 12 } } };
  const finish = { externalCallId: "finish", toolName: "run.request_finish", args: {} };
  const inspect = { externalCallId: "inspect", toolName: "vdt.inspect", args: {} };
  const allowedToolNames = [write.toolName, finish.toolName, inspect.toolName];
  const receipt = { receiptId: "receipt-1", receiptHash: hashText("receipt-1") };
  const verifiedFinalText = "The verified price is 12 USD.";

  function batch(call: VdtGatewayToolCall, text?: string) {
    return {
      protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
      assistantMessage: text ? { messageId: "opening", text } : null,
      action: { type: "action_batch", batch: { calls: [call] } }
    } as const;
  }

  async function open(options: {
    rejectOffer?: boolean;
    forwardOffer?: boolean;
    invalidOffer?: boolean;
    cancelDuringProjection?: boolean;
    finishResult?: Partial<VdtGatewayToolResult>;
    maxSegments?: number;
  } = {}) {
    const env = await environment();
    const controller = new AbortController();
    const calls: VdtGatewayToolCall[] = [];
    const recoveries: Array<string | undefined> = [];
    const privateTurn = batch(options.invalidOffer ? write : offer, "Private unverified candidate.");
    const runner = new FakeRunner((request, index) => {
      if (index >= (options.maxSegments ?? 2)) throw new Error("Unexpected additional inference.");
      return {
        exitCode: 0, signal: null, stderr: "",
        stdout: claudeStream(request.cwd, sessionId, index === 0 ? privateTurn : batch(inspect, "Checking the full tree."))
      };
    });
    const plan: CheckpointProposalPlan = {
      async open(infer) {
        const proposed = await infer(compact, offer.toolName);
        expect(proposed).toEqual(privateTurn);
        if (options.rejectOffer) return undefined;
        return options.forwardOffer ? proposed : batch(write, "Checking the price update.");
      },
      async next(results) {
        if (results[0]?.externalCallId !== write.externalCallId) return undefined;
        expect(results).toEqual([gatewayResult(write)]);
        if (options.cancelDuringProjection) controller.abort();
        return batch(finish);
      }
    };
    const engine = new ClaudeResumeCheckpointEngine({
      transport: new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude", validatedCliVersion: "2.1.323", runner
      }),
      cliVersion: "2.1.323", toolCatalogHash: TOOL_CATALOG_HASH, allowedToolNames,
      sessionEnvironmentFactory: ({ recovery, workspaceNonce }): ResumeCheckpointEnvironment => {
        if (!recovery) return { ...env, workspaceNonce: nonce, proposalPlan: plan };
        recoveries.push(workspaceNonce);
        return { ...env, workspaceNonce: nonce };
      },
      resolveBinding: (): AgentSessionBinding => ({ ...bindingFor(engine), externalSessionId: sessionId }),
      ...(options.maxSegments ? { maxSegments: options.maxSegments } : {}),
      enableUnverifiedCanary: true
    });
    const host: AgentEngineHost = {
      signal: controller.signal,
      executeTool: async call => {
        calls.push(call);
        if (call.toolName === inspect.toolName) return gatewayResult(call, { status: "waiting_approval" });
        if (call.toolName === finish.toolName) return gatewayResult(call, {
          resultCode: "FINISH_VERIFIED", payload: { ...receipt, verifiedFinalText }, ...options.finishResult
        });
        return gatewayResult(call);
      }
    };
    const session = await engine.openSession({
      binding: bindingFor(engine), initialContext: context, initialContextHash: hashText(JSON.stringify(context))
    }, host);
    return { engine, session, host, runner, calls, recoveries, privateTurn };
  }

  it("projects one private inference into a write and a finish, then publishes only the verified receipt text", async () => {
    const { session, runner, calls, privateTurn } = await open();
    const events = await collect(session.events());
    expect(runner.requests.map(request => request.stdin)).toEqual([compact]);
    expect(calls).toEqual([write, finish]);
    expect(events).toEqual([
      expect.objectContaining({ type: "assistant_message", text: "Checking the price update." }),
      { type: "checkpoint_requested", reason: "claude_action_batch_completed" },
      { type: "checkpoint_requested", reason: "claude_action_batch_completed" },
      expect.objectContaining({ type: "final", finishReceiptId: receipt.receiptId, text: verifiedFinalText })
    ]);
    expect(await session.checkpoint()).toMatchObject({
      externalSessionId: sessionId, finishReceipt: { ...receipt, state: "verified" },
      lastConfirmedInput: { contentHash: hashText(compact), cursor: expect.stringContaining(`:warm-${nonce}:input:1`) },
      lastConfirmedOutput: { contentHash: hashText(JSON.stringify(privateTurn)), cursor: expect.stringContaining(`:warm-${nonce}:output:1`) }
    });
    await session.close();
  });

  it("restores the same warm workspace nonce and resumes from both confirmed cursors without replaying a write", async () => {
    const { session, engine, runner, calls, host, recoveries } = await open();
    for await (const event of session.events()) if (event.type === "checkpoint_requested") break;
    const checkpoint = await session.checkpoint();
    await session.close();
    const resumed = await engine.resumeSession(checkpoint, host);
    expect(recoveries).toEqual([nonce]);
    await collect(resumed.events());
    expect(calls).toEqual([write, inspect]);
    expect(runner.requests).toHaveLength(2);
    expect(runner.requests[1]?.args.slice(-2)).toEqual(["--resume", sessionId]);
    expect(JSON.parse(runner.requests[1]!.stdin).delta).toMatchObject({
      type: "recovery", checkpoint: {
        lastConfirmedInput: checkpoint.lastConfirmedInput, lastConfirmedOutput: checkpoint.lastConfirmedOutput
      }
    });
    await resumed.close();
  });

  it.each(["lastConfirmedInput", "lastConfirmedOutput"] as const)("rejects mismatched warm nonce in %s before recovery inference", async key => {
    const { engine, session, runner, host } = await open();
    const checkpoint = await session.checkpoint();
    await session.close();
    const prior = checkpoint[key]!;
    await expect(engine.resumeSession({
      ...checkpoint, [key]: { ...prior, cursor: prior.cursor.replace(nonce, "e".repeat(32)) }
    }, host)).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_ENVIRONMENT_MISMATCH" });
    expect(runner.requests).toHaveLength(1);
  });

  it("resumes the full original task on the same Claude session when the host rejects the proposal", async () => {
    const { session, runner, calls } = await open({ rejectOffer: true });
    const events = await collect(session.events());
    expect(runner.requests).toHaveLength(2);
    expect(runner.requests[0]?.stdin).toBe(compact);
    expect(runner.requests[1]?.args.slice(-2)).toEqual(["--resume", sessionId]);
    expect(JSON.parse(runner.requests[1]!.stdin)).toMatchObject({
      toolCatalog: { names: allowedToolNames }, delta: { type: "initial_context", context }
    });
    expect(calls).toEqual([inspect]);
    expect(events[0]).toMatchObject({ type: "assistant_message", text: "Checking the full tree." });
    expect(await session.checkpoint()).toMatchObject({
      activeExchange: { exchangeId: "claude-segment-2", stableCallKey: "claude-segment-2", state: "completed" },
      lastConfirmedInput: { cursor: expect.stringContaining(`:warm-${nonce}:input:2`) },
      lastConfirmedOutput: { cursor: expect.stringContaining(`:warm-${nonce}:output:2`) }
    });
    await session.close();
  });

  it("counts the rejected offer against the segment limit before resuming the full task", async () => {
    await expect(open({ rejectOffer: true, maxSegments: 1 })).rejects.toMatchObject({
      code: "MAX_CLAUDE_CHECKPOINT_SEGMENTS_EXCEEDED"
    });
  });

  it("refuses a direct write in the private model reply without a second inference", async () => {
    const { session, runner, calls } = await open({ invalidOffer: true });
    expect(await collect(session.events())).toEqual([
      expect.objectContaining({ type: "transport_error", code: "ACTION_BATCH_TOOL_NOT_ALLOWED" })
    ]);
    expect(calls).toEqual([]);
    expect(runner.requests.map(request => request.stdin)).toEqual([compact]);
    expect(await session.checkpoint()).toMatchObject({
      activeExchange: { exchangeId: "claude-segment-1", state: "ambiguous" },
      lastConfirmedInput: { contentHash: hashText(compact) }
    });
    await session.close();
  });

  it.each([
    { resultCode: "FINISH_VERIFIED", payload: { verifiedFinalText } },
    { resultCode: "OK", payload: { ...receipt, verifiedFinalText } }
  ])("withholds the projected final without a verified receipt and code ($resultCode)", async finishResult => {
    const { session, runner, calls } = await open({ finishResult });
    const events = await collect(session.events());
    expect(events.some(event => event.type === "final")).toBe(false);
    expect(calls).toEqual([write, finish, inspect]);
    expect(runner.requests).toHaveLength(2);
    expect(runner.requests[1]?.args.slice(-2)).toEqual(["--resume", sessionId]);
    expect(JSON.parse(runner.requests[1]!.stdin)).toMatchObject({
      originalTask: { delta: { context } },
      delta: { type: "tool_results", results: [{ externalCallId: finish.externalCallId, ...finishResult }] }
    });
    await session.close();
  });

  it("never grants the private proposal tool Gateway authority", async () => {
    const { session, calls } = await open({ forwardOffer: true });
    await expect(collect(session.events())).rejects.toMatchObject({ code: "CLAUDE_CHECKPOINT_TOOL_NOT_ALLOWED" });
    expect(calls).toEqual([]);
    await session.close();
  });

  it("checks cancellation again when a projection resolves", async () => {
    const { session, runner, calls } = await open({ cancelDuringProjection: true });
    const events = await collect(session.events());
    expect(calls).toEqual([write]);
    expect(events.map(event => event.type)).toEqual(["assistant_message", "checkpoint_requested"]);
    expect(runner.requests).toHaveLength(1);
    await session.close();
  });

  it("allows cancellation after the opening message and before the projected write", async () => {
    const { session, calls } = await open();
    for await (const event of session.events()) {
      if (event.type === "assistant_message") await session.cancel("cancelled");
    }
    expect(calls).toEqual([]);
    await session.close();
  });

  it("respects cancellation at the finish checkpoint before publishing a final", async () => {
    const { session, calls } = await open();
    const events: AgentEngineEvent[] = [];
    for await (const event of session.events()) {
      events.push(event);
      if (event.type === "checkpoint_requested" && calls.length === 2) await session.cancel("cancelled");
    }
    expect(calls).toEqual([write, finish]);
    expect(events.map(event => event.type)).toEqual(["assistant_message", "checkpoint_requested", "checkpoint_requested"]);
    await session.close();
  });
});

describe("ClaudeResumeCheckpointEngine", () => {
  it("exposes claude_subscription capability and is default-off", async () => {
    const env = await environment();
    const engine = new ClaudeResumeCheckpointEngine({
      transport: new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude",
        validatedCliVersion: "2.1.0",
        runner: new EmptyRunner()
      }),
      cliVersion: "2.1.0",
      toolCatalogHash: TOOL_CATALOG_HASH,
      allowedToolNames: ["vdt.echo"],
      sessionEnvironmentFactory: () => env,
      resolveBinding: async () => { throw new Error("unused"); }
    });
    expect(engine.capability).toMatchObject({
      backendId: "claude_subscription",
      engineAdapterId: "claude-resume-checkpoint-v1",
      toolIsolation: "unverified",
      qualification: { status: "unverified" }
    });
    await expect(engine.openSession({
      binding: bindingFor(engine),
      initialContext: { brief: "blocked" },
      initialContextHash: TOOL_CATALOG_HASH
    }, { signal: new AbortController().signal, executeTool: async () => ({}) as never }))
      .rejects.toMatchObject({ code: "EXTERNAL_ENGINE_NOT_QUALIFIED" });
  });

  it.each([
    { tool: "vdt.echo", admitted: true, status: "succeeded", showsPlan: false },
    { tool: "skill.select", admitted: false, status: "succeeded", showsPlan: false },
    { tool: "skill.select", admitted: true, status: "failed", showsPlan: false },
    { tool: "skill.select", admitted: true, status: "succeeded", showsPlan: true },
    { tool: "skill.select", admitted: true, status: "replayed", showsPlan: true }
  ] as const)("runs $tool ($status), shows only an admitted plan example ($admitted), and pauses on user.ask", async ({ tool, admitted, status, showsPlan }) => {
    const env = await environment();
    const executed: VdtGatewayToolCall[] = [];
    const runner = new FakeRunner((request, index) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(
        request.cwd,
        "claude-session-open",
        turn(
          index === 0
            ? {
                type: "action_batch",
                batch: {
                  calls: [{ externalCallId: "call-first", toolName: tool, args: { value: 1 } }]
                }
              }
            : {
                type: "action_batch",
                batch: {
                  calls: [{
                    externalCallId: "question-1",
                    toolName: "user.ask",
                    args: {
                      questions: [{
                        id: "fleet-size",
                        question: "How many trucks should be modeled?",
                        reason: "The fleet size is required for the branch.",
                        required: true,
                        answerKind: "number"
                      }]
                    }
                  }]
                }
              },
          index === 0 ? { messageId: "message-open", text: "I will inspect the VDT graph." } : null
        )
      ),
      stderr: ""
    }));
    const engine = new ClaudeResumeCheckpointEngine({
      transport: new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude",
        validatedCliVersion: "2.1.0",
        runner
      }),
      cliVersion: "2.1.0",
      toolCatalogHash: TOOL_CATALOG_HASH,
      allowedToolNames: [tool, "user.ask", ...(admitted ? ["vdt.set_decomposition_plan"] : [])],
      sessionEnvironmentFactory: () => env,
      resolveBinding: async () => { throw new Error("unused"); },
      enableUnverifiedCanary: true,
      now: () => "2026-08-26T10:00:00.000Z",
      idFactory: () => "checkpoint-id"
    });
    const host: AgentEngineHost = {
      signal: new AbortController().signal,
      executeTool: async (call) => {
        executed.push(call);
        return call.toolName === "user.ask"
          ? gatewayResult(call, { status: "waiting_user", resultCode: "QUESTION_REQUIRED" })
          : gatewayResult(call, { status });
      }
    };
    const context = { brief: "claude-open-fixture" };
    const session = await engine.openSession({
      binding: bindingFor(engine),
      initialContext: context,
      initialContextHash: hashText(JSON.stringify(context))
    }, host);
    const events = await collect(session.events());

    expect(executed.map((call) => call.toolName)).toEqual([tool, "user.ask"]);
    expect(runner.requests).toHaveLength(2);
    expect(JSON.parse(runner.requests[0]!.stdin)).not.toHaveProperty("planFormat");
    expect(JSON.parse(runner.requests[0]!.stdin).constraints.example.action).toEqual({
      type: "action_batch", calls: [{ externalCallId: "unique-call-1", toolName: "skill.list", args: {} }]
    });
    const { planFormat } = JSON.parse(runner.requests[1]!.stdin);
    if (showsPlan) {
      const plan = parseCheckpointTurn(JSON.stringify(planFormat.example), {
        protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
        allowedToolNames: ["vdt.set_decomposition_plan"], errorPrefix: "CLAUDE_CHECKPOINT"
      });
      expect(plan.action).toMatchObject({ type: "action_batch", batch: { calls: [
        { toolName: "vdt.set_decomposition_plan", args: { plan: { version: 1, nodes: expect.any(Array) } } }
      ] } });
    } else expect(planFormat).toBeUndefined();
    expect(events.map((event) => event.type)).toEqual([
      "assistant_message",
      "checkpoint_requested",
      "checkpoint_requested",
      "question"
    ]);
    expect(events[0]).toMatchObject({
      type: "assistant_message",
      text: "I will inspect the VDT graph."
    });
    expect(session.binding.externalSessionId).toBe("claude-session-open");
  });

  it("ends a mixed run.request_finish first turn in a diagnosable transport_error", async () => {
    const env = await environment();
    const runner = new FakeRunner((request) => ({
      exitCode: 0,
      signal: null,
      stdout: claudeStream(
        request.cwd,
        "claude-session-mixed",
        turn({
          type: "action_batch",
          batch: {
            calls: [
              { externalCallId: "echo-1", toolName: "vdt.echo", args: { value: 1 } },
              { externalCallId: "finish-1", toolName: "run.request_finish", args: {} }
            ]
          }
        }, { messageId: "message-open", text: "I will inspect the VDT graph." })
      ),
      stderr: ""
    }));
    const engine = new ClaudeResumeCheckpointEngine({
      transport: new ClaudeResumeCheckpointTransport({
        executable: "/opt/claude/claude",
        validatedCliVersion: "2.1.0",
        runner
      }),
      cliVersion: "2.1.0",
      toolCatalogHash: TOOL_CATALOG_HASH,
      allowedToolNames: ["vdt.echo", "run.request_finish"],
      sessionEnvironmentFactory: () => env,
      resolveBinding: async () => { throw new Error("unused"); },
      enableUnverifiedCanary: true
    });
    const session = await engine.openSession({
      binding: bindingFor(engine),
      initialContext: { brief: "mixed-open" },
      initialContextHash: hashText(JSON.stringify({ brief: "mixed-open" }))
    }, {
      signal: new AbortController().signal,
      executeTool: async () => {
        throw new Error("executeTool must not run on a mixed first turn.");
      }
    });
    const events = await collect(session.events());
    expect(session.binding.externalSessionId).toBe("claude-session-mixed");
    expect(events).toEqual([{
      type: "transport_error",
      code: "ACTION_BATCH_CONTROL_TOOL_MIXED",
      message: "run.request_finish must be the only call in an action batch.",
      retryable: true
    }]);
  });
});
