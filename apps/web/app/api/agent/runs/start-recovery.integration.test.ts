import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createStartTicket, expectedStartRunId } from "@/lib/agent-start-ticket";

it.each(["supervisor", "compatibility"])("admits a %s start once, recovers it after a fresh SQLite runtime, and refuses a different request", async kind => {
  vi.resetModules();
  const data = await mkdtemp(join(tmpdir(), "vdt-start-recovery-"));
  vi.stubEnv("VDT_DATA_DIR", data);
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false");
  vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "false");
  vi.stubEnv("VDT_CURSOR_SESSION_CANARY_ENABLED", "false");
  vi.stubEnv("VDT_AGENT_LEGACY_COMPATIBILITY_ENABLED", "true");
  vi.stubGlobal("__vdtAgentRuntime", undefined);
  vi.stubGlobal("__vdtAgentExecutionBindingRegistry", undefined);
  try {
    const route = await import("./route");
    const { agentRuntime } = await import("./runtime");
    const url = "http://localhost/api/agent/runs";
    const binding = kind === "supervisor" ? { executionBindingId: "model_agent_default" } : { providerId: "mock" };
    const body = JSON.stringify({ mode: "generate_vdt", input: { rootKpi: "Output" }, ...binding });
    const ticket = await createStartTicket(body);
    const headers = { "x-vdt-start-id": ticket.id, "content-type": "application/json" };
    const post = (payload = body) => new Request(url, { method: "POST", headers, body: payload });
    const lookup = (hash = ticket.hash) => new Request(url, { headers: { ...headers, "x-vdt-start-hash": hash } });
    const create = vi.spyOn(agentRuntime.store, "createRun");
    const [accepted, duplicate, recovered] = await Promise.all([route.POST(post()), route.POST(post()), route.GET(lookup())]);
    const first = await accepted.json();
    expect(first).toMatchObject({ ok: true, runId: await expectedStartRunId(ticket.id) });
    expect(create).toHaveBeenCalledOnce();
    for (const response of [duplicate, recovered]) {
      const receipt = await response.json();
      expect(receipt).toMatchObject({ ok: true, runId: first.runId, snapshot: { runId: first.runId } });
      expect(JSON.stringify(receipt)).not.toContain(ticket.hash);
      expect(JSON.stringify(receipt)).not.toContain(ticket.id);
    }
    const cancel = await import("./[runId]/cancel/route");
    const stopped = await cancel.POST(post(JSON.stringify({ awaitTerminal: true })), { params: Promise.resolve({ runId: first.runId }) });
    expect(await stopped.json()).toMatchObject(kind === "supervisor" ? { ok: true, terminalCleanupConfirmed: true } : { ok: true });
    const { openAgentRunPersistenceDatabase } = await import("./persistence");
    const db = openAgentRunPersistenceDatabase(process.cwd());
    try {
      const saved = db.getAgentRun(first.runId)!;
      expect(saved.internalState).toMatchObject({ startRequestHash: ticket.hash });
      expect(JSON.stringify(saved)).not.toContain(ticket.id);
      expect(JSON.stringify(saved.publicSnapshot)).not.toContain(ticket.hash);
    } finally { db.close(); }

    vi.resetModules();
    vi.stubGlobal("__vdtAgentRuntime", undefined);
    const reopened = await import("./route");
    const fresh = (await import("./runtime")).agentRuntime.store;
    expect(fresh).not.toBe(agentRuntime.store);
    const restart = vi.spyOn(fresh, "createRun");
    expect(await (await reopened.GET(lookup())).json()).toMatchObject({ ok: true, runId: first.runId });
    expect(await (await reopened.POST(post())).json()).toMatchObject({ ok: true, runId: first.runId });
    expect((await reopened.POST(post(body.replace("Output", "Revenue")))).status).toBe(409);
    expect((await reopened.GET(lookup("0".repeat(64)))).status).toBe(409);
    expect((await reopened.GET(new Request(url, { headers: { "x-vdt-start-id": first.runId } }))).status).toBe(400);
    expect(restart).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(data, { force: true, recursive: true });
  }
}, 30_000);
