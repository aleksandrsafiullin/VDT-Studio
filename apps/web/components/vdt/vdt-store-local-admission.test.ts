import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_EXECUTION_SETTINGS } from "@/lib/execution-mode-catalog";
import { selectExecutionCategory } from "@/lib/execution-category";
import { expectedStartRunId } from "@/lib/agent-start-ticket";
import { useVdtStudioStore as store } from "./vdt-store";

const admissionUrl = "/api/agent/bindings/provider";
const runsUrl = "/api/agent/runs";
const settings = {
  ...selectExecutionCategory(DEFAULT_EXECUTION_SETTINGS, "local_models"),
  localModel: "selected", modelReasoningBySource: {}
};
const revision = `sha256:${"b".repeat(64)}`;
function grant(modelId = "selected", verified = true) {
  return {
    bindingId: `local_model_ollama_${modelId}`, executionProfile: "model_agent", backendId: "ollama", modelId,
    admission: { mode: verified ? "local" : "legacy", providerId: "ollama", profileVersion: 1, modelId, modelRevision: verified ? revision : null }
  };
}

beforeEach(() => {
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  store.setState({ ...store.getInitialState(), executionSettings: settings }, true);
});
afterEach(() => {
  store.getState().startNewAgentChat();
  store.setState(store.getInitialState(), true);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const entry of performance.getEntriesByType("mark")) {
    if (entry.name.startsWith("vdt.agent.")) performance.clearMarks(entry.name);
  }
});

it.each([true, false])("needs one fresh Ollama admission per start and no discovery GET (verified: %s)", async verified => {
  const binding = grant("selected", verified);
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === admissionUrl) return Response.json({ ok: true, binding });
    const runId = await expectedStartRunId(new Headers(init?.headers).get("x-vdt-start-id")!);
    return Response.json({ ok: true, runId, snapshot: {
      runId, status: "succeeded", phase: "reporting", request: JSON.parse(String(init?.body)),
      events: [], chatMessages: [], selectedSkills: [], createdAt: "2026-12-13T11:00:00Z", updatedAt: "2026-12-13T11:00:00Z"
    } });
  });
  vi.stubGlobal("fetch", fetcher);
  await expect(store.getState().startAgentRun("Change one input")).resolves.toBe(true);
  expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[admissionUrl, "POST"], [runsUrl, "POST"]]);
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({
    operation: "admit", selectLocalBinding: true, providerId: "local_runner", providerConfig: { backendId: "ollama", model: "selected" }
  });
  const posted = JSON.parse(String(fetcher.mock.calls[1]![1]?.body));
  expect(posted).toMatchObject({ executionBindingId: binding.bindingId, expectedExecution: binding.admission });
  expect(posted).not.toHaveProperty("providerConfig");
  expect(performance.getEntriesByType("mark").filter(mark => mark.name.startsWith("vdt.agent.")).map(mark => mark.name)).toEqual([
    "vdt.agent.submit", "vdt.agent.admission-request", "vdt.agent.admission-response",
    "vdt.agent.start-post", "vdt.agent.start-response"
  ]);
  fetcher.mockResolvedValueOnce(Response.json({ ok: false, error: "Access revoked." }, { status: 409 }));
  await expect(store.getState().startAgentRun("Next edit")).resolves.toBe(false);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([admissionUrl, runsUrl, admissionUrl]);
  expect(store.getState().agentError).toBe("Access revoked.");
});

it.each(["stop", "model"] as const)("ignores the late local grant after %s and rechecks the next selected model", async change => {
  let reply!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { reply = resolve; });
  const fetcher = vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValueOnce(Response.json({ ok: true, binding: grant("replacement") }))
    .mockResolvedValueOnce(Response.json({ ok: false, error: "Rejected at start." }, { status: 409 }));
  vi.stubGlobal("fetch", fetcher);
  const first = store.getState().startAgentRun("First request");
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([admissionUrl]);
  if (change === "stop") {
    store.getState().cancelGenerate();
    expect(fetcher.mock.calls[0]![1].signal.aborted).toBe(true);
  }
  store.setState({ executionSettings: { ...settings, localModel: "replacement" } });
  const retry = change === "stop" ? store.getState().startAgentRun("Try again") : undefined;
  reply(Response.json({ ok: true, binding: grant() }));
  await expect(first).resolves.toBe(false);
  await expect(retry ?? store.getState().startAgentRun("Try again")).resolves.toBe(false);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([admissionUrl, admissionUrl, runsUrl]);
  expect(JSON.parse(fetcher.mock.calls[2]![1].body)).toMatchObject({
    executionBindingId: grant("replacement").bindingId, expectedExecution: grant("replacement").admission
  });
  expect(store.getState().agentError).toBe("Rejected at start.");
});

it.each([
  { ...grant(), admission: undefined },
  { ...grant(), admission: { ...grant().admission, modelRevision: null } },
  { ...grant(), modelReasoning: false },
  { ...grant(), admission: { ...grant().admission, mode: "api_keys" } },
  grant("wrong-model")
])("rejects a mismatched local admission before sending the prompt (%#)", async binding => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, binding }));
  vi.stubGlobal("fetch", fetcher);
  await expect(store.getState().startAgentRun("Do not send")).resolves.toBe(false);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([admissionUrl]);
  expect(store.getState().agentStartPending).toBeUndefined();
});
