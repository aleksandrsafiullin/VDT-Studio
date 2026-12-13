import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentExecutionBindingSelection } from "@/lib/agent-client";
import { expectedStartRunId } from "@/lib/agent-start-ticket";
import { useCliConnectionCheck } from "@/lib/cli-connection-state";
import { DEFAULT_EXECUTION_SETTINGS, type ExecutionSettings } from "@/lib/execution-mode-catalog";
import { CliConnection } from "./cli-connection";
import { useVdtStudioStore as store } from "./vdt-store";

const cleanups = vi.hoisted(() => [] as (() => void)[]);
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useEffect: (effect: () => (() => void) | void) => {
    const cleanup = effect();
    if (cleanup) cleanups.push(cleanup);
  }
}));

const settings: ExecutionSettings = {
  ...DEFAULT_EXECUTION_SETTINGS, executionMode: "local_cli", analyticalSourceChoice: "manual",
  selectedCliAgentId: "codex", localRunnerPresetId: "custom_cli_json", runnerProviderId: "cli_stub",
  cliModelSelection: { source: "custom", customModel: "chosen", reasoningEffort: "high" },
  apiKey: "never-transmit", localApiKey: "never-transmit-either"
};
const base = {
  bindingId: "first", executionProfile: "external_cli_agent" as const, engineId: "checkpoint", engineAdapterId: "session",
  backendId: "codex_subscription", modelId: "chosen"
};
const catalog: AgentExecutionBindingSelection = {
  schemaVersion: 1, ok: true, defaultBindingId: "first",
  bindings: [
    base, { ...base, bindingId: "second", reasoningEffort: "high" },
    { ...base, bindingId: "third", modelId: "other" },
    { ...base, bindingId: "fourth", modelId: "auto", backendId: "claude_subscription" },
    { ...base, bindingId: "fifth", backendId: "claude_subscription", reasoningEffort: "high" },
    { ...base, bindingId: "sixth", backendId: "cursor_subscription", modelId: "auto" }
  ]
};
const ready = { installed: true, executable: null, alias: null, version: "1", status: "ready" as const };
const requests = vi.fn<typeof fetch>();
const posts = () => requests.mock.calls.filter(([url]) => url === "/api/agent/bindings/warm").map(([, init]) => init!);
const bodies = () => posts().map(post => JSON.parse(String(post.body)));
const settle = () => vi.advanceTimersByTimeAsync(300);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "development_web");
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("fetch", requests.mockReset().mockImplementation(async url =>
    Response.json(url === "/api/agent/runs" ? catalog : { ok: true })));
  useCliConnectionCheck.setState({}, true);
  store.setState({
    ...store.getInitialState(), executionSettings: settings, rescanClis: vi.fn(async () => {}),
    cliDetectionAgents: [{ ...ready, id: "codex" }, { ...ready, id: "claude" }, { ...ready, id: "cursor-agent" }]
  }, true);
});

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup());
  store.getState().startNewAgentChat();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("waits for saved preferences and a live chat check, then posts only the admitted model/effort ID", async () => {
  vi.spyOn(store.persist, "hasHydrated").mockReturnValueOnce(false);
  CliConnection();
  await settle();
  expect(requests).not.toHaveBeenCalled();
  const saved = { ...settings, selectedCliAgentId: "claude" };
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ version: 2, state: { executionSettings: saved } }), setItem: vi.fn() });
  await store.persist.rehydrate();
  await vi.advanceTimersByTimeAsync(0);
  expect(useCliConnectionCheck.getState().bindings).toEqual(catalog);
  expect(posts()).toEqual([]);
  await settle();
  expect(requests.mock.calls.map(([url]) => url)).toEqual(["/api/agent/runs", "/api/agent/bindings/warm"]);
  expect(posts()[0]).toMatchObject({ method: "POST", headers: { "content-type": "application/json" } });
  expect(bodies()).toEqual([{ bindingId: "fifth" }]);
});

it("debounces composer edits, deduplicates verification and releases on leaving subscriptions", async () => {
  CliConnection();
  await settle();
  const { setCliModelForAgent, setSelectedCliAgentId, setExecutionCategory } = store.getState();
  setCliModelForAgent("codex", { source: "custom", customModel: "chosen" });
  setCliModelForAgent("codex", { source: "custom", customModel: "other" });
  await settle();
  setCliModelForAgent("codex", { source: "custom", customModel: "other" });
  await vi.advanceTimersByTimeAsync(65_000);
  window.dispatchEvent(new Event("focus"));
  await settle();
  expect(bodies()).toEqual([{ bindingId: "second" }, { bindingId: "third" }]);
  setSelectedCliAgentId("claude");
  await settle();
  setExecutionCategory("byok");
  await settle();
  expect(bodies()).toEqual([{ bindingId: "second" }, { bindingId: "third" }, { bindingId: "fourth" }, { bindingId: null }]);
});

