import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateGraph, importProjectJson, type VdtProject } from "@vdt-studio/vdt-core";
import { openVdtDatabase } from "@vdt-studio/storage";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStorageWriteActor } from "../../vdt/storage-write-adapter";

const endpoint = "http://localhost:3000/api/agent/runs";
const fakeApiKey = "quick-edit-fixture-no-real-credential";
const rate = { input: { nodeId: "nominal_rate", name: "Nominal Rate", current: 220, unit: "tonnes/hour" }, value: 240 };
const downtime = { input: { nodeId: "planned_downtime", name: "Planned Downtime", current: 40, unit: "hours/month" }, value: 30 };
const calendar = { input: { nodeId: "calendar_time", name: "Calendar Time", current: 720, unit: "hours/month" }, value: 710 };
const singleReport = {
  decision: "calculated_baseline", edits: [rate], rootValue: 138_240,
  prompt: "В базовом плане измени только Nominal Rate с 220 на 240 тонн в час. Сохрани изменение и назови новый месячный выпуск."
} as const;
const pair = {
  decision: "structural_model", prompt: "Set Nominal Rate to 240 and Planned Downtime to 30",
  edits: [rate, downtime], rootValue: 140_544
} as const;
const prompts = [
  { id: "calculated_baseline", ...singleReport },
  { id: "structural_model", decision: "structural_model", edits: [rate], rootValue: 138_240, prompt: "Set Nominal Rate to 240" },
  { id: "batch_ru", decision: "calculated_baseline", edits: [rate, downtime, calendar], rootValue: 138_240,
    prompt: "Установи Nominal Rate на 240, Planned Downtime на 30 и Calendar Time на 710. Пересчитай." },
  { id: "batch_en", ...pair },
  { id: "batch_reject_wrong_value", ...pair, invalidResponse: { set: [240, 50] } },
  { id: "openai_report", openAi: true, ...singleReport },
  { id: "openai_pair", openAi: true, ...pair },
  { id: "openai_defer_scenario", openAi: true, ...singleReport, invalidResponse: { defer: 0 },
    forbidden: { toolName: "scenario.save", args: { name: "Unrequested scenario", overrides: [{ nodeId: rate.input.nodeId, value: rate.value }] } } },
  { id: "openai_defer_wrong_node", openAi: true, ...singleReport, invalidResponse: { defer: 0 },
    forbidden: { toolName: "vdt.update_node", args: { nodeId: downtime.input.nodeId, patch: {
      baselineValue: rate.value, valueSource: { sourceTier: "user_input", note: "на 240 тонн в час" }
    } } } }
] as const;

