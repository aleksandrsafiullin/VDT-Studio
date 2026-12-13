import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentClient } from "./agent-client";
import { expectedStartRunId } from "./agent-start-ticket";
import { clearSupportErrors, readSupportErrors } from "./support-error-events";

afterEach(() => { vi.unstubAllGlobals(); clearSupportErrors(); });

it.each(["lost", "truncated", "gateway"] as const)("reconciles a %s start response without a second POST", async failure => {
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "POST") {
      if (failure === "lost") throw new TypeError("Lost response");
      return new Response("{", { status: failure === "truncated" ? 200 : 502 });
    }
    const runId = await expectedStartRunId(new Headers(init?.headers).get("x-vdt-start-id")!);
    return Response.json({ ok: true, runId, snapshot: { runId } });
  });
  const dispatched = vi.fn();
  const response = await createAgentClient(fetcher).startRun({
    mode: "generate_vdt", input: { rootKpi: "Output" }, executionBindingId: "test_binding"
  }, dispatched);
  const [post, check] = fetcher.mock.calls;
  const ticket = dispatched.mock.calls[0]![0];
  expect(response.runId).toBe(await expectedStartRunId(ticket.id));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(post![1]?.headers).toMatchObject({ "x-vdt-start-id": ticket.id });
  expect(check).toEqual(["/api/agent/runs", expect.objectContaining({
    cache: "no-store", headers: { "x-vdt-start-id": ticket.id, "x-vdt-start-hash": ticket.hash }
  })]);
  expect(check![1]?.body).toBeUndefined();
});

it("does not attach a different run even if the lookup response is internally consistent", async () => {
  const client = createAgentClient(async () => Response.json({ ok: true, runId: "other", snapshot: { runId: "other" } }));
  await expect(client.recoverStart({ id: crypto.randomUUID(), hash: "a".repeat(64) })).rejects.toThrow("could not be confirmed");
});

it.each([true, false])("checks a consistent but foreign POST receipt against the submitted ID (owner found: %s)", async found => {
  const other = await expectedStartRunId(crypto.randomUUID());
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const id = new Headers(init?.headers).get("x-vdt-start-id")!;
    const runId = init?.method === "POST" || !found ? other : await expectedStartRunId(id);
    return Response.json({ ok: true, runId, snapshot: { runId } });
  });
  const dispatched = vi.fn();
  const response = createAgentClient(fetcher).startRun({
    mode: "generate_vdt", input: { rootKpi: "Output" }, executionBindingId: "test_binding"
  }, dispatched);
  if (found) {
    const result = await response;
    expect(result.runId).toBe(await expectedStartRunId(dispatched.mock.calls[0]![0].id));
  } else await expect(response).rejects.toThrow("could not be confirmed");
  expect(fetcher.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["POST", "GET"]);
});

it("records only a known recovery code for diagnostics while preserving the request error", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: { code: "MODEL_AGENT_OWNER_ALIVE", message: "Private owner data /Users/person/profile" } }, { status: 409 }));
  await expect(createAgentClient(fetcher).cancel("run")).rejects.toThrow("Private owner data");
  expect(readSupportErrors()).toEqual([{ code: "MODEL_AGENT_OWNER_ALIVE", at: expect.any(String) }]);
  expect(JSON.stringify(readSupportErrors())).not.toContain("/Users/person");
});

it("signals Supervisor snapshot changes and forwards legacy events directly", () => {
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal("EventSource", function TestEventSource() { return source; });
  const onSupervisorUpdate = vi.fn();
  const onEvent = vi.fn();
  const onCanonicalEvent = vi.fn();
  const unsubscribe = createAgentClient().subscribe("run", { onEvent, onCanonicalEvent, onSupervisorUpdate });
  const send = (data: object) => source.dispatchEvent(new MessageEvent("agent_event", { data: JSON.stringify(data) }));
  const legacy = { type: "assistant_message", title: "Agent message", message: "Existing chat response" };
  send(legacy);
  expect(onEvent).toHaveBeenCalledExactlyOnceWith(legacy);
  expect(onSupervisorUpdate).not.toHaveBeenCalled();

  for (const event of [
    { type: "checkpoint", payload: { reason: "finish_verified" } },
    { type: "final", payload: { text: "Verified final pending projection." } }
  ]) send({ schemaVersion: 2, ...event });
  expect(onSupervisorUpdate).not.toHaveBeenCalled();

  const visibleUpdates = [
    { type: "runtime_status", payload: { code: "SESSION_STARTED", state: "running" } },
    { type: "tool_call", payload: { toolName: "vdt.calculate" } },
    { type: "tool_result", payload: { toolName: "vdt.calculate", status: "succeeded" } },
    { type: "assistant_message", payload: { text: "Established-tree review." } },
    { type: "question", payload: { questions: [] } },
    { type: "approval_required", payload: { approvalId: "approval" } },
    { type: "warning", payload: { code: "TRANSPORT_DIAGNOSTIC" } },
    { type: "error", payload: { code: "ENGINE_STREAM_FAILED" } },
    { type: "runtime_status", payload: { code: "RUN_SUCCEEDED", state: "succeeded" } }
  ];
  for (const event of visibleUpdates) send({ schemaVersion: 2, ...event });
  expect(onSupervisorUpdate).toHaveBeenCalledTimes(visibleUpdates.length);
  expect(onEvent).toHaveBeenCalledTimes(1);
  expect(onCanonicalEvent).toHaveBeenCalledTimes(visibleUpdates.length + 2);
  unsubscribe();
  expect(source.close).toHaveBeenCalledOnce();
});

describe("selected incoming handoff cancellation receipt", () => {
  it("keeps ordinary cancel compatible and requires an explicit terminal receipt for a handoff", async () => {
    const fetcher = vi.fn(async () => Response.json({ ok: true, status: "cancelled" }));
    const client = createAgentClient(fetcher);
    await expect(client.cancel("run/id")).resolves.toBeUndefined();
    expect(fetcher.mock.calls[0]).toEqual(["/api/agent/runs/run%2Fid/cancel", expect.objectContaining({ body: "{}" })]);
    await expect(client.cancel("run/id", { awaitTerminal: true })).rejects.toThrow("cleanup is not confirmed");
    expect(fetcher.mock.calls[1]).toEqual(["/api/agent/runs/run%2Fid/cancel", expect.objectContaining({ body: '{"awaitTerminal":true}' })]);
  });
  it("admits a handoff only after the host's positive cleanup receipt", async () => {
    const fetcher = vi.fn(async () => Response.json({ ok: true, status: "cancelled", terminalCleanupConfirmed: true }));
    await expect(createAgentClient(fetcher).cancel("old", { awaitTerminal: true })).resolves.toBeUndefined();
  });
});