it("does not warm a stale catalog, signed-out CLI, unsupported provider, unmatched effort or Apple preview", async () => {
  useCliConnectionCheck.setState({ catalog });
  store.setState({ cliDetectionAgents: [{ ...ready, id: "codex", status: "authentication_required" },
    { ...ready, id: "cursor-agent" }, { ...ready, id: "claude" }] });
  CliConnection();
  await settle();
  store.getState().setSelectedCliAgentId("cursor-agent");
  await settle();
  store.getState().setSelectedCliAgentId("claude");
  store.getState().setCliModelForAgent("claude", { source: "custom", customModel: "chosen", reasoningEffort: "low" });
  await settle();
  store.getState().setCliModelForAgent("claude", { source: "agent_default" });
  store.getState().setAppleNativePreviewBinding({ ...base, backendId: "apple_foundation_models", executionProfile: "model_agent" });
  await settle();
  expect(posts()).toEqual([]);
  store.getState().setAppleNativePreviewBinding();
  await settle();
  expect(bodies()).toEqual([{ bindingId: "fourth" }]);
});

it("keeps chat ready and sends only the latest change behind a stalled or failed warmup", async () => {
  let reject!: (error: Error) => void;
  requests.mockResolvedValueOnce(Response.json(catalog))
    .mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  CliConnection();
  await settle();
  store.getState().setCliModelForAgent("codex", { source: "custom", customModel: "chosen" });
  await settle();
  store.getState().setCliModelForAgent("codex", { source: "custom", customModel: "other" });
  await settle();
  expect(useCliConnectionCheck.getState().bindings).toEqual(catalog);
  expect(bodies()).toEqual([{ bindingId: "second" }]);
  reject(new Error("Unavailable"));
  await settle();
  expect(bodies()).toEqual([{ bindingId: "second" }, { bindingId: "third" }]);
  expect(useCliConnectionCheck.getState().failed).toBeUndefined();
});

it("sends an ordinary chat on the same binding without waiting for the warmup", async () => {
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
  let finish!: (response: Response) => void;
  requests.mockImplementation(async (url, init) => {
    if (url === "/api/agent/bindings/warm") {
      if (init?.keepalive) return Response.json({ ok: true });
      return new Promise(resolve => { finish = resolve; });
    }
    if (init?.method !== "POST") return Response.json(catalog);
    const runId = await expectedStartRunId(new Headers(init.headers).get("x-vdt-start-id")!);
    return Response.json({ ok: true, runId, snapshot: {
      runId, status: "succeeded", phase: "reporting", request: JSON.parse(String(init.body)),
      events: [], chatMessages: [], selectedSkills: [], createdAt: "2026-12-13T11:00:00Z", updatedAt: "2026-12-13T11:00:00Z"
    } });
  });
  CliConnection();
  await settle();
  await expect(store.getState().startAgentRun("Change the current value")).resolves.toBe(true);
  expect(bodies()).toEqual([{ bindingId: "second" }]);
  const run = requests.mock.calls.find(([url, init]) => url === "/api/agent/runs" && init?.method === "POST");
  expect(JSON.parse(String(run?.[1]?.body))).toMatchObject({ executionBindingId: "second" });
  finish(Response.json({ ok: false }, { status: 409 }));
  await settle();
  expect(store.getState().agentError).toBeUndefined();
});

it("cancels a queued start on sign-out and never uses the cached model list for warming", async () => {
  CliConnection();
  await vi.advanceTimersByTimeAsync(50);
  expect(useCliConnectionCheck.getState().catalog).toEqual(catalog);
  store.setState({ cliDetectionAgents: [{ ...ready, id: "codex", status: "authentication_required" }] });
  await settle();
  expect(posts()).toEqual([]);
});

it("releases on pagehide, ignores hidden changes and verifies the current selection on back-forward restore", async () => {
  let finish!: (response: Response) => void;
  requests.mockResolvedValueOnce(Response.json(catalog))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  CliConnection();
  await settle();
  window.dispatchEvent(new Event("pagehide"));
  expect(posts()[0]?.signal?.aborted).toBe(true);
  expect(posts().at(-1)?.keepalive).toBe(true);
  store.getState().setSelectedCliAgentId("claude");
  await settle();
  expect(bodies()).toEqual([{ bindingId: "second" }, { bindingId: null }]);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  finish(Response.json({ ok: true }));
  await settle();
  expect(store.getState().rescanClis).toHaveBeenLastCalledWith("claude");
  expect(bodies().at(-1)).toEqual({ bindingId: "fourth" });
});

it("never invents a binding when the host does not expose the session canary", async () => {
  vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "desktop");
  useCliConnectionCheck.setState({ catalog });
  requests.mockResolvedValueOnce(Response.json({ ...catalog, bindings: [] }));
  CliConnection();
  await settle();
  expect(requests.mock.calls.map(([url]) => url)).toEqual(["/api/agent/runs"]);
});

it("stays inactive on the hosted site", async () => {
  vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "hosted_web");
  CliConnection();
  await settle();
  expect(requests).not.toHaveBeenCalled();
});
