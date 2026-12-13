import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AgentRunStore, agentStartRequestSchema, applyPendingMutationProposal, createDefaultToolRegistry, type VdtAgentStartRequest } from "@vdt-studio/vdt-agent-runtime";
import { VdtBuilderSession } from "@vdt-studio/vdt-core";
import { openVdtDatabase } from "@vdt-studio/storage";
import { createSqliteAgentRunPersistence } from "@/app/api/agent/runs/persistence";
import { createStorageWriteActor } from "@/app/api/vdt/storage-write-adapter";
import { GET as load } from "@/app/api/vdt/vdts/[vdtId]/route";
import { GET as revisions, POST as commit } from "@/app/api/vdt/vdts/[vdtId]/revisions/route";
import { smartKpiBlockedReason } from "@/lib/smart-kpi-transaction";
import { expectedStartRunId } from "@/lib/agent-start-ticket";
import { createHash } from "node:crypto";
import { revisionCasFromHead, runtimeCasFromState, saveStoredVdtRevision } from "@/lib/vdt-storage-client";
import { GenerateActivityPanel } from "./generate-activity-panel";
import { navigateAfterWorkspaceSave } from "./workspace-navigation";
import { canUndoAgentCommand, useVdtStudioStore as store } from "./vdt-store";

const undoCases = ["group", "stale", "in-flight", "retry", "retry-after-move", "retry-after-edit", "other-tree"] as const;
it.each([
  ...undoCases.map(undo => ({ terminal: "succeeded" as const, editedDuringRun: false, drag: false, quota: false, undo })),
  { terminal: "succeeded", editedDuringRun: false, drag: false, quota: false },
  { terminal: "succeeded", editedDuringRun: false, drag: true, quota: false },
  { terminal: "succeeded", editedDuringRun: true, drag: true, quota: false },
  { terminal: "cancelled", editedDuringRun: false, drag: false, quota: false },
  { terminal: "cancelled", editedDuringRun: true, drag: false, quota: false },
  { terminal: "cancelled", editedDuringRun: false, drag: false, quota: true }
] as const)("keeps the editor revision safe after a $terminal run (local edit: $editedDuringRun, drag: $drag, quota: $quota, Undo: $undo)", async options => {
  const { terminal, editedDuringRun, drag, quota } = options;
  const undo = "undo" in options ? options.undo : undefined;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "vdt-agent-revision-"));
  vi.stubEnv("VDT_DATA_DIR", dataDir);
  vi.stubEnv("VDT_APP_MODE", "development_web");
  const browserStorage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => browserStorage.get(key) ?? null,
    setItem: (key: string, value: string) => browserStorage.set(key, value),
    removeItem: (key: string) => browserStorage.delete(key)
  });
  store.setState(store.getInitialState(), true);
  const storage = openVdtDatabase(process.cwd(), { dataDir });
  try {
    const projectId = "agent_revision_qa";
    const vdtId = "stored_qa_vdt";
    storage.createProject({ id: projectId, name: "Agent revision QA" });
    const runtime = storage.getProjectRuntimeState(projectId)!;
    const builder = new VdtBuilderSession();
    builder.createDraft({ projectTitle: "Output", rootKpi: "Output", unit: "items" });
    builder.addDriver({ parentNodeId: "output", nodeId: "manual_driver", name: "Manual driver", unit: "items", baselineValue: 1 });
    const initial = builder.getProject();
    storage.createVdtWithInitialSnapshot({
      actor: createStorageWriteActor(projectId),
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1",
        projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: "create-agent-revision-fixture",
        vdt: { requestedVdtId: vdtId, name: "Output", rootKpi: "Output", unit: "items", timePeriod: null, status: "draft", metadata: null },
        revisionIntent: { source: "user", summary: null, validation: null, calculation: null }
      },
      project: initial
    });

    const runs = new AgentRunStore({ persistence: createSqliteAgentRunPersistence(storage) });
    const bindingId = "synthetic_model_binding";
    const params = { params: Promise.resolve({ vdtId }) };
    let lastRunId = "";
    let startRequest: VdtAgentStartRequest | undefined;
    const source = Object.assign(new EventTarget(), { close: vi.fn() });
    vi.stubGlobal("EventSource", function TestEventSource() { return source; });
    const pendingReads: Promise<Response>[] = [];
    const undoWrites: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const request = new Request(`http://localhost:3000${url}`, init);
      if (url === `/api/vdt/vdts/${vdtId}`) return load(request, params);
      if (url === `/api/vdt/vdts/${vdtId}/revisions`) {
        if (init?.method === "POST" && String(init.body).includes("agent-undo:")) {
          undoWrites.push(String(init.body));
          const saved = await commit(request, params);
          if (undo?.startsWith("retry") && undoWrites.length === 1) throw new Error("Response lost");
          if (undo === "in-flight") store.getState().updateNodeBaselineValue("manual_driver", 42);
          return saved;
        }
        return init?.method === "POST" ? commit(request, params) : revisions(request, params);
      }
      if (url === "/api/agent/runs" && init?.method === "POST") {
        const id = request.headers.get("x-vdt-start-id")!;
        const body = await request.text();
        startRequest = { ...agentStartRequestSchema.parse(JSON.parse(body)), providerId: "model_agent" } as VdtAgentStartRequest;
        runs.bindStart(startRequest, await expectedStartRunId(id), createHash("sha256").update(id + "\n" + body).digest("hex"));
        lastRunId = runs.createRun(startRequest).runId;
        runs.updateRun(lastRunId, {
          status: "running",
          draftProject: startRequest.input.project,
          executionSummary: {
            schemaVersion: 2, executionProfile: "model_agent", engineId: "in-product-model-agent",
            engineAdapterId: "http-structured-test-v1", backendId: "openai_compatible",
            modelId: "fixture-model", protocolVersion: "structured-turn-v1", cliVersion: null,
            toolIsolation: "permission_only", qualificationStatus: "unverified", capabilityEvidenceHash: null,
            capabilityProfileHash: `sha256:${"a".repeat(64)}`, toolCatalogHash: `sha256:${"b".repeat(64)}`,
            sessionStatus: "checkpointed", recoveryStatus: "ready", sessionEpoch: 1, externalSessionBound: false,
            lastCheckpointId: null, pendingOperation: null, finishState: null, boundAt: initial.createdAt, updatedAt: initial.createdAt
          }
        });
        return Response.json({ ok: true, runId: lastRunId, snapshot: runs.getSnapshot(lastRunId) });
      }
      if (url === `/api/agent/runs/${lastRunId}/cancel`) {
        expect(await request.json()).toEqual({ awaitTerminal: true });
        runs.updateRun(lastRunId, { status: "cancelled", phase: "reporting" });
        return Response.json({ ok: true, terminalCleanupConfirmed: true });
      }
      if (url === `/api/agent/runs/${lastRunId}` && pendingReads.length) return pendingReads.shift()!;
      if (url === `/api/agent/runs/${lastRunId}` || url === `/api/agent/runs/${lastRunId}/messages`) {
        return Response.json({ ok: true, snapshot: runs.getSnapshot(lastRunId) });
      }
      if (url === "/api/agent/runs") {
        return Response.json({
          ok: true, schemaVersion: 1, defaultBindingId: bindingId,
          bindings: [{ bindingId, executionProfile: "model_agent", backendId: "openai_compatible", modelId: "fixture-model" }]
        });
      }
      throw new Error(`Unexpected request ${url}`);
    });

    expect(await store.getState().selectWorkspaceVdt(vdtId)).toBe(true);
    const stale = store.getState();
    const staleBase = stale.workspace.draftRevisionBase!;
    const marks = () => performance.getEntriesByType("mark").filter(entry => entry.name.startsWith("vdt.agent.")).map(entry => entry.name);
    const startMarks = ["vdt.agent.submit", "vdt.agent.catalog-request", "vdt.agent.catalog-response",
      "vdt.agent.start-post", "vdt.agent.start-response"];
    performance.mark("vdt.agent.first-saved-update"); // Simulate a previous successful run.
    expect(await store.getState().startAgentRun("Add a driver", { executionBindingId: bindingId })).toBe(true);
    source.dispatchEvent(new Event("open"));
    expect(marks()).toEqual(startMarks);
    expect(startRequest?.workspace?.expectedRevision?.expectedActiveRevisionId).toBe(staleBase.expectedHead.activeRevisionId);
    const position = { x: 773, y: 414 };
    if (drag) {
      store.getState().updateNodePosition("manual_driver", position);
      await new Promise(resolve => setImmediate(resolve));
      expect(store.getState().agentError).toBeUndefined();
    }
    const agentBuilder = new VdtBuilderSession({ project: startRequest!.input.project });
    const tools = createDefaultToolRegistry();
    const context = {
      runId: lastRunId, store: runs, builder: agentBuilder,
      emit: (event: Parameters<typeof runs.appendEvent>[1]) => runs.appendEvent(lastRunId, event),
      getRun: () => runs.getSnapshot(lastRunId),
      updateRun: (patch: Parameters<typeof runs.updateRun>[1]) => runs.updateRun(lastRunId, patch),
      signal: runs.getState(lastRunId).abortController.signal
    };
    expect(await tools.run("vdt.add_driver", { parentNodeId: "output", nodeId: "agent_driver", name: "Agent driver", unit: "items" }, context)).toMatchObject({ ok: true });
    expect(runs.getSnapshot(lastRunId).status).toBe("waiting_approval");
    expect(applyPendingMutationProposal(context).applied).toBe(true);
    runs.updateRun(lastRunId, { status: "running" });
    if (undo === "group") {
      store.getState().applyAgentGraphPatch(runs.getSnapshot(lastRunId));
      expect(await tools.run("vdt.update_node", { nodeId: "manual_driver", patch: { baselineValue: 7 } }, context)).toMatchObject({ ok: true });
      store.getState().applyAgentGraphPatch(runs.getSnapshot(lastRunId));
      expect(store.getState().project.graph.nodes.find(node => node.id === "manual_driver")?.baselineValue).toBe(7);
    }
    expect(await tools.run("vdt.layout", {}, context)).toMatchObject({ ok: true });
    const agentProject = agentBuilder.getProject();
    const agentHead = storage.getVdtRevisionHead(vdtId)!;
    expect(storage.listVdtRevisions(vdtId)).toHaveLength(undo === "group" ? 3 : 2);
    const beforeReceipt = store.getState();
    if (!undo) expect(beforeReceipt.workspace.draftRevisionBase?.expectedHead).toEqual(staleBase.expectedHead);
    if (editedDuringRun) {
      store.getState().updateNodeBaselineValue("manual_driver", 0);
      expect(store.getState().project.graph.nodes.find((node) => node.id === "manual_driver")).toMatchObject({
        baselineValue: 0, value: 0, valueStatus: "user_provided_value", valueSource: { sourceTier: "user_input" }
      });
    }
    const beforeStop = store.getState().project;
    if (terminal === "cancelled") {
      const fullStorage = quota ? vi.spyOn(localStorage, "setItem").mockImplementation(() => {
        throw new DOMException("Full", "QuotaExceededError");
      }) : undefined;
      try {
        await store.getState().cancelAgentRun();
        if (fullStorage) expect(fullStorage).toHaveBeenCalled();
        expect(runs.getSnapshot(lastRunId).status).toBe("cancelled");
      } finally {
        fullStorage?.mockRestore();
      }
      expect(store.getState().generateActivity?.status).toBe("cancelled");
      expect(store.getState().pendingIncomingKpiRestart).toBeUndefined();
    } else {
      let releaseFinal: ((response: Response) => void) | undefined;
      if (drag) {
        // A second event arrives before the first read returns. The first
        // committed edit should already be visible while the next GET waits.
        const saved = runs.getSnapshot(lastRunId);
        pendingReads.push(Promise.resolve(Response.json({ ok: true, snapshot: saved })),
          new Promise<Response>(resolve => { releaseFinal = resolve; }));
        for (const seq of [1, 2]) source.dispatchEvent(new MessageEvent("agent_event", { data: JSON.stringify({
          schemaVersion: 2, runId: lastRunId, type: "tool_result", seq, payload: { status: "succeeded" }
        }) }));
        await new Promise(resolve => setImmediate(resolve));
        expect(pendingReads).toHaveLength(0);
        const progress = store.getState();
        expect(progress.generateActivity?.status).toBe("running");
        if (!editedDuringRun) {
          expect(renderToStaticMarkup(createElement(GenerateActivityPanel, { activity: progress.generateActivity!, onCancel: vi.fn() })))
            .toContain("agent-saved-changes");
        }
        expect(progress.project.graph.nodes.some(node => node.id === "agent_driver")).toBe(!editedDuringRun);
        expect(progress.project.graph.nodes.find(node => node.id === "manual_driver")?.position).toEqual(position);
        expect(progress.workspace.draftRevisionBase?.expectedHead).toEqual(editedDuringRun ? staleBase.expectedHead : revisionCasFromHead(agentHead));
        expect(marks()).toEqual(editedDuringRun ? startMarks : [...startMarks, "vdt.agent.first-saved-update"]);
      }
      const progress = store.getState();
      runs.updateRun(lastRunId, { status: terminal, project: agentProject, draftProject: agentProject });
      runs.updatePublicStatus(lastRunId, { phase: "ready", message: "Completed." });
      runs.appendEvent(lastRunId, { type: "run_completed", title: "Complete", message: "Completed." });
      if (releaseFinal) {
        releaseFinal(Response.json({ ok: true, snapshot: runs.getSnapshot(lastRunId) }));
        await new Promise(resolve => setImmediate(resolve));
        expect(store.getState().project).toBe(progress.project);
        expect(store.getState().projectRevision).toBe(progress.projectRevision);
      } else store.getState().applyAgentGraphPatch(runs.getSnapshot(lastRunId));
      expect(marks()).toEqual(editedDuringRun ? startMarks : [...startMarks, "vdt.agent.first-saved-update"]);
    }
    const completed = runs.getSnapshot(lastRunId);
    expect(completed.workspaceRevision?.head).toEqual(agentHead);
    const afterReceipt = store.getState();
    if (editedDuringRun) {
      expect(canUndoAgentCommand(afterReceipt)).toBe(false);
      expect(afterReceipt.project).toBe(beforeStop);
      expect(afterReceipt.workspace.draftRevisionBase).toBe(beforeReceipt.workspace.draftRevisionBase);
      if (terminal === "succeeded") {
        const panel = renderToStaticMarkup(createElement(GenerateActivityPanel, { activity: afterReceipt.generateActivity!, onCancel: vi.fn() }));
        expect(afterReceipt.agentRun?.status).toBe("succeeded");
        expect(panel).toContain("Needs attention");
        expect(panel).toContain("local draft");
        expect(panel).not.toContain("VDT ready");
      }
      const navigate = vi.fn();
      expect(await navigateAfterWorkspaceSave(`/projects/${projectId}`, afterReceipt, navigate)).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
      expect(store.getState().project).toBe(beforeStop);
      expect(storage.getVdtRevisionHead(vdtId)).toEqual(agentHead);
      return;
    }
    if (drag) {
      expect(afterReceipt.generateActivity?.status).toBe("ready");
      expect(afterReceipt.workspace.draftRevisionBase?.expectedHead).toEqual(revisionCasFromHead(agentHead));
      const checkGraph = () => {
        const { nodes } = store.getState().project.graph;
        expect(nodes.find(node => node.id === "manual_driver")?.position).toEqual(position);
        expect(nodes.find(node => node.id === "agent_driver")?.name).toBe("Agent driver");
      };
      checkGraph();
      store.getState().applyAgentGraphPatch(completed);
      checkGraph();
      // A fresh page only has the persisted snapshot and editor draft, not the
      // in-memory references or the layout overrides from this tab.
      store.setState({ agentWorkspaceDraft: undefined });
      await store.persist.rehydrate();
      store.getState().applyAgentGraphPatch(completed);
      checkGraph();
      expect(store.getState().generateActivity?.status).toBe("ready");
      const navigate = vi.fn();
      expect(await navigateAfterWorkspaceSave(`/projects/${projectId}`, store.getState(), navigate)).toBe(true);
      expect(navigate).toHaveBeenCalledOnce();
      expect(storage.listVdtRevisions(vdtId).at(-1)?.parentRevisionId).toBe(agentHead.activeRevisionId);
      expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
      checkGraph();
      return;
    }
    expect(afterReceipt.project).toEqual(agentProject);
    const owner = afterReceipt.workspace.projectSummaries.find((summary) => summary.project.id === projectId)!;
    const listed = owner.vdts.find((entry) => entry.vdt.id === vdtId)!;
    expect(afterReceipt.workspace.draftRevisionBase?.expectedHead).toEqual(revisionCasFromHead(agentHead));
    expect(revisionCasFromHead(listed.head)).toEqual(afterReceipt.workspace.draftRevisionBase?.expectedHead);
    expect(runtimeCasFromState(owner.runtimeState)).toEqual(afterReceipt.workspace.draftRevisionBase?.expectedRuntime);
    expect(smartKpiBlockedReason(afterReceipt)).toBeUndefined();
    expect(canUndoAgentCommand(afterReceipt)).toBe(true);
    if (undo) {
      if (undo === "other-tree") {
        store.setState({ workspace: { ...afterReceipt.workspace, activeVdtId: "other" } });
        expect(await store.getState().undoAgentCommand()).toBe(false);
        expect(undoWrites).toHaveLength(0);
        return;
      }
      if (undo === "stale") {
        const other = await saveStoredVdtRevision(vdtId, { ...afterReceipt.workspace.draftRevisionBase!,
          idempotencyKey: "other-tab", summary: "Newer edit", project: { ...agentProject, name: "Other edit" } });
        expect(await afterReceipt.undoAgentCommand()).toBe(false);
        expect(store.getState().project).toBe(afterReceipt.project);
        expect(storage.getVdtRevisionHead(vdtId)).toEqual(other.head);
        expect(canUndoAgentCommand(store.getState())).toBe(false);
        return;
      }
      if (undo === "retry-after-move" || undo === "retry-after-edit") {
        expect(await afterReceipt.undoAgentCommand()).toBe(false);
        const saved = storage.listVdtRevisions(vdtId);
        expect(saved).toHaveLength(3);
        const restored = storage.readVdtRevision(saved.at(-1)!);
        expect(restored.graph).toEqual(stale.project.graph);
        if (undo === "retry-after-edit") {
          store.getState().updateNodeBaselineValue("manual_driver", 87);
          expect(await store.getState().undoAgentCommand()).toBe(false);
          expect(undoWrites).toHaveLength(1);
          expect(store.getState().project.graph.nodes.find(node => node.id === "manual_driver")?.baselineValue).toBe(87);
          expect(storage.listVdtRevisions(vdtId)).toHaveLength(3);
          return;
        }
        // A second window commits a new position on top of the unseen Undo.
        const other = await saveStoredVdtRevision(vdtId, { ...afterReceipt.workspace.draftRevisionBase!,
          expectedHead: revisionCasFromHead(storage.getVdtRevisionHead(vdtId)!),
          idempotencyKey: "other-tab-position", summary: "Move a node",
          project: { ...restored, graph: { ...restored.graph, nodes: restored.graph.nodes.map(node =>
            node.id === "manual_driver" ? { ...node, position } : node) } } });
        expect(await store.getState().undoAgentCommand()).toBe(false);
        expect(undoWrites).toEqual([undoWrites[0], undoWrites[0]]);
        expect(storage.getVdtRevisionHead(vdtId)).toEqual(other.head);
        expect(storage.listVdtRevisions(vdtId)).toHaveLength(4);
        expect(canUndoAgentCommand(store.getState())).toBe(false);
        expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
        expect(store.getState().project.graph.nodes.find(node => node.id === "manual_driver")?.position).toEqual(position);
        return;
      }
      if (undo === "retry") expect(await afterReceipt.undoAgentCommand()).toBe(false);
      const pending = store.getState().undoAgentCommand();
      expect(await store.getState().undoAgentCommand()).toBe(false);
      expect(await pending).toBe(undo !== "in-flight");
      if (undo === "retry") expect(undoWrites).toEqual([undoWrites[0], undoWrites[0]]);
      const saved = storage.listVdtRevisions(vdtId);
      expect(saved).toHaveLength(undo === "group" ? 4 : 3);
      expect(saved.at(-1)?.parentRevisionId).toBe(agentHead.activeRevisionId);
      expect(storage.readVdtRevision(saved.at(-1)!).graph).toEqual(stale.project.graph);
      expect(await store.getState().undoAgentCommand()).toBe(false);
      store.getState().applyAgentGraphPatch(completed);
      if (undo === "in-flight") {
        expect(store.getState().project.graph.nodes.find(node => node.id === "manual_driver")?.baselineValue).toBe(42);
        expect(await store.getState().saveActiveWorkspaceVdt()).toBe(false);
        return;
      }
      expect(store.getState().project.graph).toEqual(stale.project.graph);
      expect(store.getState().project.versions.at(-1)?.projectSnapshot.graph).toEqual(agentProject.graph);
      expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
      expect(store.getState().project.graph).toEqual(stale.project.graph);
      return;
    }

    if (terminal === "cancelled") {
      const navigate = vi.fn();
      expect(await navigateAfterWorkspaceSave(`/projects/${projectId}`, afterReceipt, navigate)).toBe(true);
      expect(navigate).toHaveBeenCalledWith(`/projects/${projectId}`);
      const saved = storage.listVdtRevisions(vdtId).at(-1)!;
      expect(saved.parentRevisionId).toBe(agentHead.activeRevisionId);
      expect(storage.readVdtRevision(saved).graph).toEqual(agentProject.graph);
      expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
      expect(store.getState().project.graph).toEqual(agentProject.graph);
      return;
    }

    store.getState().updateNode("agent_driver", { description: "Manually edited after agent" });
    const editedProject = store.getState().project;
    expect(await store.getState().undoAgentCommand()).toBe(false);
    expect(undoWrites).toHaveLength(0);
    expect(store.getState().project).toBe(editedProject);
    store.getState().applyAgentGraphPatch(completed);
    expect(store.getState().project).toBe(editedProject);
    const navigate = vi.fn();
    expect(await navigateAfterWorkspaceSave(`/projects/${projectId}`, store.getState(), navigate)).toBe(true);
    expect(navigate).toHaveBeenCalledWith(`/projects/${projectId}`);
    expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
    expect(store.getState().project.graph.nodes.find((node) => node.id === "agent_driver")?.description).toBe("Manually edited after agent");
    const restarted = new AgentRunStore({ persistence: createSqliteAgentRunPersistence(storage) });
    const historical = restarted.getSnapshot(completed.runId);
    expect(historical.status).toBe(terminal);
    expect(historical.workspaceRevision).toBeUndefined();

    // A delayed receipt cannot displace a newer cached head, even when this
    // editor still owns its untouched original run draft.
    const summariesAfterManualSave = store.getState().workspace.projectSummaries;
    store.setState({ ...beforeReceipt, workspace: { ...beforeReceipt.workspace, projectSummaries: summariesAfterManualSave } });
    store.getState().applyAgentGraphPatch(completed);
    expect(store.getState().workspace.projectSummaries).toBe(summariesAfterManualSave);
    expect(store.getState().workspace.draftRevisionBase).toBe(beforeReceipt.workspace.draftRevisionBase);
    expect(store.getState().project).toBe(beforeReceipt.project);

    // A separate editor with the old base still cannot advance its CAS.
    store.setState({ project: stale.project, workspace: stale.workspace });
    store.getState().updateNodeBaselineValue("manual_driver");
    expect(await store.getState().saveActiveWorkspaceVdt()).toBe(false);
    const localCorrection = store.getState().project.graph.nodes.find((node) => node.id === "manual_driver");
    expect(localCorrection).toMatchObject({ valueStatus: "unknown" });
    expect(localCorrection).not.toHaveProperty("baselineValue");
    expect(localCorrection).not.toHaveProperty("value");
    expect(localCorrection).not.toHaveProperty("valueSource");
    expect(storage.readVdtRevision(storage.listVdtRevisions(vdtId).at(-1)!).graph.nodes
      .find((node) => node.id === "manual_driver")).toMatchObject({ baselineValue: 1 });
    expect(storage.listVdtRevisions(vdtId)).toHaveLength(3);

    // The original object still carries the first submission's ticket. A
    // different start from the stale base must independently fail its CAS.
    expect(() => runs.createRun(startRequest!)).toThrowError("This agent request was already submitted.");
    expect(() => runs.createRun({ ...startRequest! })).toThrowError(expect.objectContaining({ code: "REVISION_CONFLICT" }));
    const { expectedRevision: _expectedRevision, ...legacyWorkspace } = startRequest!.workspace!;
    const legacyRun = runs.createRun({ ...startRequest!, workspace: legacyWorkspace });
    expect(() => runs.updateRun(legacyRun.runId, { draftProject: initial })).toThrowError(expect.objectContaining({ code: "REVISION_CONFLICT" }));

    // A newly started continuation pins revision 3 before another editor deletes a KPI.
    expect(await store.getState().selectWorkspaceVdt(vdtId, { discardLocalEdits: true })).toBe(true);
    expect(await store.getState().startAgentRun("Continue the tree", { executionBindingId: bindingId })).toBe(true);
    const beforeDelete = store.getState().project;
    const deletionBase = store.getState().workspace.draftRevisionBase!;
    const deleted = {
      ...beforeDelete,
      graph: {
        nodes: beforeDelete.graph.nodes.filter((node) => node.id !== "manual_driver"),
        edges: beforeDelete.graph.edges.filter((edge) => edge.targetNodeId !== "manual_driver")
      }
    };
    await saveStoredVdtRevision(vdtId, {
      expectedHead: deletionBase.expectedHead,
      expectedRuntime: runtimeCasFromState(runtime),
      idempotencyKey: "other-tab-deletion", summary: "Manual deletion", project: deleted
    });
    const lateBuilder = new VdtBuilderSession({ project: beforeDelete });
    await expect(tools.run("vdt.add_driver", { parentNodeId: "output", nodeId: "late_driver", name: "Late driver", unit: "items" }, {
      ...context, runId: lastRunId, builder: lateBuilder
    })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    runs.updateRun(lastRunId, { status: "recovery_required" });
    const reopened = new AgentRunStore({ persistence: createSqliteAgentRunPersistence(storage) });
    expect(reopened.getSnapshot(lastRunId)).toMatchObject({ status: "recovery_required", workspaceRevision: undefined });
    const history = storage.listVdtRevisions(vdtId);
    expect(history).toHaveLength(4);
    expect(storage.readVdtRevision(history.at(-1)!).graph).toEqual(deleted.graph);
  } finally {
    store.getState().startNewAgentChat();
    for (const entry of performance.getEntriesByType("mark")) {
      if (entry.name.startsWith("vdt.agent.")) performance.clearMarks(entry.name);
    }
    storage.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(dataDir, { recursive: true, force: true });
  }
});
