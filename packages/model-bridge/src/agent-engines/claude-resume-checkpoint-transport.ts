import { readdir } from "node:fs/promises";
import path from "node:path";
import { isClaudeReasoningEffort, type ClaudeReasoningEffort } from "../subscription-cli/reasoning";
import { ClaudeCheckpointWorker } from "./claude-checkpoint-worker";
import { ActionBatchContractError } from "./action-batch";
import { omittedCheckpointStreamEvidence, recordCheckpointEventType } from "./checkpoint-protocol-reporting";
import { parseCheckpointTurn } from "./checkpoint-turn";
import {
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_PROMPT_BYTES,
  DEFAULT_TIMEOUT_MS,
  NodeCheckpointProcessRunner,
  assertPrivateCheckpointEnvironment,
  assertSessionId,
  attachSessionIdToError,
  byteLength,
  checkpointTransportError,
  containsCredentialLeak,
  hashText,
  invokeCountedCheckpointRunner,
  positiveInteger,
  sameCanonicalWorkspacePath,
  wrapSpawnCountingRunner,
  type CheckpointCredentialEnvironmentEntry,
  type CheckpointProcessRequest,
  type CheckpointProcessResult,
  type CheckpointProcessRunner,
  type CheckpointPrivateEnvironment,
  type SpawnCountableRunner
} from "./checkpoint-transport-common";
import {
  CLAUDE_CHECKPOINT_PROTOCOL_VERSION,
  VDT_CHECKPOINT_TURN_PROTOCOL_VERSION
} from "./persistent-cli-checkpoint-canaries";
import type { CheckpointTurn } from "./checkpoint-turn";
import type { ResumeCheckpointEnvironment, ResumeCheckpointSegmentInput, ResumeCheckpointSegmentResult } from "./resume-checkpoint-engine-core";

const ERROR_PREFIX = "CLAUDE_CHECKPOINT";
const CLI_LABEL = "Claude";
// Claude's --json-schema adds a native StructuredOutput tool and can retry
// internally. Keep tools disabled. The process argument is fixed before any
// task arrives, applies to every continuation and contains no project data.
const CLAUDE_CHECKPOINT_INSTRUCTION = [
  "You are a checkpoint responder inside VDT Studio. Each request needs one complete JSON object and nothing else.",
  `Use exactly three top-level fields. Set protocolVersion to "${VDT_CHECKPOINT_TURN_PROTOCOL_VERSION}", assistantMessage to one JSON string for the requested opening summary or null otherwise, and action to the requested object. Never wrap the summary in an array or object.`,
  "For action_batch use action.calls unless the host supplies an explicit output template. Each allowed call has only externalCallId, toolName and an args object.",
  "You may group several simple edits in one batch. Send a call containing a plan or a list of records alone. For independently splittable lists use small groups of up to three records. Keep a required plan complete. Send vdt.set_decomposition_plan alone and wait for its result before creating factors.",
  "Write each record on its own line. Separate records with commas. Verify matching brackets and braces before replying. Use double-quoted JSON strings. Escape quotes and line breaks inside strings. Never emit trailing commas, comments, Markdown or native tool calls.",
  "Do not repeat completed calls. For the final action use the host finish receipt and put the report only in action.text."
].join(" ");
export const CLAUDE_CHECKPOINT_AUTH_EXPIRED = {
  code: "CLAUDE_CHECKPOINT_AUTH_EXPIRED",
  message: "Your Claude Code sign-in has expired. Sign in to Claude Code again, then retry in VDT Studio."
} as const;

const FORBIDDEN_ARGUMENTS = new Set([
  "--dangerously-skip-permissions",
  "--force",
  "--yolo",
  "--no-session-persistence",
  "--fallback-model",
  "--disallowedTools"
]);

/** @internal Exported for unit tests validating the pre-spawn argument guard. */
export function assertClaudeCheckpointArgumentsAllowed(args: readonly string[]): void {
  if (args.some((arg) => FORBIDDEN_ARGUMENTS.has(arg))) {
    throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude checkpoint arguments enabled a forbidden trust or persistence mode.");
  }
}

