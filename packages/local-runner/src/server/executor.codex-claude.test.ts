import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as cliRuntime from "@vdt-studio/model-bridge/local-runtime";
import { buildChatStarterInput, buildKpiSuggestionContext, buildKpiSuggestionTaskInput, createSmartKpiMeasuredFixture } from "@vdt-studio/vdt-core";
import { createManifestRegistry } from "./manifests";
import { executeCompletion, listBackendModels, subscriptionSource } from "./executor";

const fakeCodex = fileURLToPath(new URL("./fixtures/fake-codex.cjs", import.meta.url));
const fakeClaude = fileURLToPath(new URL("./fixtures/fake-claude.cjs", import.meta.url));
const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function codexManifest() {
  return createManifestRegistry().get("codex_subscription")!;
}

function claudeManifest() {
  return createManifestRegistry().get("claude_subscription")!;
}

function fakeCodexExecutor(env: NodeJS.ProcessEnv = process.env) {
  return { env, resolveExecutable: async () => fakeCodex };
}

function fakeClaudeExecutor(env: NodeJS.ProcessEnv = process.env) {
  return { env, resolveExecutable: async () => fakeClaude };
}

describe("codex subscription executor", { timeout: 45_000 }, () => {
  it("executes certified codex manifest through adapter parseOutput", async () => {
    const result = await executeCompletion(
      codexManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "codex_subscription",
        taskType: "generate_tree",
        schemaId: "connection-test-v1",
        input: { probe: true }
      },
      new AbortController().signal,
      fakeCodexExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.output).toMatchObject({ ok: true });
  });

  it("returns schema-valid generate-tree output from fake codex JSONL", async () => {
    const result = await executeCompletion(
      codexManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "codex_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: { prompt: "Build a tree", businessContext: "repair-secret" }
      },
      new AbortController().signal,
      fakeCodexExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.output).toMatchObject({ projectTitle: "Fake Codex tree", rootNodeId: "root" });
  });

  it("normalizes Codex agent-decision-v2 callsJson to canonical call_tools", async () => {
    const result = await executeCompletion(
      codexManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "codex_subscription",
        taskType: "agent_decision",
        schemaId: "agent-decision-v2",
        input: { runId: "run", currentProject: { nodes: [] } }
      },
      new AbortController().signal,
      fakeCodexExecutor()
    );
    expect(result.output).toMatchObject({
      type: "call_tools",
      calls: [
        { toolName: "project.get_node", args: { nodeId: "root" } },
        { toolName: "project.get_subtree", args: { nodeId: "root", maxDepth: 2 } }
      ]
    });
  });

  it("fails schema validation for bad-schema fake mode", async () => {
    await expect(
      executeCompletion(
        codexManifest(),
        {
          requestId: crypto.randomUUID(),
          backendId: "codex_subscription",
          taskType: "generate_tree",
          schemaId: "generate-tree-v1",
          input: {}
        },
        new AbortController().signal,
        fakeCodexExecutor({ ...process.env, VDT_FAKE_CODEX_MODE: "bad-schema" })
      )
    ).rejects.toMatchObject({ code: "SCHEMA_INVALID" });
  });

  it("repairs one invalid codex schema response", async () => {
    const result = await executeCompletion(
      codexManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "codex_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: { prompt: "Build a tree", businessContext: "repair-secret" }
      },
      new AbortController().signal,
      fakeCodexExecutor({ ...process.env, VDT_FAKE_CODEX_MODE: "repairable" })
    );

    expect(result.schemaValid).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.output).toMatchObject({ projectTitle: "Fake Codex tree", rootNodeId: "root" });
  });

  it("cancels slow fake codex runs", async () => {
    const controller = new AbortController();
    const tempRoot = await makeTempDir("vdt-codex-cancel-");
    const completion = executeCompletion(
      codexManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "codex_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: {}
      },
      controller.signal,
      { ...fakeCodexExecutor({ ...process.env, VDT_FAKE_CODEX_MODE: "slow" }), tempRoot }
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await expect(completion).rejects.toMatchObject({ code: "CANCELLED" });
  });
});

