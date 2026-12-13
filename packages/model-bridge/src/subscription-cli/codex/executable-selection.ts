import { inside, currentWorkspaceRoot } from "../executable-scope";
import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { CODEX_MODEL_CATALOG_MAX_BYTES } from "./constants";
import { localWindowsPath, windowsCodexCandidates } from "./windows-executable";

export const CODEX_SELECTION_LIMITS = Object.freeze({
  maxDirectories: 128,
  maxCandidates: 8,
  concurrency: 2,
  versionTimeoutMs: 1_500,
  terminationGraceMs: 1_250,
  taskkillTimeoutMs: 1_000,
  maxVersionBytes: 64 * 1024
});

export interface CodexExecutableSelectionOptions {
  path?: string;
  platform?: NodeJS.Platform;
  pathExt?: string;
  env?: NodeJS.ProcessEnv;
  /** Trusted host override; an explicit PATH otherwise disables app discovery. */
  applicationDirectories?: readonly string[];
  executableCheck?: (candidate: string) => Promise<boolean>;
  versionProbe?: (executable: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;
  signal?: AbortSignal;
  /** Smart execution must retain evidence and quarantine if close is unknown. */
  requireConfirmedCleanup?: boolean;
}

export interface SelectedCodexExecutable {
  executable: string;
  alias: "codex";
  version: string | null;
  error?: string;
}

interface Version {
  core: number[];
  prerelease: string[];
}

function versionOf(value: string | null): Version | undefined {
  const match = value?.match(/^(?:codex(?:-cli)?\s+)?v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!match) return undefined;
  const core = match.slice(1, 4).map(Number);
  const prerelease = match[4]?.split(".") ?? [];
  if (core.some((part) => !Number.isSafeInteger(part)) || prerelease.some((part) => /^0\d+$/.test(part))) return undefined;
  return { core, prerelease };
}

function compareVersions(left: Version, right: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference) return difference;
  }
  if (!left.prerelease.length || !right.prerelease.length) return Number(!left.prerelease.length) - Number(!right.prerelease.length);
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === b) continue;
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return a.length !== b.length ? a.length - b.length : a < b ? -1 : 1;
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

async function candidatesOnPath(options: CodexExecutableSelectionOptions): Promise<string[]> {
  const platform = options.platform ?? process.platform;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const env = options.env ?? process.env;
  const appDirectories = options.applicationDirectories ?? (platform === "darwin" && options.path === undefined
    ? ["/Applications", ...(env.HOME && path.posix.isAbsolute(env.HOME) ? [path.posix.join(env.HOME, "Applications")] : [])]
      .map((directory) => path.posix.join(directory, "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS"))
    : []);
  const directories = [...(options.path ?? env.PATH ?? "").split(platform === "win32" ? ";" : ":"), ...appDirectories]
    .filter((directory) => pathApi.isAbsolute(directory) && !directory.includes("\0"))
    .slice(0, CODEX_SELECTION_LIMITS.maxDirectories);
  const workspace = await currentWorkspaceRoot();
  const seen = new Set<string>();
  for (const directory of directories) {
    if (inside(workspace, directory)) continue;
    const candidates = platform === "win32" ? await windowsCodexCandidates(directory) : [pathApi.join(directory, "codex")];
    for (const candidate of candidates) {
      if (inside(workspace, candidate)) continue;
      try {
        const info = await lstat(candidate);
        if (!info.isFile() && !info.isSymbolicLink()) continue;
        const resolved = await realpath(candidate);
        if (platform === "win32" && (!localWindowsPath(resolved) || !/\.exe$/i.test(resolved))) continue;
        if (!path.isAbsolute(resolved) || inside(workspace, resolved) || !(await lstat(resolved)).isFile()) continue;
        await access(resolved, constants.X_OK);
        if (options.executableCheck && !await options.executableCheck(candidate)) continue;
        seen.add(resolved);
        if (seen.size >= CODEX_SELECTION_LIMITS.maxCandidates) return [...seen];
      } catch {
        // Only reviewed executable names resolving to regular files outside the workspace are eligible.
      }
    }
  }
  return [...seen];
}

function versionEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV ?? "production" };
  for (const key of ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "LC_CTYPE", "SystemRoot", "WINDIR"]) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result;
}

/** Owned, bounded version subprocess. Extra argv comes only from a saved host
 * profile, never from an AI completion request. */
export async function probeOwnedCliVersion(executable: string, cwd: string, env: NodeJS.ProcessEnv, options: CodexExecutableSelectionOptions, versionArgs: readonly string[] = ["--version"], timeoutMs: number = CODEX_SELECTION_LIMITS.versionTimeoutMs): Promise<{ stdout: string; stderr: string }> {
  return probeOwnedCliOutput(executable, cwd, env, options, versionArgs, timeoutMs);
}

/** Runs a bounded host-owned metadata command, optionally stopping at a response on stdout. */
export async function probeOwnedCliOutput(
  executable: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: Pick<CodexExecutableSelectionOptions, "signal" | "requireConfirmedCleanup">,
  args: readonly string[],
  timeoutMs: number,
  conversation?: { input: string; responseComplete: (stdout: string) => boolean }
): Promise<{ stdout: string; stderr: string }> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd, env, shell: false, windowsHide: true, detached: process.platform !== "win32",
      stdio: [conversation ? "pipe" : "ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let failure: Error | undefined;
    let responseReceived = false;
    let settled = false;
    let terminating = false;
    let termination: Promise<void> = Promise.resolve();
    let terminationDeadline: NodeJS.Timeout | undefined;
    const stdoutDecoder = new StringDecoder("utf8"), stderrDecoder = new StringDecoder("utf8");
    const abort = () => { failure ??= Object.assign(new Error("CLI metadata probe cancelled."), { code: "CANCELLED", name: "AbortError" }); terminate(); };
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (terminationDeadline) clearTimeout(terminationDeadline);
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.unref();
      if (error) reject(error);
      else resolve({ stdout: stdout + stdoutDecoder.end(), stderr: stderr + stderrDecoder.end() });
    };
    const terminate = () => {
      if (terminating) return;
      terminating = true;
      // A dead parent or escaped descendant can keep inherited pipes open indefinitely.
      // Settlement must therefore be independent of both exit and close events.
      terminationDeadline = setTimeout(() => {
        finish(options.requireConfirmedCleanup
          ? Object.assign(new Error("CLI metadata probe cleanup could not be confirmed."), { code: "CLEANUP_UNCONFIRMED", retainedDirectory: cwd })
          : failure ?? new Error("CLI metadata probe cleanup timed out."));
      }, CODEX_SELECTION_LIMITS.terminationGraceMs);
      if (!child.pid) return;
      if (process.platform === "win32") {
        const taskkill = path.win32.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32", "taskkill.exe");
        termination = new Promise((done) => {
          let completed = false;
          let killer: ReturnType<typeof execFile> | undefined;
          const complete = () => {
            if (completed) return;
            completed = true;
            clearTimeout(killerDeadline);
            killer?.kill("SIGKILL");
            killer?.stdout?.destroy();
            killer?.stderr?.destroy();
            killer?.unref();
            child.kill("SIGKILL");
            done();
          };
          const killerDeadline = setTimeout(complete, CODEX_SELECTION_LIMITS.taskkillTimeoutMs);
          try {
            killer = execFile(taskkill, ["/pid", String(child.pid), "/T", "/F"], {
              timeout: CODEX_SELECTION_LIMITS.taskkillTimeoutMs, killSignal: "SIGKILL", maxBuffer: 1024, windowsHide: true, shell: false
            }, complete);
          } catch {
            complete();
          }
        });
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      }
    };
    const timeout = setTimeout(() => {
      failure ??= Object.assign(new Error("CLI metadata probe timed out."), { code: "METADATA_TIMEOUT" });
      terminate();
    }, timeoutMs);
    const maxBytes = args.length === 2 && args[0] === "debug" && args[1] === "models"
      ? CODEX_MODEL_CATALOG_MAX_BYTES : CODEX_SELECTION_LIMITS.maxVersionBytes;
    const collect = (chunk: Buffer, stream: "stdout" | "stderr") => {
      if (failure || settled || responseReceived) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        failure = new Error("CLI metadata output exceeded the limit.");
        terminate();
        return;
      }
      if (stream === "stderr") {
        stderr += stderrDecoder.write(chunk);
        return;
      }
      stdout += stdoutDecoder.write(chunk);
      if (conversation?.responseComplete(stdout)) {
        responseReceived = true;
        clearTimeout(timeout);
        terminate();
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => collect(chunk, "stdout"));
    child.stderr?.on("data", (chunk: Buffer) => collect(chunk, "stderr"));
    child.once("error", () => {
      failure ??= new Error("CLI metadata probe failed.");
      terminate();
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      // Version wrappers may fork: clean the owned POSIX group even after a successful parent exits.
      if (process.platform !== "win32") terminate();
      void termination.then(() => finish(failure ?? (!responseReceived && (code !== 0 || conversation) ? new Error("CLI metadata probe failed.") : undefined)));
    });
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) abort();
    if (conversation && child.stdin && !failure) {
      child.stdin.on("error", () => {
        if (responseReceived) return;
        failure ??= new Error("CLI metadata probe input failed.");
        terminate();
      });
      // Interactive metadata protocols can close when they see EOF.
      child.stdin.write(conversation.input, "utf8");
    }
  });
}

