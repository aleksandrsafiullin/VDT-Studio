import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeCheckpointProcessRunner } from "@vdt-studio/model-bridge/node";
import { expect, it, vi } from "vitest";
import { createAgentClient } from "@/lib/agent-client";

vi.mock("@vdt-studio/model-bridge/node", async importOriginal => ({
  ...await importOriginal<typeof import("@vdt-studio/model-bridge/node")>(),
  detectSubscriptionCli: async (id: string) => id === "claude"
    ? { id, installed: true, executable: "/fixture/claude", version: "2.1.323", alias: id, backendId: "claude_subscription" }
    : { id, installed: false, executable: null, version: null }
}));
vi.mock("@vdt-studio/model-bridge", async importOriginal => ({
  ...await importOriginal<typeof import("@vdt-studio/model-bridge")>(),
  getSubscriptionCliAdapter: () => ({ probeAuth: async () => ({ status: "ready" }), listModels: async () => [] })
}));

it("reports an expired Claude login after a ready probe through the public route and chat client", async () => {
  const root = mkdtempSync(join(tmpdir(), "vdt-expired-claude-"));
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "true");
  vi.stubEnv("VDT_DATA_DIR", join(root, "storage"));
  vi.stubEnv("TMPDIR", root);
  const processRun = vi.spyOn(NodeCheckpointProcessRunner.prototype, "run").mockResolvedValue({
    exitCode: 1, signal: null, stderr: "private-stderr@example.invalid",
    stdout: JSON.stringify({ type: "result", is_error: true, result: "OAuth token expired. private-stdout@example.invalid" })
  });
  try {
    const { POST } = await import("./route");
    const message = "Your Claude Code sign-in has expired. Sign in to Claude Code again, then retry in VDT Studio.";
    const client = createAgentClient(async (url, init) => {
      const response = await POST(new Request(new URL(String(url), "http://localhost"), init));
      expect(response.status).toBe(401);
      expect(await response.clone().json()).toEqual({ ok: false, error: { code: "AUTHENTICATION_REQUIRED", message } });
      return response;
    });
    await expect(client.startRun({
      mode: "generate_vdt", executionBindingId: "claude_session_canary", input: { rootKpi: "Output" },
      expectedExecution: { mode: "cli_subscription", profileVersion: 1, providerId: "claude_subscription", modelId: "auto", modelRevision: null }
    })).rejects.toMatchObject({ message });
    expect(processRun).toHaveBeenCalledOnce();
  } finally {
    processRun.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
