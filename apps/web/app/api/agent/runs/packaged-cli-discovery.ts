import { constants } from "node:fs";
import { access, lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  claudeSubscriptionCliAdapter, evaluateClaudeVersion, parseCodexModelOptions, parseCodexVersionOutput,
  type SubscriptionCliModelOption
} from "@vdt-studio/model-bridge";
import {
  currentWorkspaceRoot, findExecutableOnPath, insideExecutableScope, probeOwnedCliOutput, selectCodexExecutable, selectWindowsClaudeExecutable
} from "@vdt-studio/model-bridge/node";

type Slug = "codex" | "claude";
interface PackagedCli {
  executable: string;
  version: string;
  models: readonly SubscriptionCliModelOption[];
}

function hostDirectory(directory: string) {
  return !directory.includes("\0") && (process.platform === "win32" ? /^[a-z]:[\\/]/i.test(directory) : path.isAbsolute(directory));
}

function metadataEnvironment(): NodeJS.ProcessEnv {
  // Use the same OS login home as the packaged worker. Never forward API keys,
  // provider overrides, NODE_OPTIONS, loader settings or secondary login homes.
  const home = homedir();
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production", HOME: home, NO_COLOR: "1",
    PATH: (process.env.PATH ?? "").split(path.delimiter).filter(hostDirectory).slice(0, 128).join(path.delimiter)
  };
  for (const key of ["LANG", "LC_ALL", "LC_CTYPE", "USER", "LOGNAME", "TMPDIR", "TEMP", "TMP",
    "SystemRoot", "WINDIR", "LOCALAPPDATA", "APPDATA"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (process.platform === "win32") env.USERPROFILE = home;
  return env;
}

async function safeFile(candidate: string, workspace: string): Promise<string | undefined> {
  try {
    if (!hostDirectory(candidate) || insideExecutableScope(workspace, candidate)) return;
    const resolved = await realpath(candidate);
    if (!hostDirectory(resolved) || insideExecutableScope(workspace, resolved)
      || (process.platform === "win32" && !/\.exe$/i.test(resolved))
      || !(await lstat(resolved)).isFile()) return;
    await access(resolved, constants.X_OK);
    return resolved;
  } catch { return; }
}

// All probes use owned subprocesses in a fresh cwd. Never return raw CLI
// status, warnings, command lines or account details to the renderer.
async function withProbeDirectory<T>(probe: (cwd: string) => Promise<T>): Promise<T | undefined> {
  const cwd = await mkdtemp(path.join(tmpdir(), "vdt-packaged-probe-"));
  let clean = true;
  try {
    return await probe(cwd);
  } catch (error) {
    if ((error as { retainedDirectory?: string })?.retainedDirectory === cwd) clean = false;
    return;
  } finally {
    if (clean) await rm(cwd, { recursive: true, force: true });
  }
}

const owned = { requireConfirmedCleanup: true };

async function loginStatus(slug: Slug, executable: string, cwd: string, env: NodeJS.ProcessEnv) {
  // Unlike the general-purpose adapter, never fall back to a completion.
  if (slug === "codex") {
    const { stdout, stderr } = await probeOwnedCliOutput(executable, cwd, env, owned, ["login", "status"], 5_000);
    const lines = [stdout, stderr].flatMap(output => output.trim().split(/\r?\n/))
      .filter(line => line && !/^warning:/i.test(line));
    return lines.length === 1 && /^logged in (?:using|with) chatgpt$/i.test(lines[0]!);
  }
  const { stdout } = await probeOwnedCliOutput(executable, cwd, env, owned, ["auth", "status", "--json"], 5_000);
  const status = JSON.parse(stdout);
  return status?.loggedIn === true && status.authMethod === "claude.ai"
    && (status.apiProvider === undefined || status.apiProvider === "firstParty");
}

/** The caller supplies only the canonical, pinned executable of an admitted binding. */
export async function confirmPackagedLogin(slug: Slug, executable: string): Promise<boolean> {
  try {
    if (await safeFile(executable, await currentWorkspaceRoot()) !== executable) return false;
    return await withProbeDirectory(cwd => loginStatus(slug, executable, cwd, metadataEnvironment())) === true;
  } catch { return false; }
}

async function selectLauncher(slug: Slug, cwd: string, env: NodeJS.ProcessEnv, workspace: string) {
  const executableCheck = async (candidate: string) => Boolean(await safeFile(candidate, workspace));
  if (slug === "codex") {
    const selection = await selectCodexExecutable({ env, executableCheck, ...owned });
    const version = selection?.version;
    if (!selection || !version || version.length > 120) return;
    const parsed = parseCodexVersionOutput(version);
    // Match the app-server checkpoint transport minimum, not the lower
    // version supported by one-shot CLI completion.
    if (!parsed?.semver || (parsed.major === 0 && (parsed.minor ?? 0) < 177)) return;
    return { executable: selection.executable, version };
  }
  const selection = process.platform === "win32"
    ? await selectWindowsClaudeExecutable({ executableCheck })
    : await findExecutableOnPath(["claude"], { path: env.PATH ?? "", executableCheck });
  if (!selection) return;
  const executable = await safeFile(selection.executable, workspace);
  if (!executable) return;
  // Keep the same canonical launcher through authentication and preserve
  // unconfirmed-cleanup errors so the owned cwd is retained on timeout.
  const { stdout, stderr } = await probeOwnedCliOutput(executable, cwd, env, owned, ["--version"], 5_000);
  const version = (stdout.trim() || stderr.trim()).split(/\r?\n/, 1)[0];
  if (!version || version.length > 120
    || !/^\d+\.\d+\.\d+(?: \(Claude Code\))?$/.test(version) || !evaluateClaudeVersion(version).supported) return;
  return { executable, version };
}

/** Called only after the server has verified the native packaged desktop host. */
export async function discoverPackagedCli(slug: Slug): Promise<PackagedCli | undefined> {
  try {
    return await withProbeDirectory(async cwd => {
      const env = metadataEnvironment();
      const selection = await selectLauncher(slug, cwd, env, await currentWorkspaceRoot());
      if (!selection || !await loginStatus(slug, selection.executable, cwd, env)) return;
      let models: readonly SubscriptionCliModelOption[];
      if (slug === "codex") {
        const { stdout } = await probeOwnedCliOutput(selection.executable, cwd, env, owned, ["debug", "models"], 10_000);
        // Ignore stderr. Only a structured model catalog can authorize IDs.
        const catalog = JSON.parse(stdout);
        if (!Array.isArray(catalog?.models ?? catalog?.data ?? catalog)) return;
        models = parseCodexModelOptions(stdout);
      } else {
        models = await claudeSubscriptionCliAdapter.listModelOptions?.(selection.executable, { claudeProbeEnvironment: env }) ?? [];
      }
      const validated = models.filter(({ id }) => /^[a-z0-9][a-z0-9._:/\[\]+-]{0,159}$/i.test(id) && id !== "default" && id !== "auto").slice(0, 100);
      return { ...selection, models: validated };
    });
  } catch { return; }
}