const SAFE_CLAUDE_CREDENTIAL_ENVIRONMENT = new Set([
  "ANTHROPIC_API_KEY",
  "CLAUDE_API_KEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "LANG",
  "LC_ALL",
  "LOGNAME",
  "NODE_EXTRA_CA_CERTS",
  "NO_PROXY",
  "PATH",
  "SSL_CERT_DIR",
  "SSL_CERT_FILE",
  "USER"
]);

export type ClaudeResumeCheckpointEnvironment = CheckpointPrivateEnvironment;

interface ClaudeWorkerLease {
  readonly model: string;
  readonly ready: Promise<ClaudeCheckpointWorker>;
  worker?: ClaudeCheckpointWorker;
  launchHash?: string;
  sessionId?: string;
  released: boolean;
  busy: boolean;
}

function assertModel(model: string): void {
  if (!model.trim() || model.startsWith("-") || model.includes("\0") || model.length > 160) {
    throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Claude model is invalid.");
  }
}

export interface ClaudeResumeCheckpointTransportOptions {
  readonly executable: string;
  readonly reasoningEffort?: ClaudeReasoningEffort;
  readonly validatedCliVersion: string;
  readonly runner?: CheckpointProcessRunner;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly maxPromptBytes?: number;
  readonly maxLines?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function isExpiredLogin(event: unknown): boolean {
  return isRecord(event) && event.type === "result" && event.is_error === true && typeof event.result === "string"
    && /\b(?:oauth(?: access)? (?:token|session) (?:has |is )?expired|expired oauth (?:access )?(?:token|session))\b/iu.test(event.result);
}

// Claude can exit with code 1 and put the only diagnostic in the final
// stream-json result. Ignore assistant text and never forward process output.
function expiredLoginOnExit(stdout: string): boolean {
  const stream = stdout.trimEnd();
  try { return isExpiredLogin(JSON.parse(stream.slice(stream.lastIndexOf("\n") + 1))); }
  catch { return false; }
}

function expiredLoginError() {
  return checkpointTransportError(CLAUDE_CHECKPOINT_AUTH_EXPIRED.code, CLAUDE_CHECKPOINT_AUTH_EXPIRED.message);
}

function assertNoClaudeTools(event: Record<string, unknown>): void {
  const assistantCall = event.type === "assistant" && isRecord(event.message) && Array.isArray(event.message.content)
    && event.message.content.some(block => isRecord(block) && block.type === "tool_use");
  const permissionRequest = event.type === "control_request" && isRecord(event.request)
    && event.request.subtype === "can_use_tool";
  const toolsEnabled = event.type === "system" && event.subtype === "init"
    && [event.tools, event.mcp_servers].some(list => Array.isArray(list) && list.length > 0);
  if (assistantCall || permissionRequest || toolsEnabled) {
    throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude enabled or attempted a native tool during checkpoint execution.");
  }
}

// JSON.parse accepts duplicate object keys by keeping their last value.
// After a successful parse, every unquoted colon in valid JSON represents
// exactly one member. Compare that count with the decoded members, including
// nested arguments and escaped spellings of the same key. Never extract or
// repair a partial command, or expose a parser diagnostic containing text.
function parseClaudeObject(text: string, diagnostic: string): Record<string, unknown> {
  let members = 0;
  let decoded: unknown;
  try {
    decoded = JSON.parse(text, (_key, value: unknown) => {
      if (isRecord(value)) members += Object.keys(value).length;
      return value;
    });
  } catch {
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, diagnostic);
  }
  if (!isRecord(decoded)) throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, diagnostic);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") members--;
  }
  if (members !== 0) {
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_AMBIGUOUS`, "Claude returned duplicate JSON fields.");
  }
  return decoded;
}

function terminalCheckpointText(event: Record<string, unknown>): string {
  if (event.structured_output != null && event.result != null && event.result !== "") {
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_AMBIGUOUS`, "Claude returned two terminal payloads.");
  }
  const raw = event.structured_output ?? event.result;
  if (isRecord(raw)) return JSON.stringify(raw);
  if (typeof raw !== "string" || !raw.trim()) {
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude returned no checkpoint object.");
  }
  const text = raw.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) {
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude did not return a single complete checkpoint object.");
  }
  parseClaudeObject(text, "Claude returned malformed checkpoint JSON.");
  return text;
}

