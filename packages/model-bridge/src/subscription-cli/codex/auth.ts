import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { promisify } from "node:util";
import type { ModelBackendDetectionResult, ModelBackendStatus } from "../../contract";
import { validateRegisteredSchema } from "../../schema-registry";
import type { ExecFileProbe } from "../types";
import { CODEX_BACKEND_ID, CODEX_FAST_SERVICE_TIER_ARGS } from "./constants";
import { parseCodexExecJson } from "./parser";
import type { CodexVersionEvaluation } from "./version";

const execFileAsync = promisify(execFile);

export const CODEX_CONNECTION_TEST_PROMPT =
  'Respond with only valid JSON matching {"ok":true}. No markdown, commentary, or extra keys.';

export interface ProbeCodexAuthOptions {
  signal?: AbortSignal | undefined;
  versionStatus?: CodexVersionEvaluation;
  execFileImpl?: ExecFileProbe;
  timeoutMs?: number;
}

type ExecResult = { stdout: string; stderr: string };
type AuthMethod = "ChatGPT" | "API key";

function classifyAuthFailure(stderr: string, stdout: string, exitCode?: number): ModelBackendStatus {
  const haystack = `${stderr}\n${stdout}`.toLowerCase();
  if (/rate.?limit|quota|too many requests|429|usage limit/.test(haystack)) return "rate_limited";
  if (/login|sign.?in|authenticate|authentication|not logged|chatgpt/.test(haystack)) return "authentication_required";
  if (exitCode === 0) return "error";
  return "error";
}

function authSummaryForStatus(status: ModelBackendStatus, method?: AuthMethod): string {
  switch (status) {
    case "ready":
      if (method === "API key") return "Codex CLI is authenticated with an API key. API charges may apply.";
      if (method === "ChatGPT") return "Codex CLI is authenticated with ChatGPT. Plan and usage limits are unverified.";
      return "Codex CLI is authenticated. Sign-in method and billing are unknown.";
    case "authentication_required":
      return "Codex sign-in required. Run `codex login` in a terminal.";
    case "rate_limited":
      return "Codex usage limit reached. Try again later.";
    case "unsupported_version":
      return "Codex CLI version is not supported.";
    case "installed":
      return "Codex CLI is installed; authentication was not verified.";
    case "error":
      return "Codex connection probe failed.";
    default:
      return "Codex CLI status is unknown.";
  }
}

// Status output can contain account details and partial key values. Only report
// fixed strings and never infer a subscription from a successful probe.
function statusResult(status: ModelBackendStatus, method?: AuthMethod): ModelBackendDetectionResult {
  const authSummary = authSummaryForStatus(status, method);
  return { backendId: CODEX_BACKEND_ID, status, authSummary, diagnostics: status === "ready" ? [] : [authSummary] };
}

function reportedMethod(value: unknown): AuthMethod | undefined {
  if (typeof value !== "string") return undefined;
  if (/^chatgpt$/i.test(value.trim())) return "ChatGPT";
  if (/^api[_ -]?key$/i.test(value.trim())) return "API key";
  return undefined;
}

