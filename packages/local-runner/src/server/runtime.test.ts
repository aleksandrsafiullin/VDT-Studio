import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { chmod, copyFile, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { productionVolumeProject } from "@vdt-studio/vdt-core";
import type { AuditEvent } from "../cli/types";
import {
  createLocalRuntimeContext,
  checkRuntimeBackendReadiness,
  completeRuntime,
  cancelRuntimeRequest,
  detectRuntimeSubscriptionClis,
  getRuntimeRun,
  listRuntimeBackends,
  listRuntimeModels,
  openRuntimeProviderAuth,
  parseCompletionPayload
} from "./runtime";

const fakeCodex = fileURLToPath(new URL("./fixtures/fake-codex.cjs", import.meta.url));
const fakeCursor = fileURLToPath(new URL("./fixtures/fake-cursor.cjs", import.meta.url));
let windowsProxyDir: string | undefined;

beforeAll(async () => {
  if (process.platform !== "win32") return;
  windowsProxyDir = await mkdtemp(path.join(os.tmpdir(), "vdt-cli-fixture-proxy-"));
  const framework = process.arch === "arm64" ? "FrameworkArm64" : "Framework64";
  const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", framework, "v4.0.30319", "csc.exe");
  await promisify(execFile)(compiler, [
    "/nologo", "/target:exe",
    `/out:${path.join(windowsProxyDir, "cli-proxy.exe")}`,
    fileURLToPath(new URL("./fixtures/node-cli-proxy.cs", import.meta.url))
  ], { timeout: 15_000, windowsHide: true });
}, 20_000);

afterAll(async () => {
  if (windowsProxyDir) await rm(windowsProxyDir, { recursive: true, force: true });
});

async function writeCliFixture(directory: string, alias: string, source: string): Promise<string> {
  const executable = path.join(directory, process.platform === "win32" ? `${alias}.exe` : alias);
  if (process.platform === "win32") {
    if (!windowsProxyDir) throw new Error("Windows CLI fixture proxy has not been compiled.");
    await copyFile(path.join(windowsProxyDir, "cli-proxy.exe"), executable);
    await copyFile(source, `${executable}.cjs`);
    await writeFile(`${executable}.node`, process.execPath);
  } else {
    await copyFile(source, executable);
    await chmod(executable, 0o700);
  }
  return executable;
}

describe("local runtime contract", { timeout: 30_000 }, () => {
  it("checks subscription readiness without creating a model completion run", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-readiness-"));
    try {
      await writeCliFixture(tempDir, "codex", fakeCodex);
      const resolveExecutable = vi.fn(async () => { throw new Error("Completion execution must not start."); });
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        detection: { path: tempDir },
        executor: { resolveExecutable }
      });

      await expect(checkRuntimeBackendReadiness("codex_subscription", context)).resolves.toEqual({
        statusCode: 200,
        payload: { ok: true, backendId: "codex_subscription", status: "ready" }
      });
      expect(resolveExecutable).not.toHaveBeenCalled();
      expect(context.runs.size).toBe(0);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("does not report an unverified Cursor session as a successful test", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-unverified-readiness-"));
    try {
      await writeCliFixture(tempDir, "agent", fakeCursor);
      vi.stubEnv("VDT_FAKE_CURSOR_MODE", "status-unverified");
      const context = createLocalRuntimeContext({ auditSink: () => undefined, detection: { path: tempDir } });

      await expect(checkRuntimeBackendReadiness("cursor_subscription", context)).rejects.toMatchObject({
        code: "AUTH_REQUIRED",
        statusCode: 401,
        message: expect.stringContaining("stored session")
      });
      expect(context.runs.size).toBe(0);
    } finally {
      vi.unstubAllEnvs();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("returns actionable missing-CLI and active-login test errors", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined, detection: { path: "" } });
    await expect(checkRuntimeBackendReadiness("codex_subscription", context)).rejects.toMatchObject({
      code: "BACKEND_NOT_INSTALLED",
      message: expect.stringContaining("Install the provider CLI")
    });
    context.authInProgress.add("cursor_subscription");
    await expect(checkRuntimeBackendReadiness("cursor_subscription", context)).rejects.toMatchObject({
      code: "AUTH_ALREADY_IN_PROGRESS",
      statusCode: 409
    });
  });

  it("lists public manifests without executable details", () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const result = listRuntimeBackends(context);
    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({ ok: true });
    expect(JSON.stringify(result.payload)).toContain("\"id\":\"mock\"");
    expect(result.payload).toMatchObject({
      backends: expect.arrayContaining([
        expect.objectContaining({ id: "mock", backendId: "mock", mode: "local_http", status: "available" }),
        expect.objectContaining({ id: "codex_subscription", backendId: "codex_subscription", mode: "subscription_cli" })
      ])
    });
    expect(JSON.stringify(result.payload)).not.toContain("executableAliases");
  });

  it("returns provider-owned authentication instructions for subscription backends", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const result = await openRuntimeProviderAuth("codex_subscription", context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      backendId: "codex_subscription",
      action: "instructions",
      label: "Codex CLI authentication",
      docsUrl: "https://developers.openai.com/codex/cli"
    });
    expect(JSON.stringify(result.payload)).not.toContain("command");
  });

  it("runs the fixed Cursor CLI login command and verifies protected access", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-cursor-auth-"));
    try {
      const agent = await writeCliFixture(tempDir, "agent", fakeCursor);
      const calls: Array<{ executable: string; args: readonly string[] }> = [];
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        detection: { path: tempDir, probeTimeoutMs: 5_000 },
        executor: { resolveExecutable: async () => fakeCursor },
        providerAuth: {
          execFile: async (executable, args) => {
            calls.push({ executable, args });
            return { stdout: "Cursor CLI authentication complete.\n", stderr: "" };
          }
        }
      });

      await expect(openRuntimeProviderAuth("cursor_subscription", context)).resolves.toMatchObject({
        statusCode: 200,
        payload: {
          ok: true,
          backendId: "cursor_subscription",
          action: "authenticated",
          label: "Cursor Agent authenticated."
        }
      });
      expect(calls).toEqual([{ executable: agent, args: ["login"] }]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("sanitizes Cursor CLI login failures", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-cursor-auth-fail-"));
    try {
      await writeCliFixture(tempDir, "agent", fakeCursor);
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        detection: { path: tempDir, probeTimeoutMs: 5_000 },
        providerAuth: {
          execFile: async () => {
            throw Object.assign(new Error("secret one-time challenge"), { stderr: "secret one-time challenge" });
          }
        }
      });

      const error = await openRuntimeProviderAuth("cursor_subscription", context).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: "AUTH_LOGIN_FAILED", statusCode: 401 });
      expect(String((error as Error).message)).not.toContain("secret one-time challenge");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("allows only one Cursor CLI login flow at a time", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-cursor-auth-single-flight-"));
    let releaseLogin: (() => void) | undefined;
    const loginStarted = new Promise<void>((resolve) => {
      releaseLogin = resolve;
    });
    let unblockLogin: (() => void) | undefined;
    const loginBlocked = new Promise<void>((resolve) => {
      unblockLogin = resolve;
    });
    try {
      await writeCliFixture(tempDir, "agent", fakeCursor);
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        detection: { path: tempDir, probeTimeoutMs: 5_000 },
        executor: { resolveExecutable: async () => fakeCursor },
        providerAuth: {
          execFile: async () => {
            releaseLogin?.();
            await loginBlocked;
            return { stdout: "Cursor CLI authentication complete.\n", stderr: "" };
          }
        }
      });

      const firstLogin = openRuntimeProviderAuth("cursor_subscription", context);
      await loginStarted;
      await expect(openRuntimeProviderAuth("cursor_subscription", context)).rejects.toMatchObject({
        code: "AUTH_ALREADY_IN_PROGRESS",
        statusCode: 409
      });
      unblockLogin?.();
      await expect(firstLogin).resolves.toMatchObject({ statusCode: 200 });
    } finally {
      unblockLogin?.();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("detects installed subscription CLIs and provider-owned models", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-detect-clis-"));
    try {
      await writeCliFixture(tempDir, "codex", fakeCodex);
      await writeCliFixture(tempDir, "agent", fakeCursor);
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        detection: { path: tempDir, probeTimeoutMs: 5_000 }
      });

      await expect(detectRuntimeSubscriptionClis(context)).resolves.toMatchObject({
        statusCode: 200,
        payload: {
          ok: true,
          agents: expect.arrayContaining([
            expect.objectContaining({
              id: "codex",
              installed: true,
              alias: "codex",
              version: "codex-cli 0.128.0",
              status: "ready",
              // The fixture reports a successful login without naming a plan or payment method.
              authSummary: "Codex CLI is authenticated. Sign-in method and billing are unknown.",
              checks: { authentication: "verified", protocol: "unverified" }
            }),
            expect.objectContaining({
              id: "cursor-agent",
              installed: true,
              alias: "agent",
              version: "2026.06.19-test",
              status: "ready",
              authSummary: "Cursor account is authenticated and ready."
            })
          ]),
          modelsByAgent: {
            codex: ["gpt-5.5", "gpt-5.2", "gpt-5.3-codex"],
            "cursor-agent": ["auto", "gpt-5.5-high"]
          }
        }
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("lists subscription CLI models through provider adapters", async () => {
    const context = createLocalRuntimeContext({
      auditSink: () => undefined,
      executor: {
        resolveExecutable: async (manifest) => manifest.id === "cursor_subscription" ? fakeCursor : fakeCodex
      }
    });

    await expect(listRuntimeModels("codex_subscription", context)).resolves.toMatchObject({
      statusCode: 200,
      payload: {
        ok: true,
        backendId: "codex_subscription",
        models: ["gpt-5.5", "gpt-5.2", "gpt-5.3-codex"]
      }
    });
    await expect(listRuntimeModels("cursor_subscription", context)).resolves.toMatchObject({
      statusCode: 200,
      payload: { ok: true, backendId: "cursor_subscription", models: ["auto", "gpt-5.5-high"] }
    });
  });

  it("lists OpenAI-compatible local HTTP models", async () => {
    const context = createLocalRuntimeContext({
      auditSink: () => undefined,
      executor: {
        fetch: async (url) => {
          expect(String(url)).toBe("http://127.0.0.1:1234/v1/models");
          return new Response(JSON.stringify({
            data: [
              { id: "qwen2.5-coder:7b" },
              { id: "llama3.2:latest" }
            ]
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    });

    await expect(listRuntimeModels("lm_studio", context)).resolves.toMatchObject({
      statusCode: 200,
      payload: { ok: true, backendId: "lm_studio", models: ["qwen2.5-coder:7b", "llama3.2:latest"] }
    });
  });

  it("falls back to the native Ollama tags endpoint when /v1/models is unavailable", async () => {
    const requestedUrls: string[] = [];
    const context = createLocalRuntimeContext({
      auditSink: () => undefined,
      executor: {
        fetch: async (url) => {
          requestedUrls.push(String(url));
          if (String(url).endsWith("/v1/models")) {
            return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
          }
          return new Response(JSON.stringify({
            models: [
              { name: "qwen3:latest" },
              { model: "deepseek-r1:8b" }
            ]
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    });

    await expect(listRuntimeModels("ollama", context)).resolves.toMatchObject({
      statusCode: 200,
      payload: { ok: true, backendId: "ollama", models: ["qwen3:latest", "deepseek-r1:8b"] }
    });
    expect(requestedUrls).toEqual([
      "http://127.0.0.1:11434/v1/models",
      "http://127.0.0.1:11434/api/tags"
    ]);
  });

  it("canonicalizes symlinked provider executables before adapter execution", async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "vdt-symlink-provider-"));
    try {
      const codexLink = path.join(tempDir, "codex");
      await symlink(fakeCodex, codexLink);
      const context = createLocalRuntimeContext({
        auditSink: () => undefined,
        executor: { resolveExecutable: async () => codexLink }
      });

      await expect(listRuntimeModels("codex_subscription", context)).resolves.toMatchObject({
        statusCode: 200,
        payload: {
          ok: true,
          backendId: "codex_subscription",
          models: ["gpt-5.5", "gpt-5.2", "gpt-5.3-codex"]
        }
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("rejects provider authentication actions for local model backends", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });

    await expect(openRuntimeProviderAuth("ollama", context)).rejects.toThrow("Provider authentication is only available");
  });

  it("runs mock completion outside the HTTP transport and records the run", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: {
        projectTitle: "Tree",
        rootNodeId: "root",
        nodes: [{ id: "root", name: "Root", type: "root_kpi" }],
        edges: [],
        assumptions: [],
        questionsForUser: [],
        warnings: []
      }
    });

    const result = await completeRuntime(request, context);
    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      run: {
        requestId: request.requestId,
        status: "succeeded",
        progress: { phase: "complete", label: "Complete" }
      }
    });

    const stored = getRuntimeRun(request.requestId, context);
    expect(stored.payload).toMatchObject({
      ok: true,
      run: {
        requestId: request.requestId,
        status: "succeeded",
        progress: { phase: "complete", label: "Complete" }
      }
    });
  });

  it("runs agent_decision through the mock backend contract", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v1",
      input: {
        data: {
          run: { status: "running", phase: "planning" },
          brief: { rootKpi: "Ore haulage", unit: "tonnes/year", timePeriod: "year" },
          tools: []
        },
        systemPrompt: "Return one agent decision.",
        userPrompt: "Build a VDT for ore haulage."
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: {
        type: "call_tool",
        toolName: "skill.search"
      },
      run: {
        taskType: "agent_decision",
        schemaId: "agent-decision-v1",
        status: "succeeded"
      }
    });
  });

  it("runs agent-decision-v2 through the same mock backend contract", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v2",
      input: {
        data: {
          runId: "run-v2",
          currentProject: { nodes: [] },
          recentEvents: [],
          userAnswers: {}
        },
        systemPrompt: "Return one v2 agent decision.",
        userPrompt: "Build a VDT for ore haulage."
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: {
        type: "call_tools",
        calls: [
          { toolName: "skill.search" },
          { toolName: "skill.read" },
          { toolName: "skill.compile_recipe" }
        ]
      },
      run: { taskType: "agent_decision", schemaId: "agent-decision-v2", status: "succeeded" }
    });
  });

  it("returns the complete v2 haulage build as one six-call batch", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v2",
      input: {
        data: {
          runId: "run-v2-build",
          currentProject: { nodes: [{ id: "ore_haulage" }] },
          recentEvents: ["skill.search", "skill.read", "skill.compile_recipe"].map((toolName) => ({ metadata: { toolName } })),
          userAnswers: { payload_per_trip_t: "40 tonnes", operating_hours: "4000 hours/year" }
        },
        systemPrompt: "Return one v2 agent decision.",
        userPrompt: "Continue the ore haulage VDT."
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: {
        type: "call_tools",
        calls: [
          { toolName: "vdt.add_drivers_batch" },
          { toolName: "vdt.add_drivers_batch" },
          { toolName: "vdt.add_drivers_batch" },
          { toolName: "vdt.add_drivers_batch" },
          { toolName: "vdt.add_driver" },
          { toolName: "vdt.set_formula" }
        ]
      }
    });
  });

  it("runs orchestrator_first_response through the mock backend contract", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "orchestrator_first_response",
      schemaId: "orchestrator-first-response-v1",
      input: {
        data: {
          brief: { rootKpi: "Excavation", unit: "tonnes/year", period: "year" },
          currentUserMessage: "Build an excavation model. I have 5 excavators."
        },
        systemPrompt: "Return one first response.",
        userPrompt: "Build an excavation model."
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: {
        nextAction: "continue_building"
      },
      run: {
        taskType: "orchestrator_first_response",
        schemaId: "orchestrator-first-response-v1",
        status: "succeeded"
      }
    });
  });

  it("reports the exact missing task/schema when a stale manifest rejects agent_decision", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const mockManifest = context.manifests.get("mock");
    if (!mockManifest) throw new Error("Expected mock manifest.");
    (context.manifests as Map<string, typeof mockManifest>).set("mock", Object.freeze({
      ...mockManifest,
      taskTypes: mockManifest.taskTypes.filter((taskType) => taskType !== "agent_decision"),
      schemaIds: mockManifest.schemaIds.filter((schemaId) => schemaId !== "agent-decision-v1")
    }));
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v1",
      input: {}
    });

    await expect(completeRuntime(request, context)).rejects.toThrow(
      "Backend mock does not advertise agent_decision/agent-decision-v1"
    );
  });

  it("attaches agent events to generate_tree run snapshots", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: {
        rootKpi: "Production Volume",
        industry: "Mining / Processing Plant",
        businessContext: "Ore throughput and plant production volume",
        unit: "tonnes/month"
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      run: {
        status: "succeeded",
        agentRun: {
          status: "succeeded",
          selectedSkills: expect.arrayContaining([expect.objectContaining({ id: "mining.production_volume" })]),
          events: expect.arrayContaining([
            expect.objectContaining({ type: "classification" }),
            expect.objectContaining({ type: "skill_selected" }),
            expect.objectContaining({ type: "model_call_started" }),
            expect.objectContaining({ type: "graph_validation" }),
            expect.objectContaining({ type: "final_report" })
          ])
        }
      }
    });

    const stored = getRuntimeRun(request.requestId, context);
    expect(stored.payload).toMatchObject({
      ok: true,
      run: {
        agentRun: {
          finalReport: expect.stringContaining("Validation result: Graph validation passed")
        }
      }
    });
  });

  it("records real graph validation failures for schema-valid generate_tree output", async () => {
    const invalidGraphOutput = {
      projectTitle: "Invalid graph",
      rootNodeId: "root",
      nodes: [{
        id: "root",
        name: "Root KPI",
        description: "Schema-valid root.",
        type: "root_kpi",
        unit: "units",
        formula: "missing_child",
        aiConfidence: 0.9,
        aiRationale: "Fixture root.",
        controllability: "medium",
        materiality: "high"
      }],
      edges: [],
      assumptions: [],
      questionsForUser: [],
      warnings: []
    };
    const context = createLocalRuntimeContext({
      auditSink: () => undefined,
      executor: {
        fetch: async () =>
          new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(invalidGraphOutput) } }] }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
      }
    });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "ollama",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: {
        rootKpi: "Production Volume",
        industry: "Mining",
        businessContext: "Production volume throughput"
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      run: {
        status: "succeeded",
        agentRun: {
          status: "succeeded",
          events: expect.arrayContaining([
            expect.objectContaining({
              type: "graph_validation",
              message: expect.stringContaining("Graph validation failed")
            })
          ]),
          finalReport: expect.stringContaining("Validation result: Graph validation failed")
        }
      }
    });
  });

  it("attaches classification and skill events to deepen_node run snapshots without changing output", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "deepen_node",
      schemaId: "deepen-node-v1",
      input: {
        projectTitle: "Production Volume Driver Model",
        industry: "Mining",
        businessContext: "Open pit truck haulage production volume",
        targetNodeId: "ore_hauled",
        excerpt: {
          rootNodeId: "production_volume",
          targetNodeId: "ore_hauled",
          nodes: [{ id: "ore_hauled", name: "Ore Hauled", type: "calculated", unit: "tonnes/month" }],
          edges: []
        }
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: { targetNodeId: "node-1" },
      run: {
        agentRun: {
          status: "succeeded",
          events: expect.arrayContaining([
            expect.objectContaining({ type: "classification" }),
            expect.objectContaining({ type: "skill_selected" }),
            expect.objectContaining({ type: "model_call_started" }),
            expect.objectContaining({ type: "graph_patch" }),
            expect.objectContaining({ type: "model_call_completed" })
          ])
        }
      }
    });
    const events = (result.payload as { run?: { agentRun?: { events?: Array<{ type?: string }> } } }).run?.agentRun?.events ?? [];
    expect(events.map((event) => event.type)).not.toContain("graph_validation");
  });

  it("attaches agent events to deepen_node runs from the UI project/nodeId input shape", async () => {
    const context = createLocalRuntimeContext({ auditSink: () => undefined });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "deepen_node",
      schemaId: "deepen-node-v1",
      input: {
        project: productionVolumeProject,
        nodeId: "unplanned_downtime"
      }
    });

    const result = await completeRuntime(request, context);

    expect(result.statusCode).toBe(200);
    expect(result.payload).toMatchObject({
      ok: true,
      output: { targetNodeId: "node-1" },
      run: {
        agentRun: {
          status: "succeeded",
          request: {
            rootKpi: "Unplanned Downtime",
            industry: "Mining / Processing Plant"
          },
          selectedSkills: expect.arrayContaining([expect.objectContaining({ id: expect.any(String) })]),
          events: expect.arrayContaining([
            expect.objectContaining({ type: "classification" }),
            expect.objectContaining({ type: "skill_selected" }),
            expect.objectContaining({ type: "model_call_started" }),
            expect.objectContaining({ type: "graph_patch" }),
            expect.objectContaining({ type: "final_report" })
          ]),
          finalReport: expect.stringContaining("Generated a candidate deepen patch")
        }
      }
    });
  });

  it("marks nested agent runs as cancelled when runtime completion is cancelled", async () => {
    let abortHandler: (() => void) | undefined;
    let fetchStarted: (() => void) | undefined;
    const fetchStartedPromise = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    const context = createLocalRuntimeContext({
      auditSink: () => undefined,
      executor: {
        fetch: async (_url, init) => {
          fetchStarted?.();
          await new Promise((_resolve, reject) => {
            abortHandler = () => reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
            init?.signal?.addEventListener("abort", abortHandler, { once: true });
          });
          throw new Error("Expected abort before local HTTP response.");
        }
      }
    });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "ollama",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: {
        rootKpi: "Production Volume",
        industry: "Mining",
        businessContext: "Production volume throughput"
      },
      timeoutMs: 10_000
    });

    const response = completeRuntime(request, context);
    await fetchStartedPromise;
    expect(cancelRuntimeRequest(request.requestId, context)).toMatchObject({
      statusCode: 202,
      payload: { ok: true, requestId: request.requestId, status: "cancelling" }
    });
    expect(abortHandler).toBeDefined();

    await expect(response).resolves.toMatchObject({
      statusCode: 409,
      payload: {
        ok: false,
        run: {
          status: "cancelled",
          agentRun: {
            status: "cancelled",
            events: expect.arrayContaining([
              expect.objectContaining({ type: "error", title: "Provider execution cancelled" })
            ])
          }
        },
        error: { code: "CANCELLED" }
      }
    });
  });

  it("records failed repair attempts in audit metadata and run snapshots", async () => {
    const audit: AuditEvent[] = [];
    let calls = 0;
    const context = createLocalRuntimeContext({
      auditSink: (event) => audit.push(event),
      executor: {
        fetch: async () => {
          calls += 1;
          return new Response(
            JSON.stringify({ choices: [{ message: { content: JSON.stringify({ invalid: true }) } }] }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
      }
    });
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "ollama",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: { prompt: "Build a tree" }
    });

    const result = await completeRuntime(request, context);

    expect(calls).toBe(2);
    expect(result.statusCode).toBe(502);
    expect(result.payload).toMatchObject({
      ok: false,
      run: { status: "failed", repairAttempted: true, repairSucceeded: false },
      error: { code: "SCHEMA_INVALID" }
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      errorCode: "SCHEMA_INVALID",
      repairAttempted: true,
      repairSucceeded: false,
      schemaValid: false
    });
  });

  it("rejects browser-selected executable fields before execution", () => {
    expect(() => parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "generate_tree",
      schemaId: "generate-tree-v1",
      input: {},
      args: ["--unsafe"]
    })).toThrow("Completion body must not include args.");
  });

  it("accepts agent decision timeouts up to the execution limit", () => {
    const request = parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v1",
      input: { runId: "run-1", step: 1 },
      timeoutMs: 180_000
    });

    expect(request.timeoutMs).toBe(180_000);
  });

  it("rejects timeouts above the execution limit", () => {
    expect(() => parseCompletionPayload({
      requestId: crypto.randomUUID(),
      backendId: "mock",
      taskType: "agent_decision",
      schemaId: "agent-decision-v1",
      input: { runId: "run-1", step: 1 },
      timeoutMs: 301_000
    })).toThrow(/timeoutMs must be at most 300000/);
  });
});
