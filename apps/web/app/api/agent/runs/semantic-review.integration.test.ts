import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openVdtDatabase } from "@vdt-studio/storage";
import { calculateGraph, importProjectJson } from "@vdt-studio/vdt-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createStorageWriteActor } from "../../vdt/storage-write-adapter";

const prompt = "По Nominal Rate давай возьмём 240 вместо 220";
const privateState = "Executor-only explanation for the proposed edit.";
const correction = "Лишнее изменение Planned Downtime. Верните исходное значение.";
const apiKey = "semantic-review-fixture-no-real-credential";
const model = "semantic-review-fixture";

function reply(content: unknown) {
  return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
}

describe("Independent review of a free-form edit through the OpenAI runs endpoint", { timeout: 60_000 }, () => {
  let dataDir: string;
  beforeAll(() => {
    dataDir = mkdtempSync(join(tmpdir(), "vdt-semantic-review-"));
    vi.resetModules();
    vi.stubEnv("VDT_APP_MODE", "development_web");
    vi.stubEnv("VDT_DATA_DIR", dataDir);
    vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false");
    vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "false");
    vi.stubEnv("VDT_CURSOR_SESSION_CANARY_ENABLED", "false");
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it.each(["pass", "revise", "unavailable", "corrected"])("checks the draft before publishing any revision (%s)", async scenario => {
    const projectId = "review_project_" + scenario;
    const vdtId = "review_vdt_" + scenario;
    const db = openVdtDatabase(process.cwd(), { dataDir });
    const corrected = scenario === "corrected";
    const downtime = (baselineValue: number) => ({ toolName: "vdt.update_node", args: {
      nodeId: "planned_downtime", patch: { baselineValue }
    } });
    const steps = [
      { toolName: "run.propose_outcome", args: { outcome: "structural_model", evidenceQuote: prompt,
        artifact: null, confirmSkillMethod: false } },
      { toolName: "vdt.update_node", args: { nodeId: "nominal_rate", patch: {
        baselineValue: 240, valueSource: { sourceTier: "user_input", note: "возьмём 240" }
      } } },
      ...(corrected ? [downtime(30)] : []),
      { toolName: "run.request_finish", args: {} },
      ...(corrected ? [downtime(40), { toolName: "run.request_finish", args: {} }] : [])
    ];
    const reviews: { request: string; revisionIds: string[] }[] = [];
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url) !== "https://api.openai.com/v1/chat/completions") throw new Error("Unexpected fixture endpoint");
      const request = String(init?.body);
      const body = JSON.parse(request);
      const schema = body.response_format.json_schema?.schema;
      if (!schema) return Response.json({ error: "No further fixture edits." }, { status: 400 });
      if (schema.properties.verdict) {
        reviews.push({ request, revisionIds: db.listVdtRevisions(vdtId).map(r => r.id) });
        if (scenario === "unavailable") throw new TypeError("Fixture reviewer offline");
        if (corrected && reviews.length === 1) return reply({ verdict: "revise", issue: correction });
        const verdict = corrected ? "pass" : scenario;
        return reply({ verdict, issue: verdict === "pass" ? "" : "Проверьте значение Nominal Rate." });
      }
      const turnId = schema.properties.turnId.const;
      const next = steps.shift();
      if (next) {
        const { toolName, args } = next;
        const choices = toolName === "vdt.update_node" ? schema.$defs.toolCall : schema.$defs.controlCall;
        const encoded = choices.anyOf.some(({ properties }: { properties: { toolName: { enum?: string[] } } }) =>
          properties.toolName.enum?.includes(toolName));
        const call = encoded ? { toolName, argsJson: JSON.stringify(args) } : next;
        return reply({ turnId, sessionState: privateState, assistantMessage: null,
          action: { type: "action_batch", batch: { calls: [call] } } });
      }
      // Only finish a verified draft. A rejected or interrupted review gets
      // no further executor edits unless the fixture explicitly corrects it.
      const finishReceiptId = schema.properties.action.anyOf[0]?.properties.finishReceiptId?.const;
      if (!finishReceiptId) return Response.json({ error: "No further fixture edits." }, { status: 400 });
      return reply({ turnId, sessionState: privateState, assistantMessage: null, action: {
        type: "final", messageId: "final", finishReceiptId, text: "Новое значение Nominal Rate — 240 тонн в час."
      } });
    });
    vi.stubGlobal("fetch", fetcher);
    const [runs, runtime, supervisor, byok] = await Promise.all([
      import("./route"), import("./runtime"), import("./supervisor-runtime"), import("./byok-bindings")
    ]);
    const sessions = byok.openAiSessionBindings(runtime.agentExecutionBindingRegistry);
    const offer = sessions.admit({ model, apiKey }, supervisor.currentModelAgentToolCatalogHash());
    let runId: string | undefined;
    try {
      const example = importProjectJson(readFileSync(join(process.cwd(), "examples/production-volume.json"), "utf8"));
      if (corrected) {
        const prior = example.graph.nodes.find(node => node.id === "planned_downtime")!;
        prior.status = "edited";
        prior.value = prior.baselineValue!;
      }
      db.createProject({ id: projectId, name: example.name });
      const storage = db.getProjectRuntimeState(projectId)!;
      db.createVdtWithInitialSnapshot({
        actor: createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } }),
        command: {
          schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
          expectedRuntimeGeneration: storage.runtimeGeneration, expectedGenerationVersion: storage.generationVersion,
          idempotencyKey: "open-" + scenario,
          vdt: { requestedVdtId: vdtId, name: example.name, rootKpi: "Production Volume",
            unit: "tonnes/month", timePeriod: "month", status: "draft", metadata: null },
          revisionIntent: { source: "user", summary: "Original baseline", validation: null, calculation: null }
        },
        project: JSON.parse(JSON.stringify(example))
      });
      const head = db.getVdtRevisionHead(vdtId)!;
      const authority = db.getProjectRuntimeState(projectId)!;
      const original = db.readVdtRevision(db.getVdtRevision(head.activeRevisionId!)!);
      const start = await runs.POST(new Request("http://localhost:3000/api/agent/runs", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "continue_project", outcomeSelection: "automatic", executionBindingId: offer.bindingId,
          expectedExecution: { mode: "api_keys", profileVersion: 1, providerId: offer.backendId, modelId: model, modelRevision: null },
          workspace: { projectId, vdtId, expectedRevision: {
            expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
            expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: authority.runtimeGeneration,
            expectedGenerationVersion: authority.generationVersion
          } },
          input: { project: original, prompt, selectedNodeId: original.rootNodeId },
          options: { reviewComplexChanges: true, autoApplyPatches: true, researchMode: "off" }
        })
      }));
      const body = await start.json();
      expect(start.status, JSON.stringify(body.error)).toBe(200);
      runId = body.runId;
      await vi.waitFor(() => expect(supervisor.isStructuredModelAgentRunActive(runId!)).toBe(false),
        { timeout: 15_000, interval: 40 });
      const saved = runtime.agentRuntime.store.reloadPersistedRun(runId!);
      const receipts = saved.supervisorPersistenceV2!.toolOperationReceipts;
      expect(reviews, JSON.stringify([saved.error, receipts.map(r => [r.toolName, r.resultCode])])).toHaveLength(corrected ? 2 : 1);
      const packets = reviews.map(review => {
        expect(review.revisionIds).toEqual([head.activeRevisionId]);
        const request = JSON.parse(review.request);
        expect(request.model).toBe(model);
        expect(request).not.toHaveProperty("tools");
        expect(review.request).not.toContain(privateState);
        expect(review.request).not.toContain(correction);
        expect(review.request).not.toContain(apiKey);
        expect(request.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
        return JSON.parse(request.messages[1].content);
      });
      if (corrected) {
        expect(receipts.some(r => r.resultCode === "SEMANTIC_REVIEW_REVISE")).toBe(true);
        expect(fetcher.mock.calls.some(([, init]) => String(init?.body).includes(correction))).toBe(true);
        expect(packets[0]).toMatchObject({
          changes: expect.arrayContaining([expect.objectContaining({ id: "planned_downtime" }),
            expect.objectContaining({ id: "nominal_rate" })]),
          before: { nodes: expect.arrayContaining([expect.objectContaining({ id: "planned_downtime", input: 40 })]) },
          after: { result: 140_544, nodes: expect.arrayContaining([
            expect.objectContaining({ id: "planned_downtime", input: 30 }), expect.objectContaining({ id: "nominal_rate", input: 240 })
          ]) }
        });
      }
      expect(packets.at(-1)).toMatchObject({
        purpose: "completed_tree", user: { prompt, instructions: [prompt] },
        changes: [{ kind: "node", action: "update", id: "nominal_rate", fields: expect.arrayContaining(["baselineValue"]) }],
        before: { result: 126_720, nodes: expect.arrayContaining([expect.objectContaining({ id: "nominal_rate", input: 220 })]) },
        after: { result: 138_240, nodes: expect.arrayContaining([expect.objectContaining({ id: "nominal_rate", input: 240 })]) }
      });
      const latest = db.getVdtRevisionHead(vdtId)!;
      const revisions = db.listVdtRevisions(vdtId);
      const active = db.readVdtRevision(db.getVdtRevision(latest.activeRevisionId!)!);
      if (scenario === "pass" || corrected) {
        expect(saved.status).toBe("succeeded");
        expect(revisions).toMatchObject([{ id: head.activeRevisionId },
          { id: latest.activeRevisionId, parentRevisionId: head.activeRevisionId, source: "agent" }]);
        expect(active.graph.nodes.find(n => n.id === "nominal_rate")?.baselineValue).toBe(240);
        expect(active.graph.nodes.find(n => n.id === "planned_downtime")?.baselineValue).toBe(40);
        expect(calculateGraph(active).rootValue).toBeCloseTo(138_240);
      } else {
        expect(receipts.some(r => r.resultCode === "SEMANTIC_REVIEW_" + scenario.toUpperCase())).toBe(true);
        expect(saved.status).not.toBe("succeeded");
        expect(revisions).toHaveLength(1);
        expect(latest).toEqual(head);
        expect(active).toEqual(original);
      }
    } finally {
      try {
        if (runId && supervisor.isStructuredModelAgentRunActive(runId)) await supervisor.cancelStructuredModelAgentRun(runId, true);
      } finally {
        sessions.consume(offer.bindingId);
        db.close();
        vi.unstubAllGlobals();
      }
    }
  });
});
