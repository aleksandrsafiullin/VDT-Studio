import { createHash, randomBytes } from "node:crypto";
import { lstat, mkdir, rmdir, stat } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { ReviewLinkUnavailable } from "./semantic-review";
import type { ResumeCheckpointEnvironment, ResumeCheckpointEnvironmentFactoryInput } from "@vdt-studio/model-bridge/node";

type Environment = ResumeCheckpointEnvironment;
type Slug = "claude" | "codex";
interface Transport {
  executeSegment?: import("@vdt-studio/model-bridge/node").ResumeCheckpointTransport["executeSegment"];
  warm(environment: Environment, model: string): Promise<void>;
  isWarm(environment: Environment): boolean;
  release(environment: Environment): void | Promise<void>;
  /** Only transports with verifiable conversation detachment implement this. */
  reset?(environment: Environment): Promise<boolean>;
}

export interface CliWorkerProfile {
  readonly slug: Slug;
  readonly transport: Transport;
  readonly credentials: () => Array<{ name: string; value: string }>;
  readonly forbiddenRoots: () => readonly string[];
}

type Selection = { profile: CliWorkerProfile; model: string };
type Worker = { environment: Environment & { environmentId: string }; epoch: string };
type Slot = Promise<Worker | undefined>;

function identity(slug: Slug, bindingId: string, nonce: string) {
  return slug + "-" + createHash("sha256").update(bindingId).update("\0").update(nonce).digest("hex").slice(0, 32);
}

async function credentialEpoch(profile: CliWorkerProfile) {
  // Inspect only file metadata. An auth-file rotation invalidates
  // a parked process before it can see another project's data.
  const file = profile.slug === "codex" ? ".codex/auth.json" : ".claude/.credentials.json";
  const meta = await stat(path.join(homedir(), file)).catch(() => undefined);
  return meta ? [meta.dev, meta.ino, meta.mtimeMs, meta.size].join("/") : "";
}

// A previous Codex thread can recover while the same server has a new
// thread. Closing recovery must not remove the active worker's empty cwd.
const workspaceOwners = new Map<string, number>();
function dropOwner(workspace: string) {
  const remaining = (workspaceOwners.get(workspace) ?? 1) - 1;
  if (remaining) workspaceOwners.set(workspace, remaining);
  else workspaceOwners.delete(workspace);
  return remaining;
}

