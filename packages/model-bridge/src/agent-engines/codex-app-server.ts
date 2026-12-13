import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lstat, mkdir, mkdtemp, rm, rmdir, symlink } from "node:fs/promises";
import path from "node:path";
import {
  SMART_CODEX_CODE_MODE_CONFIG,
  SMART_CODEX_DISABLED_FEATURES
} from "../subscription-cli/codex/smart-policy";
import type { ReasoningEffort } from "../subscription-cli/reasoning";
import {
  SAFE_SESSION_ID,
  byteLength,
  checkpointTransportError,
  containsCredentialLeak,
  sameCanonicalWorkspacePath,
  type CheckpointCredentialEnvironmentEntry
} from "./checkpoint-transport-common";
import { codexCheckpointOutputSchema } from "./codex-output-schema";
import { resolveCodexItemType } from "./checkpoint-protocol-reporting";
import { extractSearchQuery, NativeWebSearchCollector } from "./native-web-search";
import type { ResumeCheckpointSegmentInput } from "./resume-checkpoint-engine-core";

export function codexCheckpointInstructions(disableNativeWebSearch = false): string {
  const search = disableNativeWebSearch
    ? "Native web search is disabled. Use only the supplied evidence."
    : "Native web search is permitted for public research only.";
  return `You are a VDT checkpoint agent. Follow the supplied output schema: call argsJson is a JSON-encoded object containing the chosen Gateway arguments (the host decodes it to canonical args). At most three calls per turn. Return the required JSON envelope. All file data and VDT operations go exclusively through the supplied action_batch gateway, never native shell, file, patch, MCP, or collaboration tools. ${search} No native filesystem investigation is needed or authorized. The private working directory is intentionally empty.`;
}

type Packet = Record<string, unknown>;
type Options = {
  executable: string;
  model: string;
  effort: ReasoningEffort | undefined;
  timeoutMs: number;
  maxOutputBytes: number;
  maxLines: number;
  credentials: readonly CheckpointCredentialEnvironmentEntry[];
  onSpawn(): void;
};

const passiveNotifications = new Set([
  "remoteControl/status/changed", "account/updated", "account/rateLimits/updated",
  "thread/status/changed", "thread/readState/changed", "thread/tokenUsage/updated",
  "thread/name/updated", "thread/compacted", "turn/moderationMetadata",
  "item/reasoning/summaryPartAdded", "model/safetyBuffering/updated", "deprecationNotice", "warning"
]);
const fail = (code: string, message: string) => checkpointTransportError(`CODEX_CHECKPOINT_${code}`, message);
const breach = () => checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Codex app-server violated the private checkpoint policy.");
const invalid = () => fail("PROTOCOL_INVALID", "Invalid Codex app-server response.");
const mismatch = () => fail("SESSION_MISMATCH", "Unexpected Codex thread or turn identity.");
const failed = () => fail("PROCESS_FAILED", "Codex app-server failed to complete its request.");

function packet(value: unknown): Packet {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Packet;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !SAFE_SESSION_ID.test(value)) throw invalid();
  return value;
}

