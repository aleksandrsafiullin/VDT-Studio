import { readFile } from "node:fs/promises";
import { chmod, copyFile, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

// Test PATH fixtures must never compete with a real bundled Codex installation.
vi.mock("../../../../../../packages/model-bridge/src/subscription-cli/codex/executable-selection", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../../../../packages/model-bridge/src/subscription-cli/codex/executable-selection")>();
  return { ...actual, selectCodexExecutable: (options: Parameters<typeof actual.selectCodexExecutable>[0] = {}) => actual.selectCodexExecutable({ ...options, applicationDirectories: [] }) };
});

const fakeCodex = fileURLToPath(new URL("../../../../../../packages/local-runner/src/server/fixtures/fake-codex.cjs", import.meta.url));
const fakeCursor = fileURLToPath(new URL("../../../../../../packages/local-runner/src/server/fixtures/fake-cursor.cjs", import.meta.url));

async function readJson(response: Response) {
  return (await response.json()) as {
    appMode?: string;
    agents?: Array<{
      id: string;
      backendId: string;
      installed: boolean;
      executable: string | null;
      alias: string | null;
      version: string | null;
      status?: string;
      authSummary?: string;
      diagnostics?: string[];
    }>;
    modelsByAgent?: Record<string, string[]>;
    error?: string;
  };
}

