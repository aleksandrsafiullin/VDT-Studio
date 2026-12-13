import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

const { disposePackagedRuntimes } = createRequire(import.meta.url)("./packaged-web.cjs");
const shutdown = Symbol.for("vdt-studio.packaged-cli.shutdown.v1");
const cursor = Symbol.for("vdt-studio.packaged-cursor-isolation.activation.v1");

describe("packaged desktop teardown", () => {
  it("does not require an activated CLI or Cursor session", async () => {
    await expect(disposePackagedRuntimes({})).resolves.toBe(true);
  });

  it("starts both cleanups and waits for the slower one", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const close = vi.fn(() => pending);
    const dispose = vi.fn();
    let settled = false;
    const cleanup = disposePackagedRuntimes({ [shutdown]: close, [cursor]: { dispose } })
      .finally(() => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(close).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
    expect(settled).toBe(false);
    release();
    await expect(cleanup).resolves.toBe(true);
  });

  it("reports cleanup failure without skipping the other runtime or logging provider details", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const dispose = vi.fn(async () => { throw new Error("private cursor details"); });
      const close = vi.fn(() => { throw new Error("private cli details"); });
      await expect(disposePackagedRuntimes({ [shutdown]: close, [cursor]: { dispose } })).resolves.toBe(false);
      expect(dispose).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
      expect(error).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(error.mock.calls)).not.toContain("private");
    } finally {
      error.mockRestore();
    }
  });
});
