import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateGraph, calculateScenario, importProjectJson } from "@vdt-studio/vdt-core";
import { openVdtDatabase } from "@vdt-studio/storage";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStorageWriteActor } from "../../vdt/storage-write-adapter";

function request(path: string, body?: object) {
  return new Request(new URL(path, "http://localhost:3000"), body
    ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
    : undefined);
}

type Turn = { exchangeId: string; delta: { type: string; results?: Array<{
  status: string; toolName: string; resultCode: string; payload: { output?: Record<string, unknown>; receiptId?: string; missingCount?: number };
}> } };

const runPath = "/api/agent/runs";
const vdtPath = "/api/vdt/vdts";
describe("Partial completion of a three-part instruction through the public route", { timeout: 90_000 }, () => {
  let temp: string;
  beforeAll(() => {
    temp = mkdtempSync(join(tmpdir(), "vdt-q02-professional-"));
    vi.resetModules();
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", temp);
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    if (temp) rmSync(temp, { recursive: true, force: true });
  });

  it("rejects premature finish twice and accepts only the complete saved workspace", async () => {
    const [runs, runtime, supervisor, vdtRoute] = await Promise.all([
      import("./route"), import("./runtime"), import("./supervisor-runtime"), import("../../vdt/vdts/[vdtId]/route")
    ]);
    const db = openVdtDatabase(process.cwd(), { dataDir: temp });
    const projectId = `q02_professional_partial`, vdtId = `q02_production_partial`;
    const bindingId = `q02_mock_partial`;
    const conversationId = `q02_conversation_partial`;
    const dispose = runtime.agentExecutionBindingRegistry.register({
      bindingId, enabled: true, modelId: "q02-structured-fixture",
      capability: {
        schemaVersion: 1, executionProfile: "model_agent", engineId: "in-product-model-agent",
        engineAdapterId: "q02-structured-fixture", backendId: "openai_compatible", protocolVersion: "structured-turn-v1",
        sessionStrategy: "structured_turn", toolCatalogHash: supervisor.currentModelAgentToolCatalogHash(),
        toolIsolation: "permission_only",
        qualification: { status: "unverified", platform: { os: "test", arch: "test", runtimeVersion: "node-test" }, testedAt: null, evidenceHash: null },
        supportsNativeSession: false, supportsResume: false, supportsStructuredEvents: true, supportsToolBridge: true,
        supportsQuestions: true, supportsCancellation: true, supportsUsageMetrics: false, cli: null
      },
      modelEngineAdapter: { providerId: "openai_compatible", providerConfig: {
        baseUrl: "https://q02-workspace.example.test/v1", apiKey: "synthetic-request-only"
      } }
    });
    const activeIds: string[] = [];
    let providerError: unknown;
    const routeParams = { params: Promise.resolve({ vdtId }) };
    const currentHead = () => db.getVdtRevisionHead(vdtId)!;
    const saved = () => db.readVdtRevision(db.getVdtRevision(currentHead().activeRevisionId!)!);

    const tool = (turnId: string, toolName: string, args: object = {}) => ({
      type: "action_batch", batch: { calls: [{ externalCallId: `${turnId}:call`, toolName, args }] }
    });
    const finish = (turnId: string, receiptId?: string) => {
      expect(receiptId).toBeTruthy();
      return { type: "final", messageId: `${turnId}:result`, finishReceiptId: receiptId, text: "Оба сценария и версия сохранены." };
    };
    const useModel = (prompt: string, choose: (turn: Turn) => object) => {
      vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
        try {
          expect(String(url)).toBe("https://q02-workspace.example.test/v1/chat/completions");
          const { messages } = JSON.parse(String(init?.body));
          const turn = JSON.parse(messages.filter(({ role }: { role: string }) => role === "user").at(-1).content) as Turn;
          if (turn.delta.type === "initial_context") expect(JSON.stringify(turn)).toContain(prompt);
          const output = { turnId: turn.exchangeId, sessionState: "Q02 controlled checkpoint", assistantMessage: null, action: choose(turn) };
          return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
        } catch (error) { providerError = error; throw error; }
      }));
    };
    async function start(prompt: string) {
      const head = currentHead();
      const authority = db.getProjectRuntimeState(projectId)!;
      const response = await runs.POST(request(runPath, {
        executionBindingId: bindingId, conversationId, mode: "continue_project", outcomeSelection: "automatic",
        workspace: { projectId, vdtId, expectedRevision: {
          expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
          expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: authority.runtimeGeneration,
          expectedGenerationVersion: authority.generationVersion
        } }, input: { project: saved(), prompt, activeScenarioId: "baseline" },
        options: { autoApplyPatches: true, researchMode: "off" }
      }));
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      const runId = body.runId as string;
      activeIds.push(runId);
      return runId;
    }
    async function waitFor(runId: string, status: string) {
      await vi.waitFor(() => {
        if (providerError) throw providerError;
        const state = runtime.agentRuntime.store.getState(runId);
        expect(state.status, JSON.stringify(state.error)).toBe(status);
      }, { timeout: 12_000, interval: 40 });
      return runtime.agentRuntime.store.getState(runId);
    }


    try {
      const initial = importProjectJson(readFileSync(join(process.cwd(), "eval/agent-autonomy/assets/workspace-legacy-manual.v1.json"), "utf8"));
      db.createProject({ id: projectId, name: initial.name });
      const storageRuntime = db.getProjectRuntimeState(projectId)!;
      db.createVdtWithInitialSnapshot({
        actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
        command: {
          schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId, expectedRuntimeGeneration: storageRuntime.runtimeGeneration,
          expectedGenerationVersion: storageRuntime.generationVersion, idempotencyKey: "initial-professional",
          vdt: { requestedVdtId: vdtId, name: initial.name, rootKpi: "Output", unit: "t", timePeriod: null, status: "draft", metadata: null },
          revisionIntent: { source: "user", summary: "Start of shift", validation: null, calculation: null }
        }, project: JSON.parse(JSON.stringify(initial))
      });
      db.createConversation({ id: conversationId, projectId, vdtId });

      expect(calculateGraph(saved()).rootValue).toBe(1800);
      const prompt = "Создай сценарий Recovery с простоем 90 ч, создай сценарий Stress с простоем 120 ч, затем сохрани версию «Итог».";
      const steps = [
        { name: "scenario.save", args: { name: "Recovery", overrides: [{ nodeId: "downtime", value: 90 }] } },
        { name: "scenario.save", args: { name: "Stress", overrides: [{ nodeId: "downtime", value: 120 }] } },
        { name: "version.edit", args: { kind: "save", name: "Итог" } }
      ];
      const tools: { toolName: string; status: string; resultCode: string }[] = [];
      let i = 0;
      const missing: number[] = [];
      useModel(prompt, ({ exchangeId, delta }) => {
        if (delta.type === "initial_context") return tool(exchangeId, "run.propose_outcome", {
          outcome: "answer", evidenceQuote: prompt, artifact: null
        });
        const result = delta.results!.at(-1)!;
        tools.push({ toolName: result.toolName, status: result.status, resultCode: result.resultCode });
        if (result.resultCode === "OUTCOME_SCOPE_MISMATCH") {
          expect(result.status).toBe("failed");
          return tool(exchangeId, "run.propose_outcome", {
            outcome: "structural_model", evidenceQuote: prompt, artifact: null
          });
        }
        if (result.resultCode === "WORKSPACE_EFFECTS_MISSING") {
          expect(result.status).toBe("failed");
          expect(result.payload.receiptId).toBeUndefined();
          missing.push(result.payload.missingCount!);
        } else expect(result.status).toBe("succeeded");
        if (result.toolName === "run.propose_outcome") return tool(exchangeId, "scenario.list");
        if (result.resultCode === "FINISH_VERIFIED") return finish(exchangeId, result.payload.receiptId);
        if (result.resultCode === "WORKSPACE_EFFECTS_MISSING" || i === 1) {
          const step = steps[i++]!;
          return tool(exchangeId, step.name, step.args);
        }
        return tool(exchangeId, "run.request_finish");
      });
      const runId = await start(prompt);
      const state = await waitFor(runId, "succeeded");
      const reopen = await vdtRoute.GET(request(`${vdtPath}/${vdtId}`), routeParams);
      expect(reopen.status).toBe(200);
      const reopened = await reopen.json();
      const actual: typeof initial = reopened.activeProject;
      const observed = actual.scenarios.map(scenario => ({
        name: scenario.name, value: calculateScenario(actual, scenario).scenarioValue
      }));
      const versions = actual.versions.map(version => version.name);
      expect(tools.at(-1)).toMatchObject({ toolName: "run.request_finish", resultCode: "FINISH_VERIFIED" });
      expect(tools[0]?.resultCode).toBe("OUTCOME_SCOPE_MISMATCH");
      expect(missing).toEqual([3, 1]);
      expect(observed).toEqual([
        { name: "Baseline", value: 1800 }, { name: "Recovery", value: 1820 }, { name: "Stress", value: 1760 }
      ]);
      expect(versions).toEqual(["Итог"]);
      expect(actual.versions[0]!.projectSnapshot.scenarios).toEqual(actual.scenarios);
      expect(state.finalReport).toBe("Оба сценария и версия сохранены.");
    } finally {

      try {
        for (const runId of activeIds) if (supervisor.isStructuredModelAgentRunActive(runId)) await supervisor.cancelStructuredModelAgentRun(runId, true);
      } finally {
        dispose();
        db.close();
        vi.unstubAllGlobals();

      }
    }
  });
});