// app-server has no --ignore-user-config. Keep the vendor login under
// vendor control. Only the checkpoint's private rollout store is shared
// with a future exec resume, never the user's other threads or settings.
export async function createCodexCheckpointHome(
  state: string, authHome: string | undefined, env: Readonly<Record<string, string>>, recovery: boolean
) {
  const home = await mkdtemp(path.join(state, "codex-"));
  const sessions = path.join(state, "sessions");
  let ownsStore = false;
  const dispose = async () => {
    await rm(home, { recursive: true, force: true });
    // A nonempty rollout store must survive process release for recovery.
    if (ownsStore) await rmdir(sessions).catch(() => undefined);
  };
  try {
    const tmp = path.join(home, "tmpdir");
    await mkdir(tmp, { mode: 0o700 });
    if (!recovery) {
      await mkdir(sessions, { mode: 0o700 });
      ownsStore = true;
    }
    const rolloutStore = await lstat(sessions);
    if (!rolloutStore.isDirectory() || rolloutStore.isSymbolicLink()
      || (process.getuid && (rolloutStore.uid !== process.getuid() || (rolloutStore.mode & 0o077) !== 0))) throw breach();
    await symlink(sessions, path.join(home, "sessions"), "dir");
    if (authHome) {
      const root = path.join(authHome, ".codex");
      const source = path.join(root, "auth.json");
      for (const file of [root, source]) {
        const stat = await lstat(file);
        if ((file === source ? !stat.isFile() : !stat.isDirectory()) || stat.isSymbolicLink()
          || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0))) throw breach();
      }
      await symlink(source, path.join(home, "auth.json"), "file");
    }
    const environment: Record<string, string> = { ...env, HOME: home, USERPROFILE: home, CODEX_HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
    return { home, environment, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

type Pending = {
  id: number;
  method: string;
  resolve(): void;
  reject(error: Error): void;
};

/** One stdio connection, one in-flight RPC, and at most one subscribed
 * thread. A failed request poisons this worker. A dispatched turn is never
 * resubmitted through exec, even if no acknowledgement reached the host. */
export class CodexAppServer {
  #child?: ChildProcessWithoutNullStreams;
  #home?: Awaited<ReturnType<typeof createCodexCheckpointHome>>;
  #workspace?: string;
  #closed: Promise<void> = Promise.resolve();
  #failure?: Error;
  #ready = false;
  #busy = false;
  #pending: Pending | undefined;
  #requestId = 0;
  #thread: string | undefined;
  readonly #detachedThreads = new Set<string>();
  #turn: string | undefined;
  #started = false;
  #buffer = "";
  #stderr = "";
  #bytes = 0;
  #lines = 0;
  #messages = new Map<string, string>();
  #searches = new NativeWebSearchCollector();
  #searchDisabled = false;

  constructor(readonly options: Options) {}

  get available(): boolean { return this.ready && !this.#busy && !this.#thread; }
  get ready(): boolean {
    return this.#ready && !this.#failure && this.#child?.exitCode === null
      && this.#child.signalCode === null && this.#child.stdin.writable;
  }

  async start(workspace: string, state: string, authHome: string | undefined, env: Readonly<Record<string, string>>): Promise<void> {
    this.#workspace = workspace;
    const home = this.#home = await createCodexCheckpointHome(state, authHome, env, false);
    if (this.#failure) throw this.#failure;
    const child = this.#child = spawn(this.options.executable, [
      "app-server", "--stdio", "--strict-config",
      ...SMART_CODEX_DISABLED_FEATURES.flatMap(feature => ["--disable", feature]),
      ...[...SMART_CODEX_CODE_MODE_CONFIG, "mcp_servers={}", "project_doc_max_bytes=0",
        'sandbox_mode="read-only"', 'approval_policy="never"', "tools.update_plan.enabled=false",
        "tools.experimental_request_user_input.enabled=false"
      ].flatMap(config => ["-c", config])
    ], {
      cwd: workspace, env: home.environment as NodeJS.ProcessEnv,
      stdio: "pipe", windowsHide: true, shell: false, detached: process.platform !== "win32"
    });
    this.options.onSpawn();
    process.once("exit", this.#onExit);
    this.#closed = new Promise<void>(resolve => {
      child.once("close", () => {
        process.off("exit", this.#onExit);
        this.#stop(failed());
        resolve();
      });
    });
    for (const stream of [child, child.stdin, child.stdout, child.stderr]) stream.on("error", () => this.#stop(failed()));
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.#receive(chunk, false));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => this.#receive(chunk, true));
    await this.#run(10_000, undefined, async () => {
      await this.#request("initialize", {
        clientInfo: { name: "vdt_studio", title: "VDT Studio", version: "0.1.0" },
        capabilities: { experimentalApi: true, optOutNotificationMethods: [
          "item/agentMessage/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta"
        ] }
      });
      this.#send({ method: "initialized", params: {} });
      this.#ready = true;
    });
  }

  async segment(input: ResumeCheckpointSegmentInput, workspace: string, allowedToolNames: readonly string[]) {
    const start = Date.now();
    if (input.model !== this.options.model || workspace !== this.#workspace || input.expectedSessionId !== this.#thread) throw mismatch();
    if (input.mode === "resume" && this.#searchDisabled !== (input.disableNativeWebSearch === true)) throw mismatch();
    return this.#run(this.options.timeoutMs, input.signal, async () => {
      this.#messages.clear();
      this.#searches = new NativeWebSearchCollector();
      if (input.mode === "open") {
        this.#searchDisabled = input.disableNativeWebSearch === true;
        // Research mode is only known at checkout. Initialize at selection,
        // then start one durable thread with the run's exact search policy.
        await this.#request("thread/start", {
          ...(input.model === "auto" ? {} : { model: input.model }),
          cwd: workspace, sandbox: "read-only", approvalPolicy: "never",
          environments: [], useSearchMcp: false, ephemeral: false,
          developerInstructions: codexCheckpointInstructions(this.#searchDisabled),
          config: { web_search: this.#searchDisabled ? "disabled" : input.forceNativeWebSearch ? "live" : "cached",
            ...(this.options.effort ? { model_reasoning_effort: this.options.effort } : {}) }
        });
      }
      if (!this.#thread) throw mismatch();
      this.#turn = undefined;
      this.#started = false;
      await this.#request("turn/start", {
        threadId: this.#thread, input: [{ type: "text", text: input.prompt, text_elements: [] }],
        environments: [], effort: this.options.effort, outputSchema: codexCheckpointOutputSchema(allowedToolNames)
      });
      if (!this.#messages.size) throw invalid();
      return {
        sessionId: this.#thread, messages: [...this.#messages.values()], nativeWebSearch: this.#searches.snapshot(),
        inferenceMs: Math.max(0, Date.now() - start), outputBytes: this.#bytes, processSpawnCount: 0
      };
    });
  }

  async reset(): Promise<boolean> {
    if (!this.ready || this.#busy) return false;
    await this.#run(3_000, undefined, async () => {
      if (this.#thread) await this.#request("thread/unsubscribe", { threadId: this.#thread });
      if (this.#buffer.length) throw invalid();
      this.#stderr = "";
      this.#thread = this.#turn = undefined;
      this.#searchDisabled = false;
      this.#messages.clear();
      this.#searches = new NativeWebSearchCollector();
    });
    return this.ready;
  }

  stop(): void {
    this.#stop(fail("CANCELLED", "Codex checkpoint worker was released."));
  }

  async dispose(): Promise<void> {
    this.stop();
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.#closed,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(checkpointTransportError(
            "CLEANUP_UNCONFIRMED", "Codex app-server did not confirm shutdown."
          )), 3_000);
        })
      ]);
    } finally {
      clearTimeout(timeout);
    }
    await this.#home?.dispose();
  }

  #kill(signal: NodeJS.Signals) {
    const child = this.#child;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-child.pid, signal);
    } catch { /* May have already exited. Only close confirms disposal. */ }
  }

  #onExit = () => this.#kill("SIGKILL");

  #stop(error: Error): void {
    if (this.#failure) return;
    if (this.#pending?.method === "turn/start" && this.#thread) {
      const search = this.#searches.snapshot();
      Object.assign(error, { sessionId: this.#thread, ...(search ? { nativeWebSearch: search } : {}) });
    }
    this.#failure = error;
    this.#pending?.reject(error);
    this.#pending = undefined;
    this.#kill("SIGTERM");
    const timer = setTimeout(this.#onExit, 300);
    void this.#closed.then(() => clearTimeout(timer));
  }

  #ref(active: boolean) {
    const child = this.#child!;
    for (const handle of [child, child.stdin, child.stdout, child.stderr]) {
      // Pipe handles expose ref/unref at runtime, unlike generic Readable.
      const pipe = handle as { ref?(): void; unref?(): void };
      if (active) pipe.ref?.();
      else pipe.unref?.();
    }
  }

  async #run<T>(ms: number, signal: AbortSignal | undefined, fn: () => Promise<T>): Promise<T> {
    if (this.#failure) throw this.#failure;
    if (this.#busy) throw fail("BUSY", "Codex checkpoint worker is already processing a request.");
    signal?.throwIfAborted();
    this.#busy = true;
    this.#ref(true);
    this.#bytes = byteLength(this.#buffer);
    this.#lines = 0;
    const abort = () => this.#stop(fail("CANCELLED", "Codex checkpoint was cancelled."));
    const timer = setTimeout(() => this.#stop(fail("TIMEOUT", "Codex app-server timed out.")), Math.min(ms, this.options.timeoutMs));
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await fn();
      if (this.#failure) throw this.#failure;
      return result;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      this.#busy = false;
      if (!this.#failure) this.#ref(false);
    }
  }

  #send(body: Packet) {
    if (this.#failure) throw this.#failure;
    this.#child!.stdin.write(JSON.stringify(body) + "\n");
  }

  #request(method: string, params: Packet): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const id = ++this.#requestId;
      this.#pending = { id, method, resolve, reject };
      this.#send({ id, method, params });
    });
  }

  #receive(chunk: string, stderr: boolean) {
    if (this.#failure) return;
    try {
      this.#bytes += byteLength(chunk);
      if (this.#bytes > this.options.maxOutputBytes) throw fail("OUTPUT_TOO_LARGE", "Codex app-server exceeded its output limit.");
      if (stderr) {
        const text = this.#stderr + chunk;
        if (containsCredentialLeak(text, this.options.credentials)) throw breach();
        this.#stderr = text.slice(-16 * 1024);
        return;
      }
      const lines = (this.#buffer + chunk).split("\n");
      this.#buffer = lines.pop()!;
      for (const line of lines) {
        if (++this.#lines > this.options.maxLines) throw fail("OUTPUT_TOO_LARGE", "Codex app-server emitted too many lines.");
        if (containsCredentialLeak(line, this.options.credentials)) throw breach();
        this.#packet(packet(JSON.parse(line)));
      }
    } catch (error) {
      this.#stop(error instanceof Error && "code" in error ? error : invalid());
    }
  }

  #packet(event: Packet) {
    const pending = this.#pending;
    if ("id" in event) {
      // Never grant server-initiated requests, including approvals and tools.
      if ("method" in event) throw breach();
      if (!pending || event.id !== pending.id || "error" in event) throw failed();
      const result = packet(event.result);
      if (pending.method === "initialize") {
        if (!sameCanonicalWorkspacePath(result.codexHome, this.#home!.home)) throw breach();
      } else if (pending.method === "thread/start") {
        const thread = packet(result.thread);
        const sandbox = packet(result.sandbox);
        if (result.approvalPolicy !== "never" || sandbox.type !== "readOnly" || sandbox.networkAccess !== false
          || !sameCanonicalWorkspacePath(result.cwd, this.#workspace!) || result.modelProvider !== "openai"
          || !Array.isArray(result.instructionSources) || result.instructionSources.length
          || !Array.isArray(thread.environments) || thread.environments.length || thread.ephemeral !== false) throw breach();
        if ((this.options.model !== "auto" && result.model !== this.options.model)
          || (this.options.effort && this.options.effort !== result.reasoningEffort)) throw mismatch();
        this.#thread = identifier(thread.id);
        if (this.#detachedThreads.has(this.#thread) || thread.forkedFromId || thread.parentThreadId
          || (Array.isArray(thread.turns) && thread.turns.length)) throw mismatch();
      } else if (pending.method === "thread/unsubscribe") {
        if (!this.#thread || result.status !== "unsubscribed") throw invalid();
        // thread/closed may be coalesced with this reply in the same chunk.
        this.#detachedThreads.add(this.#thread);
      } else {
        const turn = packet(result.turn);
        if (this.#turn || turn.status !== "inProgress" || turn.error || (Array.isArray(turn.items) && turn.items.length)) throw invalid();
        this.#turn = identifier(turn.id);
        return; // Request acknowledgement is not terminal completion.
      }
      this.#pending = undefined;
      pending.resolve();
      return;
    }
    const method = event.method;
    if (typeof method !== "string") throw invalid();
    if (method === "error") throw failed();
    const params = packet(event.params);
    if (passiveNotifications.has(method)) return;
    if (method === "thread/started") {
      if (identifier(packet(params.thread).id) !== this.#thread) throw mismatch();
      return;
    }
    if (method === "thread/closed") {
      const id = identifier(params.threadId);
      if (this.#detachedThreads.has(id) || (pending?.method === "thread/unsubscribe" && id === this.#thread)) return;
      throw mismatch();
    }
    if (pending?.method !== "turn/start" || !this.#turn || params.threadId !== this.#thread) throw mismatch();
    if (method === "item/started" || method === "item/completed") {
      if (!this.#started || params.turnId !== this.#turn) throw mismatch();
      this.#item(packet(params.item), method === "item/completed");
      return;
    }
    if (method !== "turn/started" && method !== "turn/completed") throw breach();
    const turn = packet(params.turn);
    if (turn.id !== this.#turn) throw mismatch();
    if (method === "turn/started") {
      if (this.#started || turn.status !== "inProgress" || turn.error || (Array.isArray(turn.items) && turn.items.length)) throw invalid();
      this.#started = true;
      return;
    }
    if (!this.#started || turn.status !== "completed" || turn.error) throw failed();
    if (Array.isArray(turn.items)) for (const item of turn.items) this.#item(packet(item), true);
    this.#pending = undefined;
    pending.resolve();
  }

  #item(item: Packet, completed: boolean) {
    const type = resolveCodexItemType(item);
    if (!type.agreed) throw breach();
    switch (type.type) {
      case "userMessage":
      case "reasoning":
      case "contextCompaction":
        return;
      case "webSearch":
        if (this.#searchDisabled) throw breach();
        this.#searches.observe({ id: identifier(item.id), query: extractSearchQuery(item) });
        return;
      case "agentMessage":
        if (completed) {
          const id = identifier(item.id);
          if (typeof item.text !== "string" || (this.#messages.has(id) && this.#messages.get(id) !== item.text)) throw invalid();
          this.#messages.set(id, item.text);
        }
        return;
      default: throw breach();
    }
  }
}
