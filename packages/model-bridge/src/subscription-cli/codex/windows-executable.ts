import { lstat } from "node:fs/promises";
import { win32 } from "node:path";

export function localWindowsPath(value: string) {
  return /^[a-z]:[\\/]/i.test(value) && !/[\0";]/.test(value) && !value.slice(2).includes(":");
}

/** Use the known platform payload beside an npm installation. Never execute,
 * parse for commands or source the .cmd, PowerShell or POSIX shell shim. */
export async function windowsCodexCandidates(
  directory: string,
  arch: NodeJS.Architecture = process.arch,
  regularFile: (candidate: string) => Promise<boolean> = async candidate => (await lstat(candidate).catch(() => undefined))?.isFile() === true
): Promise<readonly string[]> {
  if (!localWindowsPath(directory)) return [];
  const candidates = [win32.join(directory, "codex.exe")];
  if (arch !== "x64" && arch !== "arm64") return candidates;
  const packageRoot = win32.join(directory, "node_modules", "@openai", "codex");
  if (!await regularFile(win32.join(directory, "codex.cmd")) || !await regularFile(win32.join(packageRoot, "bin", "codex.js"))) return candidates;
  const platformPackage = "codex-win32-" + arch;
  const triple = (arch === "x64" ? "x86_64" : "aarch64") + "-pc-windows-msvc";
  const roots = [
    win32.join(packageRoot, "node_modules", "@openai", platformPackage),
    win32.join(directory, "node_modules", "@openai", platformPackage),
    packageRoot
  ];
  for (const root of roots) {
    // Current packages use bin. Earlier payloads used codex.
    for (const bin of ["bin", "codex"]) candidates.push(win32.join(root, "vendor", triple, bin, "codex.exe"));
  }
  return candidates;
}
