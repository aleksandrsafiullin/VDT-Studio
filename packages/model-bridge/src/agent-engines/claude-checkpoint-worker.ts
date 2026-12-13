import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Socket } from "node:net";
import {
  byteLength,
  checkpointTransportError,
  containsCredentialLeak,
  type CheckpointCredentialEnvironmentEntry,
  type CheckpointProcessRequest,
  type CheckpointProcessResult
} from "./checkpoint-transport-common";

type WorkerOptions = Omit<CheckpointProcessRequest, "stdin" | "signal"> & {
  readonly credentials: readonly CheckpointCredentialEnvironmentEntry[];
  readonly maxLines: number;
  readonly checkEvent: (event: Record<string, unknown>) => void;
};

interface PendingReply {
  append(stream: "stdout" | "stderr", chunk: string): void;
  fail(error: Error): void;
}

function failed() {
  return checkpointTransportError("CLAUDE_CHECKPOINT_PROCESS_FAILED", "Claude checkpoint worker stopped before a valid reply.");
}

function invalid() {
  return checkpointTransportError("CLAUDE_CHECKPOINT_PROTOCOL_INVALID", "Claude checkpoint worker sent an unexpected stream event.");
}

/** One Claude stream per private environment. No user message is sent by initialize(). */
export class ClaudeCheckpointWorker {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #closed: Promise<void>;
  readonly #options: WorkerOptions;
  #pending: PendingReply | undefined;
  #failure: Error | undefined;
  #killTimer: NodeJS.Timeout | undefined;

  constructor(options: WorkerOptions) {
    this.#options = options;
    const env: Record<string, string> = { ...options.environment, CLAUDE_CODE_ENTRYPOINT: "sdk-ts" };
    try {
      this.#child = spawn(options.executable, [...options.args], {
        cwd: options.cwd,
        env: env as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true
      });
    } catch {
      throw failed();
    }
    const child = this.#child;
    const kill = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    };
    process.once("exit", kill);
    this.#closed = new Promise<void>(resolve => {
      child.once("close", () => {
        this.#failure ??= failed();
        this.#pending?.fail(this.#failure);
        clearTimeout(this.#killTimer);
        process.off("exit", kill);
        resolve();
      });
    });
    child.on("error", () => this.#terminate(failed()));
    child.stdin.on("error", () => this.#terminate(failed()));
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream].on("error", () => this.#terminate(failed()));
      child[stream].setEncoding("utf8").on("data", (chunk: string) => {
        if (this.#failure) return;
        // Never queue unsolicited output for a later turn.
        if (!this.#pending) return this.#terminate(invalid());
        try { this.#pending.append(stream, chunk); }
        catch (error) { this.#terminate(error instanceof Error ? error : invalid()); }
      });
    }
  }

  get alive(): boolean {
    return !this.#failure && this.#child.exitCode === null && this.#child.signalCode === null && this.#child.stdin.writable;
  }

  async initialize(): Promise<void> {
    const requestId = randomUUID();
    await this.#exchange({
      type: "control_request", request_id: requestId, request: { subtype: "initialize" }
    }, requestId);
  }

  async send(prompt: string, sessionId: string | undefined, signal: AbortSignal) {
    const startedAt = Date.now();
    const result = await this.#exchange({
      type: "user",
      message: { role: "user", content: prompt },
      session_id: sessionId ?? "",
      parent_tool_use_id: null
    }, undefined, signal);
    return {
      result,
      processSpawnCount: 0,
      inferenceMs: Math.max(0, Date.now() - startedAt),
      outputBytes: byteLength(result.stdout) + byteLength(result.stderr)
    };
  }

  stop(): Promise<void> {
    this.#terminate(checkpointTransportError("CLAUDE_CHECKPOINT_CANCELLED", "Claude checkpoint worker was released."));
    return this.#closed;
  }

  #setActive(active: boolean): void {
    const method = active ? "ref" : "unref";
    this.#child[method]();
    for (const stream of this.#child.stdio) (stream as Socket)[method]?.();
  }

  #terminate(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    this.#pending?.fail(error);
    this.#setActive(true);
    if (this.#child.exitCode === null && this.#child.signalCode === null) {
      this.#child.kill("SIGTERM");
      this.#killTimer = setTimeout(() => this.#child.kill("SIGKILL"), 1_000);
    }
  }

  #exchange(body: object, initializeId?: string, signal?: AbortSignal): Promise<CheckpointProcessResult> {
    signal?.throwIfAborted();
    if (!this.alive) throw this.#failure ?? failed();
    if (this.#pending) throw invalid();
    this.#setActive(true);
    const { maxOutputBytes, maxLines, credentials, timeoutMs } = this.#options;
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let lineStart = 0;
      let lines = 0;
      const bytes = { stdout: 0, stderr: 0 };
      let complete: NodeJS.Immediate | undefined;
      const onAbort = () => this.#terminate(checkpointTransportError("CLAUDE_CHECKPOINT_CANCELLED", "Claude checkpoint worker was cancelled."));
      const timer = setTimeout(() => this.#terminate(checkpointTransportError(
        "CLAUDE_CHECKPOINT_TIMEOUT", "Claude checkpoint worker timed out."
      )), initializeId ? Math.min(timeoutMs, 10_000) : timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        clearImmediate(complete);
        signal?.removeEventListener("abort", onAbort);
        this.#pending = undefined;
      };
      const screen = (text: string) => {
        if (containsCredentialLeak(text, credentials)) {
          throw checkpointTransportError("SECURITY_BOUNDARY_BREACH", "Claude checkpoint output exposed a server-owned credential.");
        }
      };
      this.#pending = {
        fail: error => { cleanup(); reject(error); },
        append: (stream, chunk) => {
          bytes[stream] += byteLength(chunk);
          if (bytes[stream] > maxOutputBytes) {
            throw checkpointTransportError("CLAUDE_CHECKPOINT_OUTPUT_TOO_LARGE", "Claude checkpoint process output exceeded its limit.");
          }
          if (stream === "stderr") {
            stderr += chunk;
            screen(stderr);
            return;
          }
          let start = stdout.length;
          stdout += chunk;
          for (let end = stdout.indexOf("\n", start); end >= 0; end = stdout.indexOf("\n", start)) {
            const line = stdout.slice(lineStart, end);
            start = lineStart = end + 1;
            if (!line.trim()) continue;
            screen(line);
            if (++lines > maxLines) {
              throw checkpointTransportError("CLAUDE_CHECKPOINT_OUTPUT_TOO_LARGE", "Claude output has too many lines.");
            }
            let event;
            try { event = JSON.parse(line); }
            catch { throw invalid(); }
            if (complete || typeof event?.type !== "string") throw invalid();
            if (initializeId) {
              if (event.type !== "control_response" || event.response?.request_id !== initializeId
                || event.response?.subtype !== "success") throw invalid();
            } else {
              // A tool permission request can stall awaiting a reply. Stop
              // immediately, before waiting for the terminal checkpoint.
              this.#options.checkEvent(event);
              if (event.type !== "result") continue;
            }
            // A terminal line delimits the turn, not EOF. Drain other ready
            // pipe events first, so coalesced duplicate results fail closed.
            complete = setImmediate(() => {
              cleanup();
              this.#setActive(false);
              resolve({ stdout, stderr, exitCode: 0, signal: null });
            });
          }
          if (complete && stdout.slice(lineStart).trim()) throw invalid();
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      try { this.#child.stdin.write(JSON.stringify(body) + "\n", "utf8"); }
      catch { this.#terminate(failed()); }
    });
  }
}