function parseStatusJson(stdout: string): ModelBackendDetectionResult | undefined {
  try {
    const payload = JSON.parse(stdout.trim()) as unknown;
    if (typeof payload !== "object" || payload === null) return undefined;
    const record = payload as Record<string, unknown>;
    const status = typeof record.status === "string" ? record.status.trim().toLowerCase() : "";
    if (/^(?:unauthenticated|not[_ -](?:authenticated|logged[_ -]in)|authentication[_ -]required|login[_ -]required)$/.test(status)) {
      return statusResult("authentication_required");
    }
    if (/^rate[_ -]limited$/.test(status)) return statusResult("rate_limited");
    const loggedIn = record.loggedIn ?? record.logged_in ?? record.authenticated ?? record.isAuthenticated;
    if (loggedIn === false) return statusResult("authentication_required");
    if (loggedIn === true || ["ready", "authenticated", "logged_in", "logged in"].includes(status)) {
      const methods = [record.authMode, record.auth_mode, record.authMethod, record.auth_method]
        .filter(value => value !== undefined).map(reportedMethod);
      return statusResult("ready", methods.every(value => value === methods[0]) ? methods[0] : undefined);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function parseStatusOutput({ stdout, stderr }: ExecResult): ModelBackendDetectionResult {
  const text = `${stdout}\n${stderr}`.trim().toLowerCase();
  if (text.startsWith("{") || text.startsWith("[")) {
    return parseStatusJson(stdout.trim() || stderr) ?? statusResult("installed");
  }
  if (/not logged|not authenticated|unauthenticated|log in|login required|sign.?in/.test(text)) return statusResult("authentication_required");
  if (/rate.?limit|quota|usage limit/.test(text)) return statusResult("rate_limited");
  if (/\blogged in\b|\bauthenticated\b|using chatgpt/.test(text)) {
    const method = text.match(/^(?:logged in|authenticated) (?:using|with) (?:an? )?(chatgpt|api key)\b/m)?.[1];
    return statusResult("ready", reportedMethod(method));
  }
  return statusResult(stderr ? classifyAuthFailure(stderr, stdout, 0) : "installed");
}

function isUnsupportedJsonFlag(error: NodeJS.ErrnoException & { stdout?: string; stderr?: string }): boolean {
  const text = `${error.stderr ?? ""}\n${error.stdout ?? ""}\n${error.message ?? ""}`;
  return /unexpected argument '--json'|unknown option.*--json|unrecognized.*--json/i.test(text);
}

function isLegacyServiceTierConfigError(error: NodeJS.ErrnoException & { stdout?: string; stderr?: string }): boolean {
  const text = `${error.stderr ?? ""}\n${error.stdout ?? ""}\n${error.message ?? ""}`;
  return /service_tier|unknown variant `default`|unknown variant "default"/i.test(text);
}

async function runExec(
  executable: string,
  args: readonly string[],
  options: ProbeCodexAuthOptions,
  input?: string
): Promise<ExecResult> {
  const execImpl = options.execFileImpl ?? execFileAsync;
  const execOptions: ExecFileOptionsWithStringEncoding = {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 15_000,
    maxBuffer: 512 * 1024,
    windowsHide: true,
    shell: false,
    signal: options.signal,
    ...(input === undefined ? {} : { input })
  };
  const result = await execImpl(executable, [...args], execOptions);
  return { stdout: result.stdout, stderr: result.stderr };
}

async function runExecWithConfigFallback(
  executable: string,
  args: readonly string[],
  options: ProbeCodexAuthOptions,
  input?: string
): Promise<ExecResult> {
  try {
    return await runExec(executable, args, options, input);
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (!isLegacyServiceTierConfigError(execError)) throw error;
    return runExec(executable, [...args, ...CODEX_FAST_SERVICE_TIER_ARGS], options, input);
  }
}

async function probeWithStatusCommand(
  executable: string,
  options: ProbeCodexAuthOptions
): Promise<ModelBackendDetectionResult | null> {
  try {
    const result = await runExecWithConfigFallback(executable, ["login", "status", "--json"], options);
    return parseStatusOutput(result);
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string };
    if (isUnsupportedJsonFlag(execError)) {
      try {
        const result = await runExecWithConfigFallback(executable, ["login", "status"], options);
        return parseStatusOutput(result);
      } catch (fallbackError) {
        const fallbackExecError = fallbackError as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string };
        const stderr = fallbackExecError.stderr ?? "";
        const stdout = fallbackExecError.stdout ?? "";
        const status = classifyAuthFailure(stderr, stdout, typeof fallbackExecError.code === "number" ? fallbackExecError.code : undefined);
        return statusResult(status);
      }
    }
    if (
      execError.code === "ENOENT" ||
      /unknown command|invalid command|unrecognized|not a codex command/i.test(String(execError.stderr ?? execError.message))
    ) {
      return null;
    }
    const stderr = execError.stderr ?? "";
    const stdout = execError.stdout ?? "";
    const status = classifyAuthFailure(stderr, stdout, typeof execError.code === "number" ? execError.code : undefined);
    return statusResult(status);
  }
}

async function probeWithConnectionTest(executable: string, options: ProbeCodexAuthOptions): Promise<ModelBackendDetectionResult> {
  try {
    const result = await runExecWithConfigFallback(
      executable,
      [
        "exec",
        "--ephemeral",
        "--json",
        "--color",
        "never",
        "--skip-git-repo-check",
        "--ignore-rules",
        "--sandbox",
        "workspace-write",
        "-c",
        "sandbox_workspace_write.network_access=true",
        ...CODEX_FAST_SERVICE_TIER_ARGS
      ],
      options,
      CODEX_CONNECTION_TEST_PROMPT
    );
    const parsed = parseCodexExecJson(result.stdout, result.stderr);
    if (parsed.error) {
      const status = classifyAuthFailure(result.stderr, `${result.stdout}\n${parsed.error}`);
      return statusResult(status);
    }
    if (validateRegisteredSchema("connection-test-v1", parsed.output)) {
      return statusResult("ready");
    }
    return {
      backendId: CODEX_BACKEND_ID,
      status: "error",
      authSummary: authSummaryForStatus("error"),
      diagnostics: ["Codex connection test did not return { ok: true } JSON."]
    };
  } catch (error) {
    const execError = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string };
    const stderr = execError.stderr ?? "";
    const stdout = execError.stdout ?? "";
    const status = classifyAuthFailure(stderr, stdout, typeof execError.code === "number" ? execError.code : undefined);
    return statusResult(status);
  }
}

/**
 * Classifies Codex readiness without reading credentials or token files.
 * Prefers `codex login status --json`; falls back to a minimal `exec` connection-test prompt.
 */
export async function probeCodexAuth(
  executable: string,
  options: ProbeCodexAuthOptions = {}
): Promise<ModelBackendDetectionResult> {
  if (options.versionStatus?.status === "unsupported_version") {
    return {
      backendId: CODEX_BACKEND_ID,
      status: "unsupported_version",
      authSummary: authSummaryForStatus("unsupported_version"),
      diagnostics: [...options.versionStatus.diagnostics]
    };
  }

  const statusProbe = await probeWithStatusCommand(executable, options);
  if (statusProbe) return statusProbe;

  return probeWithConnectionTest(executable, options);
}