async function emptyWorkspace(profile: CliWorkerProfile, bindingId: string, workspaceNonce?: string, recovery = false) {
  const nonce = workspaceNonce ?? randomBytes(16).toString("hex");
  if (!/^[0-9a-f]{32}$/u.test(nonce)) throw new Error("Invalid private CLI workspace token.");
  const root = path.join(tmpdir(), `vdt-studio-${profile.slug}-warm-${nonce}`);
  const privateWorkspacePath = path.join(root, "workspace");
  const privateStatePath = path.join(root, "state");
  const forbiddenRoots = profile.forbiddenRoots();
  const credentialEnvironment = profile.credentials();
  const created: string[] = [];
  workspaceOwners.set(privateWorkspacePath, (workspaceOwners.get(privateWorkspacePath) ?? 0) + 1);
  try {
    for (const dir of [root, privateWorkspacePath, privateStatePath]) {
      try {
        await mkdir(dir, { mode: 0o700 });
        created.push(dir);
      } catch (error) {
        if (!recovery || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const metadata = await lstat(dir);
        if (!metadata.isDirectory() || metadata.isSymbolicLink()
          || (process.getuid && (metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0))) {
          throw new Error("The private CLI recovery directory is unsafe.");
        }
      }
    }
  } catch (error) {
    if (!dropOwner(privateWorkspacePath)) {
      for (const dir of created.reverse()) await rmdir(dir).catch(() => undefined);
    }
    throw error;
  }
  return {
    workspaceNonce: nonce,
    environmentId: identity(profile.slug, bindingId, nonce),
    privateWorkspacePath, privateStatePath,
    trustedSubscriptionAuthHomePath: homedir(),
    preauthorizeEmptyWorkspace: false,
    forbiddenRoots, credentialEnvironment
  };
}

async function removeEmptyWorkspace(env: Environment) {
  if (dropOwner(env.privateWorkspacePath)) return;
  // Never recursively erase unexpected content, links, or CLI history.
  for (const dir of [env.privateStatePath, env.privateWorkspacePath, path.dirname(env.privateWorkspacePath)]) {
    await rmdir(dir).catch(() => undefined);
  }
}

// A one-shot process resumes against its vendor's normal login store. Unlike
// warm Codex, it does not publish a nonce for a private rollout directory.
// Keep even this fallback in its own run-scoped, initially empty workspace.
export async function oneShotWorkspace(profile: CliWorkerProfile, input: ResumeCheckpointEnvironmentFactoryInput): Promise<Environment> {
  const nonce = createHash("sha256").update("cold-").update(input.binding.bindingId).digest("hex").slice(0, 32);
  const { workspaceNonce, ...environment } = await emptyWorkspace(profile, input.binding.bindingId, nonce, input.recovery);
  void workspaceNonce;
  let closed = false;
  return { ...environment, close: async () => {
    if (closed) return;
    closed = true;
    await removeEmptyWorkspace(environment);
  } };
}

async function dispose(profile: CliWorkerProfile, worker: Worker | undefined) {
  if (!worker) return;
  try { await profile.transport.release(worker.environment); }
  catch { return; }
  await removeEmptyWorkspace(worker.environment);
}

/** One host-wide standby. A worker is checked out synchronously, before
 * awaiting startup, so simultaneous runs never write to the same stdin. */
export class WarmCliPool {
  #selection: Selection | undefined;
  #slot: Slot | undefined;
  readonly #leased = new Set<Environment>();
  readonly #starting = new Map<Environment, Transport>();
  #closed = false;

  async shutdown() {
    this.#closed = true;
    const parked = this.select();
    const active = Array.from(this.#leased, env => env.close?.());
    // A speculative initialization may still be waiting on a vendor handshake.
    // Interrupt it first so closing the app never waits for a model timeout.
    const starting = Array.from(this.#starting, ([env, transport]) => transport.release(env));
    await Promise.all([parked, ...active, ...starting]);
  }

  async #start({ profile, model }: Selection): Slot {
    let worker: Worker | undefined;
    try {
      const epoch = await credentialEpoch(profile);
      worker = { epoch, environment: await emptyWorkspace(profile, "standby") };
      if (!this.#closed) {
        this.#starting.set(worker.environment, profile.transport);
        await profile.transport.warm(worker.environment, model);
        if (!this.#closed && profile.transport.isWarm(worker.environment)) return worker;
      }
    } catch { /* Only speculation failed. No prompt has been sent. */ }
    finally { if (worker) this.#starting.delete(worker.environment); }
    await dispose(profile, worker);
    return undefined;
  }

  async select(profile?: CliWorkerProfile, model?: string): Promise<boolean> {
    if (this.#closed && profile) return false;
    if (profile && model && this.#selection?.profile === profile && this.#selection.model === model) {
      const existing = this.#slot;
      if (!existing) return true; // checked out
      const ready = await existing;
      if (this.#slot !== existing || (ready && profile.transport.isWarm(ready.environment))) return true;
    }
    const previous = this.#selection;
    const previousSlot = this.#slot;
    const selection = profile && model ? { profile, model } : undefined;
    this.#selection = selection;
    this.#slot = undefined;
    const released = previous && previousSlot
      ? previousSlot.then(worker => dispose(previous.profile, worker)) : Promise.resolve();
    if (!selection) {
      await released;
      return true;
    }
    const slot = released.then(() => this.#selection === selection ? this.#start(selection) : undefined);
    this.#slot = slot;
    return Boolean(await slot);
  }

  async acquire(profile: CliWorkerProfile, input: ResumeCheckpointEnvironmentFactoryInput): Promise<Environment | undefined> {
    if (this.#closed) throw new Error("The desktop CLI host is shutting down.");
    const { binding, recovery, workspaceNonce, signal } = input;
    if (recovery) {
      if (!workspaceNonce) return;
      // The confirmed CLI session is resumed by id in its original, empty cwd.
      // A pre-initialized worker for another session is never used for recovery.
      const env = await emptyWorkspace(profile, binding.bindingId, workspaceNonce, true);
      let closed = false;
      return { ...env, close: async () => {
        if (closed) return;
        closed = true;
        await removeEmptyWorkspace(env);
      } };
    }
    const selected = this.#selection;
    if (!selected || selected.profile !== profile || selected.model !== binding.modelId) return;
    const slot = this.#slot;
    this.#slot = undefined;
    const pending = slot ?? this.#start(selected);
    // Do not queue a foreground edit behind a hung, speculative handshake.
    // The standby has received no user data and can still serve a later run.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 650); });
    const worker = await Promise.race([pending, timeout]);
    clearTimeout(timer);
    if (this.#closed) {
      void pending.then(ready => dispose(profile, ready));
      throw new Error("The desktop CLI host is shutting down.");
    }
    if (worker === null) {
      if (this.#selection === selected && !this.#slot) this.#slot = pending;
      else void pending.then(ready => dispose(profile, ready));
      signal.throwIfAborted();
      return;
    }
    if (!worker) return;
    const env = worker.environment;
    const { transport } = profile;
    const epoch = await credentialEpoch(profile);
    if (this.#closed || signal.aborted || !transport.isWarm(env) || worker.epoch !== epoch
      || !isDeepStrictEqual(env.credentialEnvironment, profile.credentials())) {
      await dispose(profile, worker);
      this.#refill(selected);
      if (this.#closed) throw new Error("The desktop CLI host is shutting down.");
      signal.throwIfAborted();
      return;
    }
    env.environmentId = identity(profile.slug, binding.bindingId, env.workspaceNonce!);
    let closed = false;
    this.#leased.add(env);
    env.close = async () => {
      if (closed) return;
      closed = true;
      this.#leased.delete(env);
      if (transport.reset && this.#selection === selected && !this.#slot) {
        const clean = await transport.reset(env).catch(() => false);
        if (clean && this.#selection === selected && !this.#slot && transport.isWarm(env)) {
          this.#slot = Promise.resolve(worker);
          return;
        }
      }
      await dispose(profile, worker);
      this.#refill(selected);
    };
    // Claude's stream owns a single conversation. Overlap the next blank
    // process with the current inference, never feed it previous messages.
    if (!transport.reset) this.#refill(selected);
    return env;
  }

  #refill(selection: Selection) {
    if (this.#selection === selection && !this.#slot) this.#slot = this.#start(selection);
  }
}

/** A reviewer gets an empty, single-use workspace. No executor thread,
 * approval rights, ambient project directory or previous transcript. */
export function isolatedCliReview(profile: CliWorkerProfile, model: string) {
  const credentials = profile.credentials();
  const epoch = credentialEpoch(profile);
  return async (prompt: string, name: string, signal: AbortSignal) => {
    const { transport } = profile;
    if (!transport.executeSegment || await epoch !== await credentialEpoch(profile)
      || !isDeepStrictEqual(credentials, profile.credentials())) throw new Error("Review connection changed");
    signal.throwIfAborted();
    const environment = await emptyWorkspace(profile, "review");
    try {
      const result = await transport.executeSegment({ mode: "open", environment, model, prompt, signal, disableNativeWebSearch: true, isolatedReview: true }, [name]);
      signal.throwIfAborted();
      if (result.nativeWebSearch || await epoch !== await credentialEpoch(profile)
        || !isDeepStrictEqual(credentials, profile.credentials())) throw new Error("Review identity changed");
      const { action } = result.turn;
      if (action.type !== "action_batch" || action.batch.calls.length !== 1
        || action.batch.calls[0]?.toolName !== name) throw new Error("Invalid review result");
      return action.batch.calls[0].args;
    } catch (error) {
      const cause = error as NodeJS.ErrnoException | undefined;
      if (profile.slug === "codex" && cause?.syscall === "symlink"
        && (cause.code === "EPERM" || cause.code === "EACCES" || cause.code === "ENOTSUP")) {
        throw new ReviewLinkUnavailable();
      }
      throw error;
    } finally {
      await dispose(profile, { environment, epoch: await epoch });
    }
  };
}
