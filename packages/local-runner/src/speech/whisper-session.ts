import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import path from "node:path";
import { SpeechError } from "./admission";
import type { SpeechLanguage } from "./catalog";

type Backend = "metal" | "cpu";
interface WorkerConfig { executable: string; digest: string; model: string; language: SpeechLanguage }
const failure = () => new SpeechError("Local recognition stopped. Restart dictation or choose a smaller model.");
const HEADER_SIZE = 12;
const MAX_REPLY = 80_000;

// The package host strips inherited settings and injects the path and digest
// of its signed resource. Verify again before each launch, including CPU retry.
async function verifiedWorker(config: WorkerConfig): Promise<boolean> {
  try {
    const metadata = await lstat(config.executable);
    if (!metadata.isFile() || metadata.size <= 0 || metadata.size > 64 * 1024 ** 2) return false;
    const handle = await open(config.executable, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
    try {
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        bytes += chunk.length;
        if (bytes > metadata.size) return false;
        hash.update(chunk);
      }
      return bytes === metadata.size && hash.digest("hex") === config.digest;
    } finally { await handle.close(); }
  } catch { return false; }
}

function workerEnvironment(backend: Backend): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { LANG: "en_US.UTF-8", NODE_ENV: "production" };
  for (const key of ["TMPDIR", "TMP", "TEMP", "SystemRoot", "WINDIR"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (backend === "cpu") env.GGML_METAL_DEVICES = "0";
  return env;
}

/** Private framed pipe. At most one response may be outstanding at any time. */
class Decoder {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #closed: Promise<void>;
  #stopping = false;
  #sequence = 0;
  #read: ((chunk: Buffer) => void) | undefined;
  #reject: (() => void) | undefined;
  #invalid = false;
  get invalidReply(): boolean { return this.#invalid; }

  constructor(config: WorkerConfig, readonly backend: Backend) {
    const child = this.#child = spawn(config.executable, [config.model, config.language, backend], {
      cwd: path.dirname(config.executable), env: workerEnvironment(backend),
      stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false
    });
    const stop = () => { void this.close(); };
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.stderr.on("error", stop);
    // Never relay model diagnostics. A healthy worker emits only framed stdout.
    child.stderr.resume();
    child.stdout.on("data", (chunk: Buffer) => {
      if (!this.#read) this.invalidate();
      else this.#read(chunk);
    });
    this.#closed = new Promise<void>(resolve => child.once("close", () => {
      this.#stopping = true;
      this.#reject?.();
      resolve();
    }));
  }

  close(): Promise<void> {
    if (!this.#stopping) {
      this.#stopping = true;
      this.#child.stdin.destroy();
      this.#child.kill("SIGKILL");
    }
    return this.#closed;
  }

  private invalidate(): void {
    this.#invalid = true;
    void this.close();
  }

  async ready(): Promise<void> {
    if (await this.frame(0, 0) !== this.backend) throw failure();
  }

  async transcribe(wav: Buffer): Promise<string> {
    const sequence = ++this.#sequence;
    const frame = Buffer.allocUnsafe(8 + wav.length);
    frame.writeUInt32LE(sequence);
    frame.writeUInt32LE(wav.length, 4);
    wav.copy(frame, 8);
    return this.frame(sequence, wav.length, frame);
  }

  private frame(sequence: number, bytes: number, request?: Buffer): Promise<string> {
    if (this.#stopping || this.#read) return Promise.reject(failure());
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { void this.close(); }, 45_000);
      const payload = Buffer.allocUnsafe(HEADER_SIZE + MAX_REPLY);
      let used = 0;
      const clear = () => {
        clearTimeout(timer);
        this.#read = this.#reject = undefined;
      };
      this.#reject = () => { clear(); reject(failure()); };
      this.#read = chunk => {
        if (this.#stopping) return;
        if (used + chunk.length > payload.length) return this.invalidate();
        used += chunk.copy(payload, used);
        if (used < HEADER_SIZE) return;
        const size = payload.readUInt32LE(8);
        if (payload.readUInt32LE(0) !== sequence || payload.readUInt32LE(4) !== bytes ||
            size > MAX_REPLY || used > HEADER_SIZE + size) {
          return this.invalidate();
        }
        if (used < HEADER_SIZE + size) return;
        try {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(HEADER_SIZE, used));
          clear();
          resolve(text);
        } catch { this.invalidate(); }
      };
      if (request) this.#child.stdin.write(request);
    });
  }
}

/** One model, language and capture grant. No shared process between users or projects. */
export class WhisperSession {
  #active: Decoder | undefined;
  #ready: Promise<Decoder | undefined>;
  #closed = false;

  static get configured(): boolean {
    return process.env.VDT_WHISPER_WORKER_PATH !== undefined || process.env.VDT_WHISPER_WORKER_SHA256 !== undefined;
  }

  static identity(): Pick<WorkerConfig, "executable" | "digest"> | undefined {
    const executable = process.env.VDT_WHISPER_WORKER_PATH;
    const digest = process.env.VDT_WHISPER_WORKER_SHA256;
    const name = process.platform === "win32" ? "vdt-whisper-worker.exe" : "vdt-whisper-worker";
    if (!executable || !digest || !path.isAbsolute(executable) || path.basename(executable) !== name ||
        !/^[0-9a-f]{64}$/.test(digest)) return;
    return { executable: path.normalize(executable), digest };
  }

  static open(model: string, language: SpeechLanguage): WhisperSession | undefined {
    const identity = this.identity();
    if (identity) return new WhisperSession({ ...identity, model, language });
  }

  private constructor(private readonly config: WorkerConfig) {
    // Overlap load with microphone permission and capture. The first job waits
    // for readiness. If neither backend can load, use the pinned legacy CLI.
    this.#ready = this.start(process.platform === "darwin" && process.arch === "arm64" ? "metal" : "cpu");
  }

  private async start(backend: Backend): Promise<Decoder | undefined> {
    if (this.#closed) return;
    const verified = await verifiedWorker(this.config);
    if (!verified || this.#closed) return;
    try {
      const decoder = this.#active = new Decoder(this.config, backend);
      await decoder.ready();
      return decoder;
    } catch {
      await this.#active?.close();
      if (backend === "metal") return this.start("cpu");
      return;
    }
  }

  async transcribe(wav: Buffer, signal: AbortSignal): Promise<string | undefined> {
    signal.throwIfAborted();
    const stop = () => { void this.close(); };
    // One wall-clock bound across remaining startup, inference and CPU retry.
    const deadline = setTimeout(stop, 45_000);
    signal.addEventListener("abort", stop, { once: true });
    try {
      const decoder = await this.#ready;
      if (this.#closed) throw failure();
      if (!decoder) return;
      try {
        return await decoder.transcribe(wav);
      } catch (error) {
        await decoder.close();
        if (this.#closed || decoder.invalidReply) throw error;
        if (decoder.backend !== "metal") return;
        // Metal can fail during the first graph execution. Retry this fragment
        // on the same machine, after the old process exits, then stay on CPU.
        this.#ready = this.start("cpu");
        const cpu = await this.#ready;
        if (this.#closed) throw error;
        if (!cpu) return;
        try { return await cpu.transcribe(wav); }
        catch (cpuError) {
          if (this.#closed || cpu.invalidReply) throw cpuError;
          return;
        }
      }
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener("abort", stop);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#active?.close();
    await this.#ready;
  }
}
