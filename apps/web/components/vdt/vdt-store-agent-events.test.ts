import { afterEach, expect, it, vi } from "vitest";
import type { VdtAgentRunSnapshot } from "@/lib/agent-client";
import { useVdtStudioStore as store } from "./vdt-store";

const runId = "verified-run";
const timestamp = "2026-11-11T12:00:00.000Z";
const running: VdtAgentRunSnapshot = {
  runId, status: "running", phase: "building_graph",
  request: { mode: "continue_project", input: { rootKpi: "Выручка" }, providerId: "openai_compatible" },
  createdAt: timestamp, updatedAt: timestamp, selectedSkills: [], events: [], chatMessages: [],
  publicStatus: { phase: "building_draft", message: "Building the draft.", updatedAt: timestamp },
  visibleContext: { threadId: runId, visibleTitle: "Выручка", brief: { rootKpi: "Выручка" }, visibleMessages: [] }
};

afterEach(() => {
  store.getState().startNewAgentChat();
  vi.unstubAllGlobals();
});

it.each(["history", "resume", "rejected"] as const)("ignores a late %s read when another chat is live", async mode => {
  let resolveOld!: (response: Response) => void;
  const oldRead = new Promise<Response>(resolve => { resolveOld = resolve; });
  const current = { ...running, runId: "other-run" };
  const fetcher = vi.fn().mockReturnValueOnce(oldRead)
    .mockResolvedValueOnce(Response.json({ ok: true, snapshot: { ...current, status: "succeeded" } }));
  vi.stubGlobal("fetch", fetcher);
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", function TestEventSource() { return source; });

  store.getState().applyAgentGraphPatch(running);
  if (mode === "resume") {
    void store.getState().resumePersistedAgentRun();
  } else {
    store.getState().startNewAgentChat();
    expect(store.getState().openAgentChat(runId)).toBe(true);
  }
  expect(fetcher).toHaveBeenCalledOnce();
  store.getState().startNewAgentChat();
  store.getState().applyAgentGraphPatch(current);
  store.getState().connectAgentEvents(current.runId);
  source.dispatchEvent(new Event("open"));
  resolveOld(mode === "rejected" ? Response.json({ ok: false }, { status: 404 }) : Response.json({ ok: true, snapshot: running }));
  await new Promise(resolve => setImmediate(resolve));
  expect(source.close).not.toHaveBeenCalled();
  expect(store.getState()).toMatchObject({ activeAgentRunId: current.runId, agentConnectionStatus: "connected", isGenerating: true });
  expect(store.getState().aiError).toBeUndefined();
  source.dispatchEvent(new MessageEvent("agent_event", { data: JSON.stringify({
    schemaVersion: 2, runId: current.runId, type: "runtime_status", seq: 1, payload: { code: "RUN_SUCCEEDED", state: "succeeded" }
  }) }));
  await vi.waitFor(() => expect(store.getState().generateActivity).toMatchObject({ runId: current.runId, status: "ready" }));
});

it("does not replace a second open of the same chat with the first open's late response", async () => {
  let resolveOld!: (response: Response) => void;
  const oldRead = new Promise<Response>(resolve => { resolveOld = resolve; });
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(oldRead)
    .mockResolvedValueOnce(Response.json({ ok: true, snapshot: running })));
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", function TestEventSource() { return source; });
  store.getState().applyAgentGraphPatch(running);
  store.getState().startNewAgentChat();
  expect(store.getState().openAgentChat(runId)).toBe(true);
  expect(store.getState().openAgentChat(runId)).toBe(true);
  await new Promise(resolve => setImmediate(resolve));
  source.dispatchEvent(new Event("open"));
  expect(store.getState().agentConnectionStatus).toBe("connected");
  resolveOld(Response.json({ ok: true, snapshot: running }));
  await new Promise(resolve => setImmediate(resolve));
  expect(source.close).not.toHaveBeenCalled();
  expect(store.getState().agentConnectionStatus).toBe("connected");
});

it.each([true, false])("ignores a late manual edit response after New chat (success: %s)", async ok => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(pending));
  store.getState().applyAgentGraphPatch(running);
  const sent = store.getState().sendManualProjectChange({ kind: "node_position_updated", nodeId: "sales", summary: "Moved a KPI" });
  store.getState().startNewAgentChat();
  finish(ok ? Response.json({ ok: true, snapshot: running }) : Response.json({ ok: false }, { status: 500 }));
  await sent;
  expect(store.getState().agentRun).toBeUndefined();
  expect(store.getState().agentError).toBeUndefined();
});

it("recovers a missed completion when live updates reconnect", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, snapshot: { ...running, status: "succeeded" } }));
  vi.stubGlobal("fetch", fetcher);
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", function TestEventSource() { return source; });
  store.getState().applyAgentGraphPatch(running);
  store.getState().connectAgentEvents(runId);
  source.dispatchEvent(new Event("open"));
  expect(fetcher).not.toHaveBeenCalled();
  source.dispatchEvent(new Event("error"));
  expect(store.getState().aiError).toContain("interrupted");
  source.dispatchEvent(new Event("open"));
  await vi.waitFor(() => expect(store.getState().generateActivity?.status).toBe("ready"));
  expect(store.getState().aiError).toBeUndefined();
});

it("refreshes the visible final after a Supervisor completion arrives during an earlier snapshot read", async () => {
  const finalText = "Итог расчёта «Выручка» — 4 900 USD.";
  const completed: VdtAgentRunSnapshot = {
    ...running, status: "succeeded", phase: "reporting",
    finalReport: finalText,
    chatMessages: [{
      id: "verified-result", runId, createdAt: timestamp, role: "assistant", kind: "final_report", text: finalText
    }]
  };
  let resolveProgress!: (response: Response) => void;
  const progressRead = new Promise<Response>((resolve) => { resolveProgress = resolve; });
  const fetcher = vi.fn()
    .mockReturnValueOnce(progressRead)
    .mockResolvedValueOnce(Response.json({ ok: true, snapshot: completed }));
  vi.stubGlobal("fetch", fetcher);
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", function TestEventSource() { return source; });
  const send = (type: string, seq: number, payload: object) => source.dispatchEvent(
    new MessageEvent("agent_event", { data: JSON.stringify({ schemaVersion: 2, runId, type, seq, payload }) })
  );

  store.getState().applyAgentGraphPatch(running);
  store.getState().connectAgentEvents(runId);
  send("tool_result", 1, { toolName: "run.request_finish", status: "succeeded" });
  expect(fetcher).toHaveBeenCalledOnce();
  send("final", 2, { text: finalText });
  send("runtime_status", 3, { code: "RUN_SUCCEEDED", state: "succeeded" });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(store.getState().generateActivity?.finalReport).toBeUndefined();

  resolveProgress(Response.json({ ok: true, snapshot: running }));
  await vi.waitFor(() => expect(store.getState().generateActivity).toMatchObject({
    status: "ready", finalReport: finalText, agentChatMessages: completed.chatMessages
  }));
  expect(fetcher.mock.calls).toHaveLength(2);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    `/api/agent/runs/${runId}`,
    `/api/agent/runs/${runId}`
  ]);
});
