import { afterEach, describe, expect, it, vi } from "vitest";
import { agentRuntime, createAgentSupervisorReadPersistence } from "../runtime";
import { GET } from "./route";

afterEach(() => vi.restoreAllMocks());

function readRun(runId: string) {
  return GET(new Request(`http://localhost/api/agent/runs/${runId}`), { params: Promise.resolve({ runId }) });
}

describe("GET /api/agent/runs/[runId]", () => {
  it("consults durable authority exactly once per snapshot and does not reuse it across requests", async () => {
    const { runId } = agentRuntime.store.createRun({
      mode: "generate_vdt", input: { rootKpi: "Revenue" }, providerId: "model_agent",
      workspace: { projectId: "reader_test" }
    });
    const authority = createAgentSupervisorReadPersistence(agentRuntime.store);
    const hash = `sha256:${"a".repeat(64)}` as const;
    await authority.createBinding({
      schemaVersion: 2, runId, projectId: "reader_test", bindingId: `binding_${runId}`,
      executionProfile: "model_agent", engineId: "in-product-model-agent", engineAdapterId: "test",
      backendId: "openai_compatible", modelId: "test", protocolVersion: "structured-turn-v1",
      cliVersion: null, toolIsolation: "permission_only", qualificationStatus: "unverified",
      capabilityEvidenceHash: null, settingsHash: hash, capabilityProfileHash: hash, toolCatalogHash: hash,
      externalSessionId: null, sessionEpoch: 1, boundAt: "2026-12-12T09:00:00.000Z"
    });
    const load = vi.spyOn(authority, "load");
    const first = await readRun(runId);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ snapshot: { runId, status: "recovery_required" } });
    expect(load).toHaveBeenCalledTimes(1);
    load.mockRejectedValueOnce(new Error("storage unavailable"));
    expect((await readRun(runId)).status).toBe(500);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("still returns a regular snapshot for runs without a Supervisor binding", async () => {
    const { runId } = agentRuntime.store.createRun({
      mode: "generate_vdt", input: { rootKpi: "Revenue" }, providerId: "mock"
    });
    const result = await readRun(runId);
    expect(result.status).toBe(200);
    const { snapshot } = await result.json();
    expect(snapshot.runId).toBe(runId);
    expect(snapshot.executionSummary).toBeUndefined();
    expect(snapshot.status).not.toBe("recovery_required");
  });
});