describe("claude subscription executor", { timeout: 45_000 }, () => {
  it("aligns native Windows subscription homes without exposing ambient keys or changing other profiles", () => {
    const home = "C:\\Users\\Example";
    const profile = vi.spyOn(os, "homedir").mockReturnValue(home);
    vi.stubEnv("HOME", undefined);
    vi.stubEnv("CODEX_HOME", "C:\\Secondary");
    vi.stubEnv("CLAUDE_CONFIG_DIR", "C:\\Other");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-key");
    vi.stubEnv("ANTHROPIC_API_KEY", "synthetic-key");
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    try {
      for (const id of ["claude_subscription", "codex_subscription"]) {
        const env = subscriptionSource(id, {});
        expect(env.HOME).toBe(home);
        expect(env.USERPROFILE).toBe(home);
        for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
          expect(env[key]).toBeUndefined();
        }
        expect(subscriptionSource(id, { env: {} })).toEqual({});
      }
      expect(subscriptionSource("cursor_subscription", {}) === process.env).toBe(true);
      profile.mockReturnValue("relative");
      expect(() => subscriptionSource("codex_subscription", {})).toThrow("local Windows login profile");
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      profile.mockRestore();
    }
  });

  it("uses the native Windows selector for model discovery and completions with the same host path restrictions", async () => {
    const manifest = claudeManifest();
    const signal = new AbortController().signal;
    const selector = vi.spyOn(cliRuntime, "selectWindowsClaudeExecutable").mockResolvedValue(null);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "win32" } }));
    try {
      await expect(listBackendModels(manifest, signal)).rejects.toMatchObject({ code: "BACKEND_NOT_INSTALLED" });
      await expect(listBackendModels(manifest, signal, { env: {} })).rejects.toMatchObject({ code: "BACKEND_NOT_INSTALLED" });
      await expect(executeCompletion(manifest, {
        requestId: crypto.randomUUID(), backendId: manifest.id, taskType: "generate_tree",
        schemaId: "connection-test-v1", input: { probe: true }
      }, signal, { env: { PATH: "C:\\Trusted" } })).rejects.toMatchObject({ code: "BACKEND_NOT_INSTALLED" });
      expect(selector.mock.calls).toEqual([[{}], [{ path: "" }], [{ path: "C:\\Trusted" }]]);
    } finally {
      vi.unstubAllGlobals();
      selector.mockRestore();
    }
  });

  it("asks Claude for chat starters in one turn and validates the text result", async () => {
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "suggest_chat_starters",
        schemaId: "suggest-chat-starters-v1",
        input: buildChatStarterInput(createSmartKpiMeasuredFixture(), "en"),
        model: "claude-haiku-5-5"
      },
      new AbortController().signal,
      fakeClaudeExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.output).toEqual({
      prompts: ["Check the root formula.", "Which inputs are missing?", "Review the main drivers."]
    });
  });

  it("validates a single-turn Suggested KPI text result against the host schema", async () => {
    const context = await buildKpiSuggestionContext(createSmartKpiMeasuredFixture(), {
      workspaceId: "claude-smart-test",
      vdtId: null,
      targetNodeId: "measured_output",
      period: { key: "2026-11", grain: "month" }
    });
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "suggest_incoming_kpis",
        schemaId: "suggest-incoming-kpis-v1",
        input: buildKpiSuggestionTaskInput(context),
        model: "test-model"
      },
      AbortSignal.timeout(5000),
      fakeClaudeExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.repaired).toBe(false);
    expect(result.output).toMatchObject({ status: "empty", groups: [] });
  });

  it("executes certified claude manifest through adapter parseOutput", async () => {
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "generate_tree",
        schemaId: "connection-test-v1",
        input: { probe: true }
      },
      new AbortController().signal,
      fakeClaudeExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.output).toMatchObject({ ok: true });
  });

  it("returns schema-valid generate-tree output from fake claude JSON", async () => {
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: { prompt: "Build a tree", businessContext: "repair-secret" }
      },
      new AbortController().signal,
      fakeClaudeExecutor()
    );
    expect(result.schemaValid).toBe(true);
    expect(result.output).toMatchObject({ projectTitle: "Fake Claude tree", rootNodeId: "root" });
  });

  it("normalizes Claude agent-decision-v2 callsJson to canonical call_tools", async () => {
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "agent_decision",
        schemaId: "agent-decision-v2",
        input: { runId: "run", currentProject: { nodes: [] } }
      },
      new AbortController().signal,
      fakeClaudeExecutor()
    );
    expect(result.output).toMatchObject({
      type: "call_tools",
      calls: [
        { toolName: "project.get_node", args: { nodeId: "root" } },
        { toolName: "project.get_subtree", args: { nodeId: "root", maxDepth: 2 } }
      ]
    });
  });

  it("fails schema validation for bad-schema fake mode", async () => {
    await expect(
      executeCompletion(
        claudeManifest(),
        {
          requestId: crypto.randomUUID(),
          backendId: "claude_subscription",
          taskType: "generate_tree",
          schemaId: "generate-tree-v1",
          input: {}
        },
        new AbortController().signal,
        fakeClaudeExecutor({ ...process.env, VDT_FAKE_CLAUDE_MODE: "bad-schema" })
      )
    ).rejects.toMatchObject({ code: "SCHEMA_INVALID" });
  });

  it("repairs one invalid claude schema response", async () => {
    const result = await executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: { prompt: "Build a tree", businessContext: "repair-secret" }
      },
      new AbortController().signal,
      fakeClaudeExecutor({ ...process.env, VDT_FAKE_CLAUDE_MODE: "repairable" })
    );

    expect(result.schemaValid).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.output).toMatchObject({ projectTitle: "Fake Claude tree", rootNodeId: "root" });
  });

  it("cancels slow fake claude runs", async () => {
    const controller = new AbortController();
    const tempRoot = await makeTempDir("vdt-claude-cancel-");
    const completion = executeCompletion(
      claudeManifest(),
      {
        requestId: crypto.randomUUID(),
        backendId: "claude_subscription",
        taskType: "generate_tree",
        schemaId: "generate-tree-v1",
        input: {}
      },
      controller.signal,
      { ...fakeClaudeExecutor({ ...process.env, VDT_FAKE_CLAUDE_MODE: "slow" }), tempRoot }
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await expect(completion).rejects.toMatchObject({ code: "CANCELLED" });
  });
});
