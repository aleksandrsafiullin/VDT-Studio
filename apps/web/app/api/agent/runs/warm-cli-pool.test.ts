import { stat } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { ResumeCheckpointEnvironment, ResumeCheckpointEnvironmentFactoryInput } from "@vdt-studio/model-bridge/node";
import { isolatedCliReview, WarmCliPool, type CliWorkerProfile } from "./warm-cli-pool";
import { ReviewLinkUnavailable } from "./semantic-review";

function fake(slug: CliWorkerProfile["slug"] = "claude") {
  const live = new Set<ResumeCheckpointEnvironment>();
  const warm = vi.fn(async (env: ResumeCheckpointEnvironment) => { live.add(env); });
  const release = vi.fn(async (env: ResumeCheckpointEnvironment) => { live.delete(env); });
  const reset = vi.fn(async () => true);
  const credentials = vi.fn(() => [{ name: "LANG", value: "en" }]);
  const profile = {
    slug, credentials, forbiddenRoots: () => [process.cwd()],
    transport: { warm, release, isWarm: (env: ResumeCheckpointEnvironment) => live.has(env), ...(slug === "codex" ? { reset } : {}) }
  };
  return { profile, live, warm, release, reset, credentials };
}

function run(bindingId: string, modelId = "auto"): ResumeCheckpointEnvironmentFactoryInput {
  return { binding: { bindingId, modelId } as ResumeCheckpointEnvironmentFactoryInput["binding"],
    signal: new AbortController().signal, recovery: false };
}

