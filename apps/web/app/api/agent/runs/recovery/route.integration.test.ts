import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { AgentRunStore, type VdtAgentStartRequest } from "@vdt-studio/vdt-agent-runtime";
import { productionVolumeProject } from "@vdt-studio/vdt-core";
import { openVdtDatabase } from "@vdt-studio/storage";
import { afterEach, expect, it, vi } from "vitest";
import { createStartTicket, expectedStartRunId } from "@/lib/agent-start-ticket";
import { createStorageWriteActor } from "../../../vdt/storage-write-adapter";
import { createSqliteAgentRunPersistence } from "../persistence";

const tree = { projectId: "restart_project", vdtId: "restart_tree" };
const chat = { ...tree, conversationId: "restart_chat" };
const origin = "http://localhost";
const headers = { "content-type": "application/json", origin };
const url = origin + "/api/agent/runs/recovery";
const request = (query: object, originOverride = origin) => new Request(url, {
  method: "POST", headers: { ...headers, origin: originOverride }, body: JSON.stringify(query)
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("locates two identical requests without browser storage and never takes control of the other window", async () => {
  vi.resetModules();
  const dataDir = mkdtempSync(resolve(tmpdir(), "vdt-start-history-"));
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false");
  vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "false");
  vi.stubEnv("VDT_CURSOR_SESSION_CANARY_ENABLED", "false");
  vi.stubGlobal("__vdtAgentRuntime", undefined);
  vi.stubGlobal("__vdtAgentExecutionBindingRegistry", undefined);
  const { projectId, vdtId, conversationId } = chat;
  const db = openVdtDatabase(process.cwd(), { dataDir });
  try {
    const project = structuredClone(productionVolumeProject);
    db.createProject({ id: projectId, name: project.name });
    const runtime = db.getProjectRuntimeState(projectId)!;
    db.createVdtWithInitialSnapshot({
      actor: createStorageWriteActor(projectId),
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration, expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: "open-restart-fixture",
        vdt: { requestedVdtId: vdtId, name: project.name, rootKpi: "Production Volume",
          unit: "tonnes/month", timePeriod: "month", status: "draft", metadata: null },
        revisionIntent: { source: "user", summary: null, validation: null, calculation: null }
      }, project
    });
    db.createConversation({ id: conversationId, projectId, vdtId });
    db.createConversation({ id: "another_chat", projectId, vdtId });
    const head = db.getVdtRevisionHead(vdtId)!;
    const runs = new AgentRunStore({ persistence: createSqliteAgentRunPersistence(db) });
    const start = async () => {
      const input: VdtAgentStartRequest = {
        providerId: "mock", conversationId, mode: "continue_project",
        workspace: { ...tree, expectedRevision: {
          expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
          expectedCommitGeneration: head.commitGeneration, expectedRuntimeGeneration: runtime.runtimeGeneration,
          expectedGenerationVersion: runtime.generationVersion
        } }, input: { project, prompt: "Private instruction" }
      };
      const ticket = await createStartTicket(JSON.stringify(input));
      runs.bindStart(input, await expectedStartRunId(ticket.id), ticket.hash);
      const { runId } = runs.createRun(input);
      return { ticket, runId };
    };
    const first = await start();
    runs.updateRun(first.runId, { status: "cancelled" });
    const second = await start();
    expect(first.runId).not.toBe(second.runId);

    const recovery = await import("./route");
    const selection = { ...chat, runId: first.runId };
    const list = await (await recovery.POST(request(tree))).json();
    expect(list.starts).toHaveLength(2);
    for (const { runId, ticket } of [first, second]) {
      expect(list.starts).toContainEqual({ runId, conversationId, status: expect.any(String), createdAt: expect.any(String) });
      for (const text of [ticket.id, ticket.hash, "Private instruction"]) expect(JSON.stringify(list)).not.toContain(text);
    }
    expect((await recovery.POST(request(selection, "https://other.example"))).status).toBe(403);
    expect((await recovery.POST(request({ ...tree, runId: first.runId }))).status).toBe(400);
    for (const wrong of [{ vdtId: "other" }, { projectId: "other" }, { conversationId: "another_chat" }]) {
      expect((await recovery.POST(request({ ...selection, ...wrong }))).status).toBe(404);
    }
    expect(await (await recovery.POST(request({ ...chat, conversationId: "another_chat" }))).json()).toEqual({ ok: true, starts: [] });

    const denied = () => { throw new DOMException("Storage denied", "SecurityError"); };
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: denied, removeItem: denied });
    vi.stubGlobal("sessionStorage", { getItem: denied, setItem: denied, removeItem: denied });
    const fetcher = vi.fn(async (path: string, init: RequestInit) => {
      if (origin + path !== url) throw new Error("Unexpected model or Stop request");
      return recovery.POST(request(JSON.parse(String(init.body))));
    });
    vi.stubGlobal("fetch", fetcher);
    const { useVdtStudioStore: store, canUndoAgentCommand } = await import("@/components/vdt/vdt-store");
    const local = { ...project, name: "Later local edit" };
    store.setState(state => ({ project: local, workspace: { ...state.workspace, activeProjectId: projectId, activeVdtId: vdtId } }));
    const inspect = store.getState().inspectAgentCommand;
    const controller = new AbortController();
    expect(await inspect({ ...chat, runId: second.runId }, controller.signal)).toBe("active");
    expect(store.getState().agentRun).toBeUndefined();
    const late = inspect(selection, controller.signal);
    controller.abort();
    expect(await late).toBe("unavailable");
    expect(store.getState().agentRun).toBeUndefined();
    expect(await inspect(selection, new AbortController().signal)).toBe("opened");
    expect(store.getState().generateActivity?.runtimeAgentRun).toMatchObject({
      runId: first.runId, status: "cancelled", request: { conversationId, workspace: tree }
    });
    expect(store.getState().project).toBe(local);
    expect(canUndoAgentCommand(store.getState())).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(db.getVdtRevisionHead(vdtId)).toEqual(head);
    expect(db.listAgentRuns(projectId)).toHaveLength(2);
    expect(db.getAgentRun(second.runId)?.status).toBe("queued");
    vi.stubEnv("VDT_APP_MODE", "hosted_web");
    expect((await recovery.POST(request(tree))).status).toBe(403);
  } finally { db.close(); rmSync(dataDir, { recursive: true, force: true }); }
}, 30_000);
