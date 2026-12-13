import { fork } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const helper = fileURLToPath(new URL("./agent-commit-restart-child.ts", import.meta.url));
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

interface Checkpoint {
  pid: number;
  phase: string;
  calls: number;
  initialId: string;
  runId: string;
  generation?: number;
  rootValue?: number;
  status?: string;
  reportedGeneration?: number;
}

// Wait for 'close' (including all child stdio), even on failure, before reopening
// the profile or releasing the temporary directory. Never signal a detached PID.
async function isolate(directory: string, phase: string, previous?: Checkpoint): Promise<Checkpoint> {
  const child = fork(helper, [phase, JSON.stringify(previous ?? null)], {
    cwd: root, silent: true, execArgv: ["--import", "tsx"],
    env: {
      PATH: process.env.PATH, HOME: directory, TMPDIR: directory, TMP: directory, TEMP: directory,
      TSX_TSCONFIG_PATH: join(root, "apps/web/tsconfig.json"), TSX_DISABLE_CACHE: "1",
      VDT_DATA_DIR: join(directory, "profile"), VDT_APP_MODE: "development_web",
      VDT_LOCAL_MODEL_AGENT_ENABLED: "false", VDT_CLI_SESSION_CANARY_ENABLED: "false",
      VDT_CURSOR_SESSION_CANARY_ENABLED: "false"
    }
  });
  return new Promise((resolveResult, reject) => {
    let message: Checkpoint | undefined;
    let diagnostic = "";
    const timeout = setTimeout(() => {
      diagnostic += "Timed out waiting for the isolated agent process.";
      child.kill("SIGKILL");
    }, 45_000);
    child.stdout?.resume();
    child.stderr?.on("data", data => { diagnostic += String(data).slice(0, 4000); });
    child.on("error", error => { diagnostic += error.message; });
    child.on("message", (checkpoint: Checkpoint) => {
      if (checkpoint.pid !== child.pid || checkpoint.phase !== phase || message) return;
      message = checkpoint;
      if (phase !== "read") child.kill("SIGKILL");
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeout);
      if (!message || (phase === "read" ? code !== 0 : signal !== "SIGKILL")) {
        reject(new Error(phase + " process failed (" + (signal ?? code) + "). " + diagnostic));
      } else resolveResult(message);
    });
  });
}

// Direct SQLite fixtures use the same supported platforms as storage's crash
// suite. Windows requires the separately admitted packaged native profile.
it.skipIf(process.platform === "win32").each(["before", "during", "after", "unbound"])(
  "checks the saved batch and its receipt in a fresh process after SIGKILL (%s)",
  async phase => {
    const directory = await mkdtemp(join(tmpdir(), "agent-commit-restart-"));
    try {
      const stopped = await isolate(directory, phase);
      expect(stopped.calls).toBe(1);
      const reopened = await isolate(directory, "read", stopped);
      console.info("Agent restart", { phase, initial: 1, modelCalls: [stopped.calls, reopened.calls],
        saved: reopened.generation, root: reopened.rootValue, status: reopened.status, reported: reopened.reportedGeneration });
      expect(reopened).toMatchObject({
        initialId: stopped.initialId, runId: stopped.runId, calls: 0,
        generation: phase === "before" ? 1 : 2, rootValue: phase === "before" ? 126_720 : 140_544
      });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }, 100_000
);