describe("selected CLI worker", () => {
  it("discards the review workspace and reports a denied Codex link without a retry", async () => {
    const { profile, release } = fake("codex");
    const executeSegment = vi.fn(async () => {
      throw Object.assign(new Error("private-path"), { code: "EPERM", syscall: "symlink" });
    });
    const review = isolatedCliReview({ ...profile, transport: { ...profile.transport, executeSegment } }, "auto");
    await expect(review("{}", "vdt.review_result", new AbortController().signal)).rejects.toBeInstanceOf(ReviewLinkUnavailable);
    expect(executeSegment).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    await expect(stat(release.mock.calls[0]![0].privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("coalesces picks, checks out a private Claude process and prepares a clean next run", async () => {
    const pool = new WarmCliPool();
    const { profile, warm, live } = fake();
    expect(await Promise.all([pool.select(profile, "auto"), pool.select(profile, "auto")])).toEqual([true, true]);
    expect(warm).toHaveBeenCalledTimes(1);
    const first = (await pool.acquire(profile, run("first")))!;
    const second = (await pool.acquire(profile, run("second")))!;
    expect(first).toBe(warm.mock.calls[0]?.[0]);
    expect(first.privateWorkspacePath).not.toBe(second.privateWorkspacePath);
    await pool.select();
    expect(live.size).toBe(2);
    await Promise.all([first.close!(), second.close!()]);
    expect(live.size).toBe(0);
    await expect(stat(first.privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("only returns a detached Codex worker to the same selection and rebinds its recovery identity", async () => {
    const pool = new WarmCliPool();
    const { profile, warm, reset, live } = fake("codex");
    await pool.select(profile, "auto");
    const a = (await pool.acquire(profile, run("a")))!;
    const id = a.environmentId;
    await a.close!();
    const b = (await pool.acquire(profile, run("b")))!;
    expect(b.environmentId).not.toBe(id);
    expect(warm).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    await pool.select(profile, "other");
    expect(live.has(b)).toBe(true);
    await b.close!();
    expect(live.has(b)).toBe(false);
    const recovery = (await pool.acquire(profile, { ...run("a"), workspaceNonce: a.workspaceNonce!, recovery: true }))!;
    expect(recovery.environmentId).toBe(id);
    expect(recovery.privateWorkspacePath).toBe(a.privateWorkspacePath);
    expect(live.has(recovery)).toBe(false);
    await recovery.close!();
    await pool.select();
    expect(live.size).toBe(0);
  });

  it("keeps the app-server cwd intact when an earlier thread recovers separately", async () => {
    const { profile } = fake("codex");
    const pool = new WarmCliPool();
    await pool.select(profile, "auto");
    const a = (await pool.acquire(profile, run("a")))!;
    await a.close!();
    const b = (await pool.acquire(profile, run("b")))!;
    const restored = (await pool.acquire(profile, { ...run("a"), workspaceNonce: a.workspaceNonce!, recovery: true }))!;
    await restored.close!();
    await restored.close!();
    expect((await stat(b.privateWorkspacePath)).isDirectory()).toBe(true);
    await pool.select();
    await b.close!();
    await expect(stat(b.privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("separates overlapping runs and never shares a binding between efforts or models", async () => {
    const pool = new WarmCliPool();
    const { profile, live, warm } = fake("codex");
    await pool.select(profile, "gpt");
    expect(await pool.acquire(fake("codex").profile, run("other-effort", "gpt"))).toBeUndefined();
    expect(await pool.acquire(profile, run("other-model"))).toBeUndefined();
    const [a, b] = await Promise.all(["first", "second"].map(id => pool.acquire(profile, run(id, "gpt"))));
    expect(a).not.toBe(b);
    expect(warm).toHaveBeenCalledTimes(2);
    await Promise.all([a!.close!(), b!.close!()]);
    expect(live.size).toBe(1);
    await pool.select();
    expect(live.size).toBe(0);
  });

  it("keeps a slow handshake off the foreground path and saves the ready worker for the next edit", async () => {
    const { profile, warm, live } = fake("codex");
    const pool = new WarmCliPool();
    let resolve!: () => void;
    const block = new Promise<void>(done => { resolve = done; });
    warm.mockImplementationOnce(async env => { live.add(env); await block; });
    const startup = pool.select(profile, "auto");
    try {
      await vi.waitFor(() => expect(live.size).toBe(1));
      const cold = await pool.acquire(profile, run("first"));
      expect(cold).toBeUndefined();
      resolve();
      await startup;
      const next = await pool.acquire(profile, run("second"));
      expect(next).toBe(warm.mock.calls[0]?.[0]);
      await next?.close?.();
    } finally {
      resolve();
      await pool.select();
    }
    expect(live.size).toBe(0);
  });

  it("disposes stale startup and does not repopulate a released selection", async () => {
    const { profile, live, release, warm } = fake();
    const pool = new WarmCliPool();
    let resolve!: () => void;
    const block = new Promise<void>(done => { resolve = done; });
    warm.mockImplementationOnce(async env => { live.add(env); await block; });
    const startup = pool.select(profile, "auto");
    await vi.waitFor(() => expect(live.size).toBe(1));
    const clear = pool.select();
    resolve();
    await Promise.all([startup, clear]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(live.size).toBe(0);
    expect(await pool.acquire(profile, run("late"))).toBeUndefined();
  });

  it("never dispatches a prompt on auth drift, death or failed warmup", async () => {
    const { profile, warm, live, credentials } = fake();
    const pool = new WarmCliPool();
    warm.mockRejectedValueOnce(new Error("unsupported protocol"));
    expect(await pool.select(profile, "auto")).toBe(false);
    expect(await pool.acquire(profile, run("cold"))).toBeUndefined();
    await pool.select(profile, "other");
    credentials.mockReturnValue([{ name: "LANG", value: "ru" }]);
    expect(await pool.acquire(profile, run("a", "other"))).toBeUndefined();
    await pool.select(profile, "other");
    live.clear();
    expect(await pool.acquire(profile, run("b", "other"))).toBeUndefined();
    await pool.select();
    expect(live.size).toBe(0);
  });

  it("does not execute a recovered or aborted run on the standby", async () => {
    const pool = new WarmCliPool();
    const { profile, live } = fake("codex");
    await pool.select(profile, "auto");
    expect(await pool.acquire(profile, { ...run("a"), recovery: true })).toBeUndefined();
    await expect(pool.acquire(profile, { ...run("a"), workspaceNonce: "../path", recovery: true })).rejects.toThrow("token");
    await expect(pool.acquire(profile, { ...run("a"), signal: AbortSignal.abort() })).rejects.toMatchObject({ name: "AbortError" });
    await pool.select();
    expect(live.size).toBe(0);
  });
});

describe("packaged CLI shutdown", () => {
  it("closes both an in-flight stream and the prestarted next worker and rejects a later checkout", async () => {
    const pool = new WarmCliPool();
    const { profile, live } = fake("claude");
    await pool.select(profile, "auto");
    const active = (await pool.acquire(profile, run("first")))!;
    await vi.waitFor(() => expect(live.size).toBe(2));
    await pool.shutdown();
    expect(live.size).toBe(0);
    await active.close?.();
    expect(await pool.select(profile, "auto")).toBe(false);
    await expect(pool.acquire(profile, run("second"))).rejects.toThrow("shutting down");
    await expect(stat(active.privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("interrupts a pending speculative initialization before exiting", async () => {
    const pool = new WarmCliPool();
    const { profile, warm, release } = fake();
    let unblock!: () => void;
    warm.mockImplementationOnce(() => new Promise<void>(resolve => { unblock = resolve; }));
    release.mockImplementationOnce(async () => { unblock(); });
    const startup = pool.select(profile, "auto");
    await vi.waitFor(() => expect(warm).toHaveBeenCalledOnce());
    await pool.shutdown();
    expect(await startup).toBe(false);
    await expect(stat(warm.mock.calls[0]![0].privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("gives a cold run a private, recoverable directory and never replaces another existing directory", async () => {
    const { oneShotWorkspace } = await import("./warm-cli-pool");
    const { profile } = fake("codex");
    const input = run(crypto.randomUUID());
    const first = await oneShotWorkspace(profile, input);
    try {
      expect(first.workspaceNonce).toBeUndefined();
      await expect(oneShotWorkspace(profile, input)).rejects.toMatchObject({ code: "EEXIST" });
      const recovery = await oneShotWorkspace(profile, { ...input, recovery: true });
      expect(recovery.privateWorkspacePath).toBe(first.privateWorkspacePath);
      await recovery.close?.();
      expect((await stat(first.privateWorkspacePath)).isDirectory()).toBe(true);
    } finally { await first.close?.(); }
    await expect(stat(first.privateWorkspacePath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