/** Shared by detection and execution. No installation, configuration edits, model calls or app-specific paths. */
export async function selectCodexExecutable(options: CodexExecutableSelectionOptions = {}): Promise<SelectedCodexExecutable | null> {
  options.signal?.throwIfAborted();
  const candidates = await candidatesOnPath(options);
  if (!candidates.length) return null;
  const cwd = await mkdtemp(path.join(os.tmpdir(), "vdt-codex-selection-"));
  let retained = false;
  try {
    const env = versionEnvironment(options.env ?? process.env);
    const results: SelectedCodexExecutable[] = [];
    let timedOut = false;
    let next = 0;
    const probes = await Promise.allSettled(Array.from({ length: Math.min(candidates.length, CODEX_SELECTION_LIMITS.concurrency) }, async () => {
      while (next < candidates.length) {
        options.signal?.throwIfAborted();
        const index = next++;
        const executable = candidates[index]!;
        try {
          const result = options.versionProbe
            ? await options.versionProbe(executable, ["--version"])
            : await probeOwnedCliVersion(executable, cwd, env, options, ["--version"], options.requireConfirmedCleanup ? 4_000 : undefined);
          const raw = `${result.stdout}\n${result.stderr}`.trim().split(/\r?\n/, 1)[0]?.trim().slice(0, 160) || null;
          const version = versionOf(raw) ? raw : null;
          results[index] = {
            executable, alias: "codex", version,
            ...(version ? {} : { error: "Codex CLI version was not recognized." })
          };
        } catch (error) {
          if (options.requireConfirmedCleanup && error && typeof error === "object" && "code" in error && error.code === "CLEANUP_UNCONFIRMED") { retained = true; throw error; }
          if (options.signal?.aborted) throw error;
          if ((error as { code?: string })?.code === "METADATA_TIMEOUT") timedOut = true;
          results[index] = { executable, alias: "codex", version: null, error: "Codex CLI version probe failed." };
        }
      }
    }));
    const rejected = probes.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected.length) throw rejected.find(result => result.reason?.code === "CLEANUP_UNCONFIRMED")?.reason ?? rejected[0]!.reason;
    let selected = results[0]!;
    for (const result of results.slice(1)) {
      const version = versionOf(result.version);
      const current = versionOf(selected.version);
      if (version && (!current || compareVersions(version, current) > 0)) selected = result;
    }
    if (options.requireConfirmedCleanup && !selected.version && timedOut) {
      throw Object.assign(new Error("Codex CLI version could not be verified before the deadline."), { code: "METADATA_TIMEOUT" });
    }
    return selected;
  } finally {
    if (!retained) await rm(cwd, { recursive: true, force: true });
  }
}