function openAiReply(content: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

describe("Automatic baseline edits through the public Ollama Fast and direct OpenAI routes", { timeout: 60_000 }, () => {
  let dataDir: string;
  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), "vdt-quick-edit-"));
    vi.resetModules();
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", dataDir);
    // Only the fixture binding may be used. Never probe the developer's models.
    vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false");
    vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "false");
    vi.stubEnv("VDT_CURSOR_SESSION_CANARY_ENABLED", "false");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(prompts)("applies only a fully verified edit in one revision ($id)", async testCase => {
    const { id, decision, edits, prompt, rootValue } = testCase;
    const openAi = "openAi" in testCase;
    const modelId = "quick-edit-fixture-" + id;
    const batch = edits.length > 1;
    const verb = decision === "calculated_baseline" ? "report" : "set";
    const operation = batch ? verb : `${verb}:${rate.input.nodeId}`;
    const invalid = "invalidResponse" in testCase;
    const forbidden = "forbidden" in testCase ? testCase.forbidden : undefined;
    const response = invalid ? testCase.invalidResponse : { [operation]: batch ? edits.map(edit => edit.value) : rate.value };
    let requests = 0;
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (openAi ? String(url) !== "https://api.openai.com/v1/chat/completions"
        : !/^http:\/\/(?:localhost|127\.0\.0\.1):11434\/api\/chat$/u.test(String(url))) {
        throw new Error("Unexpected endpoint for the isolated quick edit fixture.");
      }
      requests++;
      if (forbidden && (requests === 2 || requests === 3)) {
        // After deferring, the ordinary model admits the right outcome but
        // then tries an out-of-scope write. Follow the advertised argument
        // encoding so the operation reaches the Gateway for a policy check.
        const { schema } = JSON.parse(String(init?.body)).response_format.json_schema;
        const turnId = schema.properties.turnId.const;
        const { toolName, args } = requests === 2
          ? { toolName: "run.propose_outcome", args: { outcome: decision, evidenceQuote: prompt, artifact: null, confirmSkillMethod: false } }
          : forbidden;
        const choices = requests === 2 ? schema.$defs.controlCall : schema.$defs.toolCall;
        const encoded = choices.anyOf.some(({ properties }: { properties: { toolName: { enum?: string[] } } }) =>
          properties.toolName.enum?.includes(toolName));
        const call = encoded ? { toolName, argsJson: JSON.stringify(args) } : { toolName, args };
        return openAiReply({ turnId, sessionState: "Checking the requested change.", assistantMessage: null,
          action: { type: "action_batch", batch: { calls: [call] } } });
      }
      // Do not let further dialogue repair a rejected operation.
      if (requests > 1) return Response.json({ error: "No further fixture responses." }, { status: 400 });
      if (openAi) return openAiReply({ choice: response });
      return Response.json({ done: true, message: { content: JSON.stringify(response) } });
    });
    vi.stubGlobal("fetch", fetcher);
    const [runs, runtime, supervisor, bindings, vdtRoute, byok] = await Promise.all([
      import("./route"), import("./runtime"), import("./supervisor-runtime"), import("./local-model-bindings"),
      import("../../vdt/vdts/[vdtId]/route"), import("./byok-bindings")
    ]);
    const catalogHash = supervisor.currentModelAgentToolCatalogHash();
    const local = openAi ? undefined : bindings.createLocalModelAgentBinding("ollama", modelId, catalogHash, false);
    const dispose = local && runtime.agentExecutionBindingRegistry.register(local);
    const sessions = byok.openAiSessionBindings(runtime.agentExecutionBindingRegistry);
    const offers: string[] = [];
    const execution = () => {
      if (local) return { executionBindingId: local.bindingId };
      // The stale client needs a fresh one-use offer to reach the revision check.
      const offer = sessions.admit({ model: modelId, apiKey: fakeApiKey }, catalogHash);
      offers.push(offer.bindingId);
      expect(offer.bindingId).toMatch(/^openai_byok_session_/u);
      return { executionBindingId: offer.bindingId, expectedExecution: {
        mode: "api_keys", profileVersion: 1, providerId: offer.backendId, modelId, modelRevision: null
      } };
    };
    const db = openVdtDatabase(process.cwd(), { dataDir });
    const projectId = "quick_project_" + id;
    const vdtId = "quick_vdt_" + id;
    let activeRun: string | undefined;
    try {
      const example = importProjectJson(readFileSync(join(process.cwd(), "examples/production-volume.json"), "utf8"));
      const old = example.graph.nodes.find(node => node.id === rate.input.nodeId)!;
      old.valueSource = { sourceTier: "user_input", note: "Nominal Rate 220 tonnes/hour" };
      old.valueStatus = "user_provided_value";
      db.createProject({ id: projectId, name: example.name });
      const storage = db.getProjectRuntimeState(projectId)!;
      db.createVdtWithInitialSnapshot({
        actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
        command: {
          schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
          expectedRuntimeGeneration: storage.runtimeGeneration, expectedGenerationVersion: storage.generationVersion,
          idempotencyKey: "open-" + id,
          vdt: { requestedVdtId: vdtId, name: example.name, rootKpi: "Production Volume",
            unit: "tonnes/month", timePeriod: "month", status: "draft", metadata: null },
          revisionIntent: { source: "user", summary: "Original baseline", validation: null, calculation: null }
        },
        project: JSON.parse(JSON.stringify(example))
      });
      const head = db.getVdtRevisionHead(vdtId)!;
      const authority = db.getProjectRuntimeState(projectId)!;
      const original = db.readVdtRevision(db.getVdtRevision(head.activeRevisionId!)!);
      expect(calculateGraph(original).rootValue).toBeCloseTo(126_720);
      const start = () => runs.POST(new Request(endpoint, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "continue_project", outcomeSelection: "automatic", ...execution(),
          workspace: { projectId, vdtId, expectedRevision: {
            expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
            expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: authority.runtimeGeneration,
            expectedGenerationVersion: authority.generationVersion
          } },
          // The canvas compares the baseline with the main scenario on open.
          input: { project: original, prompt, activeScenarioId: original.scenarios[0]!.id, selectedNodeId: original.rootNodeId },
          options: { reviewComplexChanges: true, autoApplyPatches: true, researchMode: "off" }
        })
      }));
      const started = await start();
      const body = await started.json();
      expect(started.status, JSON.stringify(body.error)).toBe(200);
      const runId: string = body.runId;
      activeRun = runId;
      await vi.waitFor(() => {
        const current = runtime.agentRuntime.store.getState(runId);
        if (!invalid) expect(current.status, JSON.stringify(current.error ?? current.retryableError)).toBe("succeeded");
        expect(supervisor.isStructuredModelAgentRunActive(runId), current.status).toBe(false);
      }, { timeout: 15_000, interval: 40 });

      expect(fetcher).toHaveBeenCalled();
      const wire = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
      expect(wire.model).toBe(modelId);
      if (batch) expect(wire.messages[0].content).toContain(`key "${verb}" and the ${edits.length} NEW numbers`);
      if (openAi) {
        const [, init] = fetcher.mock.calls[0]!;
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${fakeApiKey}`);
        expect(wire.response_format).toMatchObject({ type: "json_schema", json_schema: {
          strict: true, schema: { type: "object", additionalProperties: false, required: ["choice"],
            properties: { choice: { anyOf: expect.arrayContaining([
              expect.objectContaining({ additionalProperties: false, required: [operation] }),
              expect.objectContaining({ additionalProperties: false, required: ["defer"] })
            ]) } } }
        } });
      } else {
        expect(wire.think).toBe(false);
        expect(JSON.stringify(wire.format)).toContain(JSON.stringify(operation));
      }
      expect(JSON.parse(wire.messages.at(-1).content)).toMatchObject({
        request: prompt, ...(batch ? { inputs: edits.map(edit => edit.input) } : { input: rate.input })
      });
      expect(JSON.stringify(wire.messages)).not.toMatch(/scenario_reduce_unplanned_downtime|yield_factor|toolCatalogHash/);
      const savedRun = runtime.agentRuntime.store.reloadPersistedRun(runId);
      const reopened = await vdtRoute.GET(new Request("http://localhost:3000/api/vdt/vdts/" + vdtId), { params: Promise.resolve({ vdtId }) });
      expect(reopened.status).toBe(200);
      const stored = await reopened.json();
      if (openAi) expect(JSON.stringify([body, wire, savedRun.request, stored])).not.toContain(fakeApiKey);
      const durable = savedRun.supervisorPersistenceV2!;
      const latest = new Map(durable.toolOperationReceipts.map(receipt => [receipt.externalCallId, receipt]));
      const results = [...latest.values()].map(({ toolName, state, resultCode }) => [toolName, state, resultCode]);
      if (invalid) {
        if (forbidden) {
          expect(results).toEqual([
            ["run.propose_outcome", "completed", "OK"],
            [forbidden.toolName, "failed", "TOOL_NOT_ALLOWED_IN_PHASE"]
          ]);
        }
        expect(savedRun.status).not.toBe("succeeded");
        expect(savedRun.mutationProposals ?? []).toHaveLength(0);
        expect(stored.head).toEqual(head);
        expect(stored.revisions).toMatchObject([{ id: head.activeRevisionId, source: "user", revisionNo: head.commitGeneration }]);
        expect(stored.activeProject).toEqual(original);
        return;
      }
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(savedRun.request).toMatchObject({ outcomeSelection: "automatic", outcome: decision, input: { prompt } });
      expect(savedRun.chatMessages.filter(message => message.kind === "instruction")).toMatchObject([{ role: "user", text: prompt }]);
      expect(savedRun.mutationProposals).toMatchObject([{
        status: "applied", source: "agent", changeSet: { updates: edits.map(({ input, value }) => ({
          nodeId: input.nodeId, patch: { baselineValue: value, valueSource: { sourceTier: "user_input" } }
        })) }
      }]);
      expect(results).toEqual([
        ["run.propose_outcome", "completed", "OK"],
        [batch ? "vdt.update_input_values_batch" : "vdt.update_node", "completed", "OK"],
        ["run.request_finish", "completed", "FINISH_VERIFIED"]
      ]);
      expect(durable.finishReceipt).toMatchObject({ outcome: decision, policyVersion: "workspace-v1" });
      expect(savedRun.finishOutcome).toMatchObject({ outcome: decision, state: "final_persisted" });
      for (const { input, value } of edits) expect(savedRun.finalReport).toContain(`${input.current} → ${value}`);
      if (decision === "calculated_baseline") {
        expect(durable.finishReceipt?.rootValue).toBeCloseTo(rootValue);
        expect(savedRun.finalReport?.replace(/[\s,]/gu, "")).toContain(String(rootValue));
      } else {
        expect(durable.finishReceipt?.rootValue).toBeUndefined();
      }

      expect(stored.revisions).toMatchObject([
        { id: head.activeRevisionId, source: "user", revisionNo: head.commitGeneration },
        { id: stored.head.activeRevisionId, source: "agent", parentRevisionId: head.activeRevisionId, revisionNo: head.commitGeneration + 1 }
      ]);
      expect(stored.head.commitGeneration).toBe(head.commitGeneration + 1);
      const active: VdtProject = stored.activeProject;
      for (const { input, value } of edits) {
        const node = active.graph.nodes.find(item => item.id === input.nodeId)!;
        expect(node).toMatchObject({
          baselineValue: value, value, unit: input.unit, valueStatus: "user_provided_value",
          valueSource: { sourceTier: "user_input", note: expect.stringContaining(String(value)) }
        });
        expect(prompt).toContain(node.valueSource!.note);
        if (!batch) expect(node.valueSource!.note).toBe(decision === "structural_model" ? prompt : "на 240 тонн в час");
      }
      const untouched = (project: VdtProject) => project.graph.nodes.filter(node => !edits.some(edit => node.id === edit.input.nodeId));
      expect(untouched(active)).toEqual(untouched(original));
      expect(active.graph.edges).toEqual(original.graph.edges);
      expect(active.scenarios).toEqual(original.scenarios);
      expect(active.versions).toEqual([]);
      expect(calculateGraph(active).rootValue).toBeCloseTo(rootValue);
      // A second client still pointing at 220 cannot repeat the operation
      // or spend a second inference after this workspace has moved on.
      const stale = await start();
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ error: { code: "REVISION_CONFLICT" } });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(db.getVdtRevisionHead(vdtId)?.activeRevisionId).toBe(stored.head.activeRevisionId);
    } finally {
      try {
        if (activeRun && supervisor.isStructuredModelAgentRunActive(activeRun)) {
          await supervisor.cancelStructuredModelAgentRun(activeRun, true);
        }
      } finally {
        dispose?.();
        for (const offer of offers) sessions.consume(offer);
        db.close();
        vi.unstubAllGlobals();
      }
    }
  });
});
