import { describe, expect, it, vi } from "vitest";
import { windowsCodexCandidates } from "./windows-executable";

describe("native Codex launchers on Windows", () => {
  it.each([".", "tools", "C:tools", "\\\\server\\bin", "C:\\bin;C:\\user", "C:\\bin:ads"])("skips non-local or ambiguous directories %s", async directory => {
    const file = vi.fn(async () => true);
    expect(await windowsCodexCandidates(directory, "x64", file)).toEqual([]);
    expect(file).not.toHaveBeenCalled();
  });

  it("requires the npm launcher and package entry before checking nested payloads", async () => {
    const candidates = await windowsCodexCandidates("C:\\Tools", "x64", async candidate => candidate.endsWith(".cmd"));
    expect(candidates).toEqual(["C:\\Tools\\codex.exe"]);
  });

  it("selects only native binaries under fixed official Windows npm locations", async () => {
    const candidates = await windowsCodexCandidates("C:\\Program Files\\npm", "x64", async () => true);
    expect(candidates[0]).toBe("C:\\Program Files\\npm\\codex.exe");
    expect(candidates).toContain("C:\\Program Files\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe");
    expect(candidates).toContain("C:\\Program Files\\npm\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex\\codex.exe");
    expect(candidates.every(file => file.endsWith("\\codex.exe"))).toBe(true);
    expect(candidates.some(file => file.includes("arm64"))).toBe(false);
  });
});
