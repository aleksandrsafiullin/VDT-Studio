import { readdir, open, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { codexCheckpointInstructions, CodexAppServer, createCodexCheckpointHome } from "./codex-app-server";
import { parseCodexVersionOutput } from "../subscription-cli/codex/version";
import { isCheckpointReasoningEffort, type ReasoningEffort } from "../subscription-cli/reasoning";
import path from "node:path";
import {
  codexItemDiagnosticText,
  omittedCheckpointStreamEvidence,
  recordCheckpointEventType,
  resolveCodexItemType,
  safeProtocolLabel,
  summarizeCodexItemDiagnostics
} from "./checkpoint-protocol-reporting";
import { selectCheckpointTurnFromAgentMessages } from "./checkpoint-turn";
import { codexCheckpointOutputSchema, decodeCodexCheckpointWire } from "./codex-output-schema";
import {
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_PROMPT_BYTES,
  DEFAULT_TIMEOUT_MS,
  NodeCheckpointProcessRunner,
  assertPrivateCheckpointEnvironment,
  assertSessionId,
  byteLength,
  checkpointTransportError,
  containsCredentialLeak,
  hashText,
  attachSessionIdToError,
  invokeCountedCheckpointRunner,
  positiveInteger,
  sanitizeProcessMessage,
  errorCodeOf,
  sessionIdFromError,
  wrapSpawnCountingRunner,
  type CheckpointCredentialEnvironmentEntry,
  type CheckpointProcessRequest,
  type CheckpointProcessResult,
  type CheckpointProcessRunner,
  type CheckpointPrivateEnvironment,
  type SpawnCountableRunner
} from "./checkpoint-transport-common";
import {
  CODEX_CHECKPOINT_PROTOCOL_VERSION,
  VDT_CHECKPOINT_TURN_PROTOCOL_VERSION
} from "./persistent-cli-checkpoint-canaries";
import type { CheckpointTurn } from "./checkpoint-turn";
import type { ResumeCheckpointEnvironment, ResumeCheckpointSegmentInput, ResumeCheckpointSegmentResult } from "./resume-checkpoint-engine-core";
import {
  extractSearchQuery,
  isForbiddenCodexNativeItemType,
  NativeWebSearchCollector,
  attachNativeWebSearchToError,
  withForcedCodexSearchFlag,
  nativeWebSearchFromError,
  type NativeWebSearchRecord
} from "./native-web-search";

const ERROR_PREFIX = "CODEX_CHECKPOINT";
const CLI_LABEL = "Codex";

const FORBIDDEN_ARGUMENTS = new Set([
  "--ephemeral",
  "--yolo",
  "--dangerously-bypass-approvals-and-sandbox"
]);

const SAFE_CODEX_CREDENTIAL_ENVIRONMENT = new Set([
  "CODEX_API_KEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "OPENAI_API_KEY",
  "PATH",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "USER"
]);

export type CodexResumeCheckpointEnvironment = CheckpointPrivateEnvironment;

export interface CodexResumeCheckpointTransportOptions {
  readonly executable: string;
  readonly validatedCliVersion: string;
  readonly runner?: CheckpointProcessRunner;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxPromptBytes?: number;
  readonly maxLines?: number;
  readonly reasoningEffort?: ReasoningEffort | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function codexItemType(item: Record<string, unknown>): string | undefined {
  const resolved = resolveCodexItemType(item);
  if (!resolved.agreed) {
    throw checkpointTransportError(
      "SECURITY_BOUNDARY_BREACH",
      "Codex item type fields disagreed."
    );
  }
  return resolved.type;
}

function parseCodexStreamOutput(input: {
  stdout: string;
  disableNativeWebSearch: boolean;
  expectedSessionId?: string;
  maxBytes: number;
  maxLines: number;
  allowedToolNames: readonly string[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}): { sessionId: string; turn: CheckpointTurn; segmentDiagnosticSummary?: string; nativeWebSearch?: NativeWebSearchRecord } {
  if (byteLength(input.stdout) > input.maxBytes) {
    throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Codex output is too large.");
  }
  let sessionId = input.expectedSessionId;
  let started = false;
  let completed = false;
  const agentMessages: string[] = [];
  const itemDiagnostics: string[] = [];
  const webSearches = new NativeWebSearchCollector();
  let lineCount = 0;
  const eventTypeSequence: string[] = [];
  try {
  for (const line of input.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    lineCount += 1;
    if (lineCount > input.maxLines) {
      throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Codex output has too many lines.");
    }
    let event: unknown;
    try {
      event = JSON.parse(line) as unknown;
    } catch {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Codex output contains malformed JSONL.");
    }
    if (!isRecord(event) || typeof event.type !== "string") {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Codex output event is invalid.");
    }
    recordCheckpointEventType(eventTypeSequence, event);
    if (event.type === "thread.started") {
      if (started) throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Codex emitted duplicate thread.started.");
      assertSessionId(event.thread_id, "thread.started.thread_id", ERROR_PREFIX);
      if (sessionId !== undefined && event.thread_id !== sessionId) {
        throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Codex resumed a different thread.");
      }
      sessionId = event.thread_id;
      started = true;
      continue;
    }
    if (event.type === "error" || event.type === "turn.failed") {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROCESS_FAILED`, "Codex reported a failed checkpoint turn.");
    }
    if (event.type === "turn.started") continue;
    if (event.type === "turn.completed") {
      completed = true;
      continue;
    }
    if (event.type === "item.started" || event.type === "item.updated" || event.type === "item.completed") {
      if (!isRecord(event.item)) throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Codex item event is invalid.");
      const type = codexItemType(event.item);
      if (isForbiddenCodexNativeItemType(type) || type === "mcp_tool_call") {
        throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", `Codex attempted forbidden ${type ?? "foreign tool"}.`);
      }
      if (input.disableNativeWebSearch && (type === "web_search" || type === "webSearch")) {
        throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex attempted web search during an isolated review.");
      }
      if (type === "web_search") {
        webSearches.observe({
          id: typeof event.item.id === "string" ? event.item.id : undefined,
          query: extractSearchQuery(event.item),
          eventType: event.type
        });
        continue;
      }
      if (type === "agent_message" || type === "assistant_message") {
        if (event.type === "item.completed" && typeof event.item.text === "string") {
          agentMessages.push(event.item.text);
        }
        continue;
      }
      if (type === "reasoning" || type === "todo_list") continue;
      if (type === "error") {
        const diagnostic = codexItemDiagnosticText(event.item);
        if (diagnostic && itemDiagnostics.length < 3) itemDiagnostics.push(diagnostic);
        continue;
      }
      throw checkpointTransportError(
        `${ERROR_PREFIX}_PROTOCOL_MISMATCH`,
        `Codex emitted an unknown item type: ${safeProtocolLabel(type)}.`
      );
    }
    throw checkpointTransportError(
      `${ERROR_PREFIX}_PROTOCOL_MISMATCH`,
      `Codex emitted an unknown stream event: ${safeProtocolLabel(event.type)}.`
    );
  }
  if (!started || !completed || !sessionId || agentMessages.length === 0) {
    const omitted = omittedCheckpointStreamEvidence({
      cliLabel: CLI_LABEL,
      observation: {
        parsedLineCount: lineCount,
        eventTypeSequence,
        stdoutEmpty: !input.stdout.trim(),
        exitCode: input.exitCode,
        signal: input.signal
      },
      required: {
        init: started,
        terminal: completed,
        session: Boolean(sessionId),
        agentMessage: agentMessages.length > 0
      }
    });
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, omitted.message, omitted.details);
  }
  const segmentDiagnosticSummary = summarizeCodexItemDiagnostics(itemDiagnostics);
  const nativeWebSearch = webSearches.snapshot();
  const turn = parseCodexMessages(agentMessages, input.allowedToolNames);
  return {
    sessionId,
    turn,
    ...(segmentDiagnosticSummary ? { segmentDiagnosticSummary } : {}),
    ...(nativeWebSearch ? { nativeWebSearch } : {})
  };
  } catch (error) {
    attachSessionIdToError(error, sessionId);
    attachNativeWebSearchToError(error, webSearches.snapshot());
  }
}

function parseCodexMessages(agentMessages: string[], allowedToolNames: readonly string[]): CheckpointTurn {
  try {
    return selectCheckpointTurnFromAgentMessages(agentMessages.map(decodeCodexCheckpointWire), {
      protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
      allowedToolNames,
      errorPrefix: ERROR_PREFIX
    });
  } catch (error) {
    // Only a completed, otherwise valid stream may request an envelope repair.
    // Ambiguity, native tools, process failures and malformed streams fail closed.
    const code = errorCodeOf(error);
    if (typeof error === "object" && error !== null
      && (code === `${ERROR_PREFIX}_PROTOCOL_INVALID` || code.startsWith("ACTION_BATCH_"))) {
      Object.assign(error, { checkpointEnvelopeRepairable: true });
    }
    throw error;
  }
}

function assertModel(model: string): void {
  if (!model.trim() || model.startsWith("-") || model.includes("\0") || model.length > 160) {
    throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Codex model is invalid.");
  }
}

interface WorkerLease {
  worker: CodexAppServer;
  ready: Promise<string>;
  busy: boolean;
  closing?: Promise<void>;
}

function buildCodexEnvironment(
  state: string,
  authHome: string | undefined,
  entries: readonly CheckpointCredentialEnvironmentEntry[]
): Readonly<Record<string, string>> {
  const output: Record<string, string> = Object.create(null) as Record<string, string>;
  output.HOME = authHome ?? state;
  output.USERPROFILE = authHome ?? state;
  output.CODEX_HOME = authHome ? path.join(authHome, ".codex") : state;
  const names = new Set<string>();
  for (const entry of entries) {
    if (
      !SAFE_CODEX_CREDENTIAL_ENVIRONMENT.has(entry.name)
      || names.has(entry.name)
      || entry.value.includes("\0")
      || byteLength(entry.value) > 16 * 1024
    ) {
      throw checkpointTransportError(
        `${ERROR_PREFIX}_UNSAFE_ENVIRONMENT`,
        `Credential environment entry ${entry.name || "<empty>"} is not allowlisted.`
      );
    }
    names.add(entry.name);
    output[entry.name] = entry.value;
  }
  return Object.freeze(output);
}

export class CodexResumeCheckpointTransport {
  readonly validatedCliVersion: string;
  readonly #executable: string;
  readonly #runner: SpawnCountableRunner<CheckpointProcessRequest, CheckpointProcessResult>;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #maxPromptBytes: number;
  readonly #maxLines: number;
  readonly #reasoningEffort: ReasoningEffort | undefined;
  readonly #workers = new WeakMap<ResumeCheckpointEnvironment, WorkerLease>();
  #workerSpawnCount = 0;

  constructor(options: CodexResumeCheckpointTransportOptions) {
    if (options.reasoningEffort !== undefined && !isCheckpointReasoningEffort(options.reasoningEffort)) {
      throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Codex reasoning effort is not supported by the checkpoint transport.");
    }
    this.#reasoningEffort = options.reasoningEffort;
    if (!path.isAbsolute(options.executable) || options.executable === path.parse(options.executable).root || options.executable.includes("\0")) {
      throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Codex executable must be a non-root absolute path.");
    }
    if (!options.validatedCliVersion.trim() || options.validatedCliVersion.length > 120) {
      throw checkpointTransportError(`${ERROR_PREFIX}_VERSION_UNKNOWN`, "An exact trusted Codex CLI version probe is required.");
    }
    this.#executable = options.executable;
    this.validatedCliVersion = options.validatedCliVersion;
    this.#runner = wrapSpawnCountingRunner(options.runner ?? new NodeCheckpointProcessRunner(ERROR_PREFIX, CLI_LABEL));
    this.#timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs", ERROR_PREFIX);
    this.#maxOutputBytes = positiveInteger(options.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES, "maxOutputBytes", ERROR_PREFIX);
    this.#maxPromptBytes = positiveInteger(options.maxPromptBytes, DEFAULT_MAX_PROMPT_BYTES, "maxPromptBytes", ERROR_PREFIX);
    this.#maxLines = positiveInteger(options.maxLines, DEFAULT_MAX_LINES, "maxLines", ERROR_PREFIX);
  }

  get processSpawnCount(): number {
    return this.#runner.processSpawnCount + this.#workerSpawnCount;
  }

  async warm(environment: ResumeCheckpointEnvironment, model: string): Promise<void> {
    assertModel(model);
    const version = parseCodexVersionOutput(this.validatedCliVersion);
    if (!version?.semver || (version.major === 0 && (version.minor ?? 0) < 177)) {
      throw checkpointTransportError(`${ERROR_PREFIX}_VERSION_UNSUPPORTED`, "Codex app-server requires the reviewed stdio checkpoint protocol.");
    }
    let lease = this.#workers.get(environment);
    if (!lease) {
      const credentials = (environment.credentialEnvironment ?? []).map(entry => ({ ...entry }));
      const worker = new CodexAppServer({
        executable: this.#executable, model, effort: this.#reasoningEffort, credentials,
        maxLines: this.#maxLines, maxOutputBytes: this.#maxOutputBytes, timeoutMs: this.#timeoutMs,
        onSpawn: () => { this.#workerSpawnCount++; }
      });
      const ready = (async () => {
        const resolved = await assertPrivateCheckpointEnvironment(environment, true, ERROR_PREFIX, CLI_LABEL);
        const env = buildCodexEnvironment(resolved.state, resolved.authHome, credentials);
        await worker.start(resolved.workspace, resolved.state, resolved.authHome, env);
        if ((await readdir(resolved.workspace)).length) {
          throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex wrote to the private workspace during initialization.");
        }
        return hashText(JSON.stringify([resolved, env]));
      })();
      lease = { worker, ready, busy: false };
      this.#workers.set(environment, lease);
    }
    if (lease.worker.options.model !== model || lease.busy || lease.closing || (lease.worker.ready && !lease.worker.available)) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_INVALID`, "Codex checkpoint worker is already bound.");
    }
    try {
      await lease.ready;
      if (!this.isWarm(environment)) throw checkpointTransportError(`${ERROR_PREFIX}_PROCESS_FAILED`, "Codex checkpoint worker is unavailable.");
    } catch (error) {
      await this.release(environment);
      throw error;
    }
  }

  isWarm(environment: ResumeCheckpointEnvironment): boolean {
    const lease = this.#workers.get(environment);
    return Boolean(lease && !lease.busy && !lease.closing && lease.worker.available);
  }

  async reset(environment: ResumeCheckpointEnvironment): Promise<boolean> {
    const lease = this.#workers.get(environment);
    if (!lease || lease.busy || lease.closing) return false;
    lease.busy = true;
    try {
      await assertPrivateCheckpointEnvironment(environment, false, ERROR_PREFIX, CLI_LABEL);
      return await lease.worker.reset();
    } catch {
      await this.release(environment);
      return false;
    } finally {
      lease.busy = false;
    }
  }

  async release(environment: ResumeCheckpointEnvironment): Promise<void> {
    const lease = this.#workers.get(environment);
    if (!lease) return;
    lease.worker.stop();
    // Retain the closed lease as a weak tombstone. A stale resume must never
    // silently dispatch through the one-shot runner after worker failure.
    await (lease.closing ??= lease.ready.catch(() => undefined).then(() => lease.worker.dispose()));
  }

  async executeSegment(
    input: ResumeCheckpointSegmentInput,
    allowedToolNames: readonly string[]
  ): Promise<ResumeCheckpointSegmentResult> {
    const lease = this.#workers.get(input.environment);
    if (input.isolatedReview && (lease || input.mode !== "open" || !input.disableNativeWebSearch || allowedToolNames.length !== 1)) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex review requires an isolated one-shot call with search disabled.");
    }
    if (!lease) return this.#executeSegment(input, allowedToolNames, !input.isolatedReview);
    if (lease.closing || lease.busy || lease.worker.options.model !== input.model) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Codex checkpoint worker is unavailable for this session.");
    }
    lease.busy = true;
    try {
      return await this.#executeSegment(input, allowedToolNames, true, lease);
    } catch (error) {
      await this.release(input.environment);
      throw error;
    } finally {
      lease.busy = false;
    }
  }

  async #executeSegment(
    input: ResumeCheckpointSegmentInput,
    allowedToolNames: readonly string[],
    allowEnvelopeRepair: boolean,
    lease?: WorkerLease
  ): Promise<ResumeCheckpointSegmentResult> {
    input.signal.throwIfAborted();
    assertModel(input.model);
    if (input.forceNativeWebSearch && input.disableNativeWebSearch) {
      throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Codex web search settings conflict.");
    }
    if (byteLength(input.prompt) > this.#maxPromptBytes || input.prompt.includes("\0")) {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROMPT_TOO_LARGE`, "Codex checkpoint prompt is invalid or too large.");
    }
    if (input.mode === "open" && input.expectedSessionId !== undefined) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_INVALID`, "Open segment cannot carry a prior session ID.");
    }
    if (input.mode === "resume") assertSessionId(input.expectedSessionId, "expectedSessionId", ERROR_PREFIX);

    const resolved = await assertPrivateCheckpointEnvironment(input.environment, !lease && input.mode === "open", ERROR_PREFIX, CLI_LABEL);
    const credentials = input.environment.credentialEnvironment ?? [];
    if (input.isolatedReview && (!resolved.authHome || credentials.some(entry => ["OPENAI_API_KEY", "CODEX_API_KEY"].includes(entry.name)))) {
      throw checkpointTransportError(`${ERROR_PREFIX}_UNSAFE_ENVIRONMENT`, "Codex review requires a verified subscription login.");
    }
    const environment = buildCodexEnvironment(resolved.state, resolved.authHome, credentials);
    if (lease && await lease.ready !== hashText(JSON.stringify([resolved, environment]))) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex checkpoint launch environment changed.");
    }
    const spawned = lease
      ? await lease.worker.segment(input, resolved.workspace, allowedToolNames)
      : await this.#executeCold(input, allowedToolNames, resolved, environment, credentials);
    if ((await readdir(resolved.workspace)).length > 0) {
      throw checkpointTransportError(
        "SECURITY_BOUNDARY_BREACH",
        "Codex wrote to the private checkpoint workspace; the run was stopped."
      );
    }
    let parsed: ReturnType<typeof parseCodexStreamOutput>;
    try {
      if ("messages" in spawned) {
        parsed = {
          sessionId: spawned.sessionId,
          turn: parseCodexMessages(spawned.messages, allowedToolNames),
          ...(spawned.nativeWebSearch ? { nativeWebSearch: spawned.nativeWebSearch } : {})
        };
      } else {
        parsed = parseCodexStreamOutput({
          stdout: spawned.result.stdout,
          disableNativeWebSearch: input.disableNativeWebSearch === true,
          ...(input.expectedSessionId !== undefined ? { expectedSessionId: input.expectedSessionId } : {}),
          maxBytes: this.#maxOutputBytes,
          maxLines: this.#maxLines,
          allowedToolNames,
          exitCode: spawned.result.exitCode,
          signal: spawned.result.signal
        });
      }
    } catch (error) {
      if ("messages" in spawned) {
        attachSessionIdToError(error, spawned.sessionId);
        if (spawned.nativeWebSearch && error instanceof Error) Object.assign(error, { nativeWebSearch: spawned.nativeWebSearch });
      }
      const sessionId = sessionIdFromError(error);
      if (!allowEnvelopeRepair || !sessionId || typeof error !== "object" || error === null
        || !("checkpointEnvelopeRepairable" in error) || error.checkpointEnvelopeRepairable !== true) throw error;
      const repaired = await this.#executeSegment({
        ...input, mode: "resume", expectedSessionId: sessionId, forceNativeWebSearch: false,
        prompt: JSON.stringify({
          protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
          type: "checkpoint_envelope_correction",
          diagnostic: error instanceof Error ? error.message.slice(0, 500) : "Invalid checkpoint envelope.",
          instruction: "Your last completed response did not satisfy the checkpoint contract. NO proposed VDT calls were executed. Correct only the envelope and call fields, continuing the same task in this session. Follow the supplied CLI output schema. Use action.type (never actionType). Send at most three calls. Every call has a unique externalCallId, toolName and argsJson: a JSON-encoded object with the model-authored tool arguments. Use only admitted tools; never use shell/filesystem/native tools. There is no further format-repair attempt.",
          example: { protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION, assistantMessage: null,
            action: { type: "action_batch", batch: { calls: [{ externalCallId: "unique-call-1", toolName: allowedToolNames[0], argsJson: "{}" }] } } },
          finalRule: "Use final only after run.request_finish returned a verified finishReceiptId; cite that exact receipt. The example shows shape, not selected tool arguments.",
          allowedToolNames
        })
      }, allowedToolNames, false, lease);
      const firstSearch=nativeWebSearchFromError(error);
      return Object.freeze({
        ...repaired,
        inputHash: hashText(input.prompt),
        inferenceMs: spawned.inferenceMs + (repaired.inferenceMs ?? 0),
        outputBytes: spawned.outputBytes + (repaired.outputBytes ?? 0),
        processSpawnCount: spawned.processSpawnCount + (repaired.processSpawnCount ?? 0),
        segmentDiagnosticSummary: "Corrected one invalid checkpoint envelope in the same session before executing any VDT calls.",
        ...(firstSearch?{nativeWebSearch:{count:firstSearch.count+(repaired.nativeWebSearch?.count??0),queries:[...firstSearch.queries,...(repaired.nativeWebSearch?.queries??[])]}}:{})
      });
    }
    return Object.freeze({
      sessionId: parsed.sessionId,
      inputHash: hashText(input.prompt),
      outputHash: hashText(JSON.stringify(parsed.turn)),
      turn: parsed.turn,
      processSpawnCount: spawned.processSpawnCount,
      inferenceMs: spawned.inferenceMs,
      outputBytes: spawned.outputBytes,
      ...(parsed.segmentDiagnosticSummary ? { segmentDiagnosticSummary: parsed.segmentDiagnosticSummary } : {}),
      ...(parsed.nativeWebSearch ? { nativeWebSearch: parsed.nativeWebSearch } : {})
    });
  }

  async #executeCold(
    input: ResumeCheckpointSegmentInput,
    allowedToolNames: readonly string[],
    resolved: { workspace: string; state: string; authHome?: string },
    environment: Readonly<Record<string, string>>,
    credentials: readonly CheckpointCredentialEnvironmentEntry[]
  ) {
    const modelArgs = input.model === "auto" ? [] : ["--model", input.model];
    const reasoningArgs = this.#reasoningEffort ? ["-c", `model_reasoning_effort=${JSON.stringify(this.#reasoningEffort)}`] : [];
    const policyArgs = [
      "-c", "features.shell_tool=false",
      "-c", "features.apply_patch_freeform=false",
      ...(input.disableNativeWebSearch ? ["-c", 'web_search="disabled"'] : []),
      "-c", `developer_instructions=${JSON.stringify(codexCheckpointInstructions(input.disableNativeWebSearch))}`
    ];
    const schemaPath = path.join(resolved.state, `checkpoint-response-${randomUUID()}.json`);
    const args = withForcedCodexSearchFlag(input.mode === "open"
      ? [
        "exec",
        "--json",
        "--color",
        "never",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--output-schema", schemaPath,
        "--sandbox",
        "read-only",
        ...policyArgs,
        ...modelArgs,
        ...reasoningArgs,
        "-C",
        resolved.workspace,
        "-"
      ]
      : [
        "exec",
        "resume",
        "--json",
        "--skip-git-repo-check",
        "--ignore-user-config",
        "--output-schema", schemaPath,
        "-c",
        'sandbox_mode="read-only"',
        ...policyArgs,
        ...modelArgs,
        ...reasoningArgs,
        input.expectedSessionId!,
        "-"
      ], input.forceNativeWebSearch === true);
    if (args.some((arg) => FORBIDDEN_ARGUMENTS.has(arg))) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex checkpoint arguments enabled a forbidden trust mode.");
    }
    // Only the host's isolated reviewer can opt out of durable threads.
    const launchArgs = input.isolatedReview
      ? ["exec", "--ephemeral", "--ignore-rules", "-c", "project_doc_max_bytes=0", ...args.slice(1)]
      : args;
    const schemaFile = await open(schemaPath, "wx", 0o600);
    let spawned: Awaited<ReturnType<typeof invokeCountedCheckpointRunner<CheckpointProcessRequest, CheckpointProcessResult>>>;
    try {
      await schemaFile.writeFile(JSON.stringify(codexCheckpointOutputSchema(allowedToolNames)));
      await schemaFile.close();
      const home = input.isolatedReview || (input.mode === "resume" && input.environment.workspaceNonce)
        ? await createCodexCheckpointHome(resolved.state, resolved.authHome, environment, input.mode === "resume")
        : undefined;
      try {
        const request = {
          executable: this.#executable,
          args: Object.freeze(launchArgs),
          cwd: resolved.workspace,
          environment: home?.environment ?? environment,
          stdin: input.prompt,
          signal: input.signal,
          timeoutMs: this.#timeoutMs,
          maxOutputBytes: this.#maxOutputBytes
        };
        let statusSpawns = 0;
        if (input.isolatedReview) {
          // Check the login through the CLI in the very same private home.
          // Never read auth files, forward the evidence to the probe or expose status text.
          const status = await invokeCountedCheckpointRunner(this.#runner, {
            ...request, args: ["login", "status"], stdin: "", timeoutMs: Math.min(this.#timeoutMs, 10_000)
          });
          const { exitCode, signal, stdout, stderr } = status.result;
          if (exitCode !== 0 || signal !== null || !/^Logged in using ChatGPT$/iu.test(`${stdout}\n${stderr}`.trim())) {
            throw checkpointTransportError(`${ERROR_PREFIX}_UNSAFE_ENVIRONMENT`, "Codex review requires a verified ChatGPT login.");
          }
          statusSpawns = status.processSpawnCount;
          input.signal.throwIfAborted();
        }
        spawned = await invokeCountedCheckpointRunner(this.#runner, request);
        spawned.processSpawnCount += statusSpawns;
      } finally {
        await home?.dispose();
      }
    } finally {
      await schemaFile.close();
      await rm(schemaPath, { force: true });
    }
    const result = spawned.result;
    if (containsCredentialLeak(`${result.stdout}\n${result.stderr}`, credentials)) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex checkpoint output exposed a server-owned credential.");
    }
    if (byteLength(result.stdout) > this.#maxOutputBytes || byteLength(result.stderr) > this.#maxOutputBytes) {
      throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Codex checkpoint process output exceeded its limit.");
    }
    if (result.exitCode !== 0 || result.signal !== null) {
      throw checkpointTransportError(
        `${ERROR_PREFIX}_PROCESS_FAILED`,
        sanitizeProcessMessage(result.stderr, "Codex checkpoint process failed before a valid terminal result."),
        { exitCode: result.exitCode, signal: result.signal }
      );
    }
    return spawned;
  }
}

export { CODEX_CHECKPOINT_PROTOCOL_VERSION };