describe("detect CLIs API route", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails closed for explicit hosted web without scanning server PATH", async () => {
    vi.stubEnv("VDT_APP_MODE", "hosted_web");

    const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis"));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.appMode).toBe("hosted_web");
    expect(body.modelsByAgent).toEqual({});
    expect(body.agents).toHaveLength(13);
    expect(body.agents?.map((agent) => agent.id).sort()).toEqual([
      "cursor-agent", "codex", "claude", "copilot", "opencode", "hermes", "kiro", "kimi", "vibe", "kilo", "qwen", "grok-build", "pi"
    ].sort());
    expect(body.agents?.every((agent) => agent.installed === false)).toBe(true);
    expect(body.agents?.every((agent) => agent.executable === null)).toBe(true);
    expect(body.agents?.[0]?.status).toBe("unavailable");
    expect(body.agents?.[0]?.authSummary).toContain("VDT Studio Desktop");
  });

  it("returns one hosted-web placeholder when id is provided", async () => {
    vi.stubEnv("VDT_APP_MODE", "hosted_web");

    const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex"));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.agents).toEqual([
      expect.objectContaining({
        id: "codex",
        backendId: "codex_subscription",
        installed: false,
        executable: null,
        status: "unavailable"
      })
    ]);
  });

  it("scans local CLIs in development web mode", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-clis-"));
    try {
      await copyFile(fakeCodex, path.join(tempDir, "codex"));
      await chmod(path.join(tempDir, "codex"), 0o700);
      await symlink(fakeCursor, path.join(tempDir, "agent"));
      vi.stubEnv("VDT_APP_MODE", "development_web");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);

      const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body.appMode).toBe("development_web");
      expect(body.agents).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: "codex",
          installed: true,
          alias: "codex",
          status: "ready",
          authSummary: "Codex CLI is authenticated. Sign-in method and billing are unknown.",
          checks: { authentication: "verified", protocol: "unverified" }
        }),
        expect.objectContaining({
          id: "cursor-agent",
          installed: true,
          alias: "agent",
          status: "ready",
          authSummary: "Cursor account is authenticated and ready."
        })
      ]));
      expect(body.modelsByAgent?.codex).toEqual(expect.arrayContaining(["gpt-5.5", "gpt-5.2"]));
      expect(body.modelsByAgent?.["cursor-agent"]).toEqual(expect.arrayContaining(["auto", "gpt-5.5-high"]));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("keeps localhost detection in development web mode even for production builds", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-clis-"));
    try {
      await copyFile(fakeCodex, path.join(tempDir, "codex"));
      await chmod(path.join(tempDir, "codex"), 0o700);
      vi.stubEnv("VDT_APP_MODE", undefined);
      vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", undefined);
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);

      const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body.appMode).toBe("development_web");
      expect(body.agents).toEqual([
        expect.objectContaining({
          id: "codex",
          installed: true,
          alias: "codex",
          status: "ready"
        })
      ]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("deduplicates simultaneous probes but performs a fresh probe on a later rescan", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-cache-"));
    try {
      await copyFile(fakeCodex, path.join(tempDir, "codex"));
      await chmod(path.join(tempDir, "codex"), 0o700);
      vi.stubEnv("VDT_APP_MODE", "development_web");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);

      const [first, concurrent] = await Promise.all([
        GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex")),
        GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex"))
      ]);
      const second = await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex"));

      expect(first.headers.get("x-vdt-cli-probe-cache")).toBe("miss");
      expect(concurrent.headers.get("x-vdt-cli-probe-cache")).toBe("hit");
      expect(second.headers.get("x-vdt-cli-probe-cache")).toBe("miss");
      expect(second.headers.get("cache-control")).toBe("no-store");
      expect(await readJson(second)).toMatchObject({
        appMode: "development_web",
        agents: [expect.objectContaining({ id: "codex", installed: true })]
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("shares a provider probe between overlapping full and targeted scans", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-overlap-"));
    try {
      await copyFile(fakeCodex, path.join(tempDir, "codex"));
      await chmod(path.join(tempDir, "codex"), 0o700);
      vi.stubEnv("VDT_APP_MODE", "development_web");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);

      const [full, targeted] = await Promise.all([
        GET(new Request("http://localhost:3000/api/ai/detect-clis")),
        GET(new Request("http://localhost:3000/api/ai/detect-clis?id=codex"))
      ]);
      const results = await readJson(full);
      const provider = await readJson(targeted);
      expect(targeted.headers.get("x-vdt-cli-probe-cache")).toBe("hit");
      expect(provider.agents).toEqual(results.agents?.filter((agent) => agent.id === "codex"));
      expect(provider.modelsByAgent?.codex).toEqual(results.modelsByAgent?.codex);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("streams each development provider result and a terminal marker", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-stream-"));
    try {
      await copyFile(fakeCodex, path.join(tempDir, "codex"));
      await chmod(path.join(tempDir, "codex"), 0o700);
      vi.stubEnv("VDT_APP_MODE", "development_web");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);
      const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis", {
        headers: { accept: "application/x-ndjson" }
      }));
      expect(response.headers.get("content-type")).toBe("application/x-ndjson");
      const frames = (await response.text()).trim().split("\n").map((line) => JSON.parse(line));
      expect(frames[0].harnesses).toHaveLength(13);
      expect(frames.at(-1)).toEqual({ done: true });
      expect(frames.slice(1, -1).flatMap((frame) => frame.agents)).toHaveLength(13);
      expect(frames).toContainEqual(expect.objectContaining({
        agents: [expect.objectContaining({ id: "codex", status: "ready" })]
      }));
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("observes a changed Cursor login state immediately after sign-in and skips protected model discovery until ready", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-web-detect-auth-refresh-"));
    try {
      await symlink(fakeCursor, path.join(tempDir, "agent"));
      vi.stubEnv("VDT_APP_MODE", "development_web");
      vi.stubEnv("PATH", `${tempDir}${path.delimiter}${path.dirname(process.execPath)}`);
      vi.stubEnv("VDT_FAKE_CURSOR_MODE", "status-unverified");

      const before = await readJson(await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=cursor-agent")));
      expect(before.agents?.[0]?.status).toBe("authentication_required");
      expect(before.modelsByAgent?.["cursor-agent"]).toEqual([]);
      expect(JSON.stringify(before)).not.toContain("isAuthenticated");

      vi.stubEnv("VDT_FAKE_CURSOR_MODE", "stream-json");
      const after = await readJson(await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=cursor-agent")));
      expect(after.agents?.[0]?.status).toBe("ready");
      expect(after.modelsByAgent?.["cursor-agent"]).toEqual(["auto", "gpt-5.5-high"]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects unknown agent ids", async () => {
    const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=unknown-agent"));
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body.error).toBe("Unknown CLI agent: unknown-agent");
  });

  it("does not statically import node-backed detection in the hosted route", async () => {
    const source = await readFile(new URL("./route.ts", import.meta.url), "utf8");

    expect(source).not.toMatch(/^import .*@vdt-studio\/local-runner/m);
    expect(source).not.toContain("node:child_process");
    expect(source).not.toContain("execFile");
  });

  it("keeps desktop mode delegated to the desktop bridge instead of scanning from Next.js", async () => {
    vi.stubEnv("VDT_APP_MODE", "desktop");

    const response = await GET(new Request("http://localhost:3000/api/ai/detect-clis?id=claude"));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body.appMode).toBe("desktop");
    expect(body.agents).toEqual([
      expect.objectContaining({
        id: "claude",
        installed: false,
        executable: null,
        authSummary: "Desktop CLI detection must use the VDT Studio desktop bridge."
      })
    ]);
    expect(body.agents?.[0]?.diagnostics?.[0]).toContain("not allowed to scan PATH");
  });
});
