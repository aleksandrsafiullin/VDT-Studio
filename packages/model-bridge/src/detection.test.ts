import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { detectSubscriptionCli, findExecutableOnPath, parseCursorModelList, SUBSCRIPTION_CLI_IDS } from "./detection";

describe("subscription CLI detection", () => {
  it("uses the native Windows Claude installer location only after checking local PATH", async () => {
    vi.stubEnv("USERPROFILE", "C:\\Users\\Test User");
    vi.stubEnv("PATH", "relative;C:drive;\\root-relative;\\\\remote\\share;C:\\Tools");
    try {
      const native = "C:\\Users\\Test User\\.local\\bin\\claude.exe";
      const check = vi.fn(async (candidate: string) => candidate === native);
      const probe = vi.fn(async () => ({ stdout: "2.1.323 (Claude Code)", stderr: "" }));
      const result = await detectSubscriptionCli("claude", {
        platform: "win32", pathExt: ".cmd;.bat;\\other.exe", executableCheck: check, versionProbe: probe
      });
      expect(check.mock.calls).toEqual([["C:\\Tools\\claude.exe"], [native]]);
      expect(probe).toHaveBeenCalledWith(native, ["--version"]);
      expect(result).toMatchObject({ installed: true, executable: native, alias: "claude", version: "2.1.323 (Claude Code)" });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("respects explicit Windows Claude search and a rejected candidate even with a per-user installation", async () => {
    vi.stubEnv("USERPROFILE", "C:\\Users\\Test");
    try {
      const check = vi.fn(async () => false);
      const probe = vi.fn();
      for (const path of ["", "C:\\Restricted"]) {
        const result = await detectSubscriptionCli("claude", {
          platform: "win32", path, executableCheck: check, versionProbe: probe
        });
        expect(result.installed).toBe(false);
      }
      expect(check.mock.calls).toEqual([["C:\\Restricted\\claude.exe"]]);
      expect(probe).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps Claude version probe diagnostics out of the public failure", async () => {
    const result = await detectSubscriptionCli("claude", {
      platform: "win32", path: "C:\\First;C:\\Second", executableCheck: async () => true,
      versionProbe: async () => { throw new Error("private probe details"); }
    });
    expect(result).toMatchObject({
      installed: true, executable: "C:\\First\\claude.exe", version: null, error: "Claude Code version probe failed."
    });
  });

  it("ignores drive-relative and cwd-relative Windows Cursor PATH entries", async () => {
    const seen: string[] = [];
    const result = await detectSubscriptionCli("cursor-agent", {
      platform: "win32",
      path: "relative;C:relative;\\root-relative;C:\\official",
      pathExt: "\\..\\unrelated.exe",
      executableCheck: async candidate => { seen.push(candidate); return false; }
    });
    expect(result.installed).toBe(false);
    expect(seen).toContain("C:\\official\\agent.exe");
    expect(seen.some(candidate => candidate.endsWith("unrelated.exe"))).toBe(false);
    expect(seen.every(candidate => candidate.startsWith("C:\\official\\"))).toBe(true);
  });

  it("prefers the official Cursor shim over a foreign agent.cmd without running either shim", async () => {
    vi.stubEnv("LOCALAPPDATA", "C:\\Profile Data");
    try {
      const foreign = "C:\\Tools\\agent.cmd";
      const official = "C:\\Profile Data\\cursor-agent\\cursor-agent.cmd";
      const versionProbe = vi.fn();
      const result = await detectSubscriptionCli("cursor-agent", {
        platform: "win32",
        path: "C:\\Tools;C:\\Profile Data\\cursor-agent",
        executableCheck: async candidate => candidate === foreign || candidate === official,
        versionProbe
      });
      expect(result.alias).toBe("cursor-agent");
      expect(versionProbe).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("includes exactly the thirteen current harnesses", () => {
    expect(SUBSCRIPTION_CLI_IDS).toEqual(["cursor-agent", "codex", "claude", "copilot", "opencode", "hermes", "kiro", "kimi", "vibe", "kilo", "qwen", "grok-build", "pi"]);
  });

  it("rejects path-like aliases", async () => {
    const checked: string[] = [];
    const result = await findExecutableOnPath(["../codex", "codex"], {
      path: "/tools",
      platform: "linux",
      executableCheck: async (candidate) => {
        checked.push(candidate);
        return candidate === "/tools/codex";
      }
    });
    expect(result).toEqual({ executable: "/tools/codex", alias: "codex" });
    expect(checked).toEqual(["/tools/codex"]);
  });

  it("reports installed binaries even when version probing fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "vdt-detect-codex-failed-"));
    try {
      await writeFile(path.join(directory, process.platform === "win32" ? "codex.exe" : "codex"), "unused", { mode: 0o700 });
      const result = await detectSubscriptionCli("codex", {
        path: directory,
        executableCheck: async () => true,
        versionProbe: async () => { throw new Error("probe failed"); }
      });
      expect(result.installed).toBe(true);
      expect(result.version).toBeNull();
      expect(result.error).toBe("Codex CLI version probe failed.");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("parses the Cursor model listing deterministically", () => {
    expect(parseCursorModelList("auto - Auto\ngpt-5 - GPT 5\nauto - Duplicate\nnoise"))
      .toEqual(["auto", "gpt-5"]);
  });
});