function parseClaudeStreamOutput(input: {
  stdout: string;
  workspace: string;
  expectedSessionId?: string;
  maxBytes: number;
  maxLines: number;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}): { sessionId: string; text: string } {
  if (byteLength(input.stdout) > input.maxBytes) {
    throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Claude output is too large.");
  }
  let sessionId = input.expectedSessionId;
  let initialized = false;
  let text: string | undefined;
  let lineCount = 0;
  const eventTypeSequence: string[] = [];
  try {
  for (const line of input.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    lineCount += 1;
    if (lineCount > input.maxLines) {
      throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Claude output has too many lines.");
    }
    const event = parseClaudeObject(line, "Claude output contains malformed JSONL.");
    if (typeof event.type !== "string") {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude output event is invalid.");
    }
    recordCheckpointEventType(eventTypeSequence, event);
    assertNoClaudeTools(event);
    if (text !== undefined) {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude emitted events after the terminal result.");
    }
    if (!initialized && (event.type === "assistant" || event.type === "user")) {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude emitted a message before initialization.");
    }
    // Claude Code 2.1.323 interleaves these notifications with assistant
    // messages. They carry no checkpoint action and cannot establish a session.
    if ((event.type === "system" && (event.subtype === "thinking_tokens" || event.subtype === "commands_changed"))
      || (event.type === "rate_limit_event" && event.subtype === undefined)) {
      if (!initialized) {
        throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude notification is outside the active checkpoint.");
      }
      assertSessionId(event.session_id, "notification.session_id", ERROR_PREFIX);
      if (event.session_id !== sessionId) {
        throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude changed session ID.");
      }
      continue;
    }
    if (event.type === "system") {
      if (event.subtype !== "init" || initialized) {
        throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, "Claude initialization event is invalid.");
      }
      initialized = true;
      assertSessionId(event.session_id, "system.session_id", ERROR_PREFIX);
      if (sessionId !== undefined && event.session_id !== sessionId) {
        throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude resumed a different session.");
      }
      sessionId = event.session_id;
      if (!sameCanonicalWorkspacePath(event.cwd, input.workspace)) {
        throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude reported execution outside the private checkpoint workspace.");
      }
      continue;
    }
    if (event.type === "assistant") {
      assertSessionId(event.session_id, "assistant.session_id", ERROR_PREFIX);
      if (sessionId !== event.session_id) throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude changed session ID.");
      continue;
    }
    if (event.type === "user") {
      assertSessionId(event.session_id, "user.session_id", ERROR_PREFIX);
      if (sessionId !== event.session_id) throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude changed session ID.");
      continue;
    }
    if (event.type === "result") {
      assertSessionId(event.session_id, "result.session_id", ERROR_PREFIX);
      if (sessionId !== event.session_id) throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude changed session ID.");
      if (isExpiredLogin(event)) throw expiredLoginError();
      if (event.subtype !== "success" || event.is_error === true) {
        throw checkpointTransportError(`${ERROR_PREFIX}_PROCESS_FAILED`, "Claude reported a failed checkpoint result.");
      }
      text = terminalCheckpointText(event);
      continue;
    }
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_MISMATCH`, "Claude emitted an unknown stream event.");
  }
  if (!initialized || !sessionId || text === undefined) {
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
        init: initialized,
        terminal: text !== undefined,
        session: Boolean(sessionId)
      }
    });
    throw checkpointTransportError(`${ERROR_PREFIX}_PROTOCOL_INVALID`, omitted.message, omitted.details);
  }
  return { sessionId, text };
  } catch (error) {
    attachSessionIdToError(error, sessionId);
    throw error;
  }
}

function buildClaudeEnvironment(
  state: string,
  authHome: string | undefined,
  entries: readonly CheckpointCredentialEnvironmentEntry[]
): Readonly<Record<string, string>> {
  const output: Record<string, string> = Object.create(null) as Record<string, string>;
  output.HOME = authHome ?? state;
  output.USERPROFILE = authHome ?? state;
  // An explicit override relocates the global .claude.json as well as the
  // settings directory. Let Claude resolve its default layout for a trusted home.
  if (!authHome) output.CLAUDE_CONFIG_DIR = state;
  const names = new Set<string>();
  for (const entry of entries) {
    if (
      !SAFE_CLAUDE_CREDENTIAL_ENVIRONMENT.has(entry.name)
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

export class ClaudeResumeCheckpointTransport {
  readonly validatedCliVersion: string;
  readonly #executable: string;
  readonly #reasoningEffort: ClaudeReasoningEffort | undefined;
  readonly #runner: SpawnCountableRunner<CheckpointProcessRequest, CheckpointProcessResult>;
  readonly #timeoutMs: number;
  readonly #maxOutputBytes: number;
  readonly #maxPromptBytes: number;
  readonly #maxLines: number;
  readonly #workers = new WeakMap<ResumeCheckpointEnvironment, ClaudeWorkerLease>();
  #workerSpawnCount = 0;

  constructor(options: ClaudeResumeCheckpointTransportOptions) {
    if (!path.isAbsolute(options.executable) || options.executable === path.parse(options.executable).root || options.executable.includes("\0")) {
      throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Claude executable must be a non-root absolute path.");
    }
    if (!options.validatedCliVersion.trim() || options.validatedCliVersion.length > 120) {
      throw checkpointTransportError(`${ERROR_PREFIX}_VERSION_UNKNOWN`, "An exact trusted Claude CLI version probe is required.");
    }
    if (options.reasoningEffort !== undefined && !isClaudeReasoningEffort(options.reasoningEffort)) {
      throw checkpointTransportError(`${ERROR_PREFIX}_CONFIGURATION_INVALID`, "Claude effort is invalid.");
    }
    this.#reasoningEffort = options.reasoningEffort;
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

  #arguments(model: string, streamInput: boolean, resumeId?: string): readonly string[] {
    const args = [
      "-p", "--output-format", "stream-json", "--verbose",
      "--append-system-prompt", CLAUDE_CHECKPOINT_INSTRUCTION,
      "--tools", "", "--permission-mode", "dontAsk", "--no-chrome",
      "--disable-slash-commands", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--setting-sources", "", "--settings", '{"disableAllHooks":true}',
      ...(model === "auto" ? [] : ["--model", model]),
      ...(this.#reasoningEffort ? ["--effort", this.#reasoningEffort] : []),
      ...(resumeId ? ["--resume", resumeId] : []),
      ...(streamInput ? ["--input-format", "stream-json", "--await-initialize"] : [])
    ];
    assertClaudeCheckpointArgumentsAllowed(args);
    return Object.freeze(args);
  }

  async warm(environment: ResumeCheckpointEnvironment, model: string): Promise<void> {
    assertModel(model);
    let lease = this.#workers.get(environment);
    if (!lease) {
      lease = { model, ready: this.#startWorker(environment, model), released: false, busy: false };
      this.#workers.set(environment, lease);
    }
    if (lease.released || lease.model !== model || lease.sessionId !== undefined || lease.busy) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_INVALID`, "Claude checkpoint worker is already bound.");
    }
    const worker = await lease.ready;
    if (!worker.alive || lease.released) {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROCESS_FAILED`, "Claude checkpoint worker is unavailable.");
    }
  }

  async #startWorker(environment: ResumeCheckpointEnvironment, model: string): Promise<ClaudeCheckpointWorker> {
    const resolved = await assertPrivateCheckpointEnvironment(environment, true, ERROR_PREFIX, CLI_LABEL);
    const lease = this.#workers.get(environment)!;
    if (lease.released) throw checkpointTransportError(`${ERROR_PREFIX}_CANCELLED`, "Claude checkpoint worker was released.");
    const credentials = (environment.credentialEnvironment ?? []).map(entry => ({ ...entry }));
    const env = buildClaudeEnvironment(resolved.state, resolved.authHome, credentials);
    const worker = new ClaudeCheckpointWorker({
      executable: this.#executable, args: this.#arguments(model, true),
      cwd: resolved.workspace, environment: env, credentials, checkEvent: assertNoClaudeTools,
      maxLines: this.#maxLines, maxOutputBytes: this.#maxOutputBytes, timeoutMs: this.#timeoutMs
    });
    this.#workerSpawnCount++;
    lease.worker = worker;
    try {
      await worker.initialize();
      if ((await readdir(resolved.workspace)).length > 0) {
        throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude wrote to the private checkpoint workspace during initialization.");
      }
      lease.launchHash = hashText(JSON.stringify([resolved, env]));
      return worker;
    } catch (error) {
      await worker.stop();
      throw error;
    }
  }

  isWarm(environment: ResumeCheckpointEnvironment): boolean {
    const lease = this.#workers.get(environment);
    return Boolean(lease?.launchHash && !lease.released && !lease.busy && lease.sessionId === undefined && lease.worker?.alive);
  }

  async release(environment: ResumeCheckpointEnvironment): Promise<void> {
    const lease = this.#workers.get(environment);
    if (!lease) return;
    lease.released = true;
    await lease.worker?.stop();
    await lease.ready.catch(() => undefined);
  }

  async executeSegment(
    input: ResumeCheckpointSegmentInput,
    allowedToolNames: readonly string[]
  ): Promise<ResumeCheckpointSegmentResult> {
    input.signal.throwIfAborted();
    assertModel(input.model);
    if (byteLength(input.prompt) > this.#maxPromptBytes || input.prompt.includes("\0")) {
      throw checkpointTransportError(`${ERROR_PREFIX}_PROMPT_TOO_LARGE`, "Claude checkpoint prompt is invalid or too large.");
    }
    if (input.mode === "open" && input.expectedSessionId !== undefined) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_INVALID`, "Open segment cannot carry a prior session ID.");
    }
    if (input.mode === "resume") assertSessionId(input.expectedSessionId, "expectedSessionId", ERROR_PREFIX);

    const lease = this.#workers.get(input.environment);
    if (!lease) return this.#execute(input, allowedToolNames);
    if (lease.released || lease.busy || lease.model !== input.model || lease.sessionId !== input.expectedSessionId) {
      throw checkpointTransportError(`${ERROR_PREFIX}_SESSION_MISMATCH`, "Claude checkpoint worker is unavailable for this session.");
    }
    lease.busy = true;
    try {
      await lease.ready;
      const result = await this.#execute(input, allowedToolNames, lease);
      lease.sessionId = result.sessionId;
      return result;
    } catch (error) {
      // Even a write failure can be ambiguous. Never replay a dispatched prompt.
      await this.release(input.environment);
      throw error;
    } finally {
      lease.busy = false;
    }
  }

  async #execute(
    input: ResumeCheckpointSegmentInput,
    allowedToolNames: readonly string[],
    lease?: ClaudeWorkerLease,
    allowBatchCorrection = true
  ): Promise<ResumeCheckpointSegmentResult> {
    input.signal.throwIfAborted();
    // A worker checked the empty state directory before its initialization.
    const resolved = await assertPrivateCheckpointEnvironment(input.environment, !lease && input.mode === "open", ERROR_PREFIX, CLI_LABEL);
    const credentials = input.environment.credentialEnvironment ?? [];
    const environment = buildClaudeEnvironment(resolved.state, resolved.authHome, credentials);
    if (lease && lease.launchHash !== hashText(JSON.stringify([resolved, environment]))) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude checkpoint environment changed after worker initialization.");
    }
    const spawned = lease
      ? await lease.worker!.send(input.prompt, input.expectedSessionId, input.signal)
      : await invokeCountedCheckpointRunner(this.#runner, {
          executable: this.#executable,
          args: this.#arguments(input.model, false, input.expectedSessionId),
          cwd: resolved.workspace,
          environment,
          stdin: input.prompt,
          signal: input.signal,
          timeoutMs: this.#timeoutMs,
          maxOutputBytes: this.#maxOutputBytes
        });
    const result = spawned.result;
    if (containsCredentialLeak(`${result.stdout}\n${result.stderr}`, credentials)) {
      throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude checkpoint output exposed a server-owned credential.");
    }
    if (byteLength(result.stdout) > this.#maxOutputBytes || byteLength(result.stderr) > this.#maxOutputBytes) {
      throw checkpointTransportError(`${ERROR_PREFIX}_OUTPUT_TOO_LARGE`, "Claude checkpoint process output exceeded its limit.");
    }
    if (result.exitCode !== 0 || result.signal !== null) {
      if (result.signal === null && expiredLoginOnExit(result.stdout)) throw expiredLoginError();
      const message = /Claude configuration file not found at:/i.test(result.stderr)
        ? "Claude Code could not load its configuration. Open Claude Code to verify the signed-in profile, then retry in VDT Studio."
        : "Claude checkpoint process failed before a valid terminal result.";
      throw checkpointTransportError(
        `${ERROR_PREFIX}_PROCESS_FAILED`,
        message,
        { exitCode: result.exitCode, signal: result.signal }
      );
    }
    if ((await readdir(resolved.workspace)).length > 0) {
      throw checkpointTransportError(
        "SECURITY_BOUNDARY_BREACH",
        "Claude wrote to the private checkpoint workspace; the run was stopped."
      );
    }
    const parsed = parseClaudeStreamOutput({
      stdout: result.stdout,
      workspace: resolved.workspace,
      ...(input.expectedSessionId !== undefined ? { expectedSessionId: input.expectedSessionId } : {}),
      maxBytes: this.#maxOutputBytes,
      maxLines: this.#maxLines,
      exitCode: result.exitCode,
      signal: result.signal
    });
    if (lease) {
      input.signal.throwIfAborted();
      if (lease.released || !lease.worker?.alive) {
        throw checkpointTransportError(`${ERROR_PREFIX}_PROCESS_FAILED`, "Claude checkpoint worker stopped during the turn.");
      }
    }
    // Validate the entire stream before considering a correction. Only a
    // completed reply in an already bound session can be corrected. No call
    // in the rejected batch has reached the Gateway.
    let turn: CheckpointTurn;
    try {
      turn = parseCheckpointTurn(parsed.text, {
        protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION, allowedToolNames, errorPrefix: ERROR_PREFIX
      });
    } catch (error) {
      attachSessionIdToError(error, parsed.sessionId);
      if (!allowBatchCorrection || input.mode !== "resume" || allowedToolNames.length < 2
        || !(error instanceof ActionBatchContractError) || error.code !== "ACTION_BATCH_CONTROL_TOOL_MIXED") throw error;
      const prompt = JSON.stringify({
        protocolVersion: VDT_CHECKPOINT_TURN_PROTOCOL_VERSION,
        type: "checkpoint_batch_correction",
        diagnostic: error.message,
        instruction: "No VDT calls from the rejected batch ran. Return one corrected checkpoint JSON object in this session. Send the required control call alone and wait for its result. Use the original allowed tools only. No native tools. This is the only correction attempt."
      });
      if (byteLength(prompt) > this.#maxPromptBytes) throw error;
      const corrected = await this.#execute({ ...input, prompt }, allowedToolNames, lease, false);
      return Object.freeze({
        ...corrected,
        inputHash: hashText(input.prompt),
        processSpawnCount: spawned.processSpawnCount + (corrected.processSpawnCount ?? 0),
        inferenceMs: spawned.inferenceMs + (corrected.inferenceMs ?? 0),
        outputBytes: spawned.outputBytes + (corrected.outputBytes ?? 0),
        segmentDiagnosticSummary: "Corrected one mixed control batch in the same Claude session before executing any VDT calls."
      });
    }
    return Object.freeze({
      sessionId: parsed.sessionId,
      inputHash: hashText(input.prompt),
      outputHash: hashText(JSON.stringify(turn)),
      turn,
      processSpawnCount: spawned.processSpawnCount,
      inferenceMs: spawned.inferenceMs,
      outputBytes: spawned.outputBytes
    });
  }
}

export { CLAUDE_CHECKPOINT_PROTOCOL_VERSION };
