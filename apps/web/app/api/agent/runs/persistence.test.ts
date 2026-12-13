import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as storage from "@vdt-studio/storage";
import { openVdtDatabase, VdtStorageError } from "@vdt-studio/storage";
import { previewChangeSet, VdtBuilderSession, type VdtChangeSet } from "@vdt-studio/vdt-core";
import { AgentRunStore, createDefaultToolRegistry, type MutationProposal } from "@vdt-studio/vdt-agent-runtime";
import { createStorageWriteActor } from "@/app/api/vdt/storage-write-adapter";
import { reviewedProjectHash, createLazySqliteAgentRunPersistence, createSqliteAgentRunPersistence, loadScopedConversationMessages, resolveCliSessionForbiddenRoots } from "./persistence";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SQLite agent run persistence", { timeout: 30_000 }, () => {
  it("keeps a generated draft private to the run through recovery and saves the exact reviewed revision once", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, run, draft } = createDraftRun(database, "tree_review");
      const vdtId = testStorageVdtId(run.runId, draft);
      const step = buildAppliedProposal(run.runId, draft, "review");
      const project = step.previewProject;
      store.updateRun(run.runId, { treeReview: { status: "staged" }, draftProject: draft });
      store.updateRun(run.runId, { mutationProposals: [step], draftProject: project });
      expect(database.getVdt(vdtId)).toBeFalsy();
      const restored = new AgentRunStore({ persistence: createTestPersistence(database) });
      expect(restored.getState(run.runId).treeReview).toEqual({ status: "staged" });
      expect(database.getVdt(vdtId)).toBeFalsy();
      restored.updateRun(run.runId, { treeReview: { status: "accepted", projectHash: reviewedProjectHash(project) } });
      restored.updateRun(run.runId, { status: "succeeded" });
      const [revision] = database.listVdtRevisions(vdtId);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(1);
      expect(database.readVdtRevision(revision!)).toEqual(project);
      expect(() => restored.updateRun(run.runId, { draftProject: draft })).toThrow(/changed after review/);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it("shares an existing run-scoped conversation across distinct bindings and preserves legacy rows on replay", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, { dataDir });
    try {
      const projectId = database.createProject({ id: "conversation_project", name: "Mine plan" }).id;
      const vdtId = database.createVdt({ id: "conversation_vdt", projectId, name: "Ore hauled", rootKpi: "Ore hauled" }).id;
      const otherVdt = database.createVdt({ id: "other_vdt", projectId, name: "Recovery", rootKpi: "Recovery" }).id;
      const otherProjectId = database.createProject({ id: "other_project", name: "Another mine" }).id;
      const otherProjectVdt = database.createVdt({ id: "other_project_vdt", projectId: otherProjectId, name: "Recovery", rootKpi: "Recovery" }).id;
      const persistence = createTestPersistence(database);
      const store = new AgentRunStore({ persistence });
      const workspace = { projectId, vdtId };
      const legacyRun = store.createRun({
        mode: "generate_vdt", workspace, input: {}, providerId: "mock", executionBindingId: "legacy_binding"
      });
      const conversationId = database.getAgentRun(legacyRun.runId)!.conversationId!;
      const scope = { ...workspace, conversationId };
      expect(() => loadScopedConversationMessages(database, scope)).toThrowError(
        expect.objectContaining({ code: "VDT_NOT_FOUND" })
      );
      // Historically a run acquired its durable VDT while saving its graph.
      database.updateConversation(conversationId, { vdtId });
      database.updateAgentRun(legacyRun.runId, { vdtId });

      const sourceId = `${legacyRun.runId}:chat:1`;
      const hash = createHash("sha256").update(sourceId).digest("hex").slice(0, 12);
      const oldId = `message_${sourceId.replaceAll(":", "_")}_${hash}`;
      database.appendMessage({
        id: oldId, conversationId, agentRunId: legacyRun.runId, role: "user", content: "Confirmed a calendar year.",
        runContext: { sourceMessageId: sourceId, kind: "instruction" }
      });
      const replayed = store.appendChatMessage(legacyRun.runId, {
        role: "user", kind: "instruction", text: "Confirmed a calendar year."
      });
      persistence.updateRun(replayed);

      const secondRun = store.createRun({
        mode: "continue_project", workspace, conversationId, input: {}, providerId: "mock", executionBindingId: "new_binding"
      });
      const next = store.appendChatMessage(secondRun.runId, {
        role: "user", kind: "instruction", text: "Use tonnes for the new model."
      });
      persistence.updateRun(next);
      expect(loadScopedConversationMessages(database, scope)).toMatchObject([
        { id: oldId, agentRunId: legacyRun.runId, position: 1 },
        { agentRunId: secondRun.runId, position: 2, content: "Use tonnes for the new model." }
      ]);
      expect(loadScopedConversationMessages(database, scope, 1)).toEqual([
        expect.objectContaining({ position: 2 })
      ]);
      expect(database.getAgentRun(legacyRun.runId)?.request.executionBindingId).toBe("legacy_binding");
      expect(database.getAgentRun(secondRun.runId)?.request.executionBindingId).toBe("new_binding");
      expect(() => database.updateAgentRun(secondRun.runId, {
        request: { ...database.getAgentRun(secondRun.runId)!.request, executionBindingId: "legacy_binding" }
      })).toThrowError(expect.objectContaining({ code: "RUN_BINDING_CONFLICT" }));
      for (const otherScope of [
        { ...scope, vdtId: otherVdt },
        { projectId: otherProjectId, vdtId: otherProjectVdt, conversationId }
      ]) {
        expect(() => loadScopedConversationMessages(database, otherScope)).toThrowError(
          expect.objectContaining({ code: "VDT_NOT_FOUND" })
        );
        expect(() => store.createRun({
          mode: "continue_project", workspace: otherScope, conversationId, input: {}, providerId: "mock"
        })).toThrowError(expect.objectContaining({ code: "VDT_NOT_FOUND" }));
      }

      database.deleteProject(projectId);
      expect(database.getAgentRun(legacyRun.runId)).toBeNull();
      expect(database.getAgentRun(secondRun.runId)).toBeNull();
      expect(database.getConversation(conversationId)).toBeNull();
      expect(database.listMessages(conversationId)).toHaveLength(0);
      expect(database.getVdt(otherProjectVdt)?.projectId).toBe(otherProjectId);
    } finally {
      database.close();
    }
  });

  it.each(["direct", "lazy"])("fills event gaps and ignores retries without reloading the journal (%s)", mode => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const persistence = mode === "lazy"
        ? createLazySqliteAgentRunPersistence(root, { databaseFactory: () => database, actorFactory: testStorageActor })
        : createTestPersistence(database);
      const store = new AgentRunStore({ persistence });
      const run = store.createRun({ mode: "generate_vdt", input: { rootKpi: "Revenue" }, providerId: "mock" });
      const other = store.createRun({ mode: "generate_vdt", input: { rootKpi: "Cost" }, providerId: "mock" });
      const list = vi.spyOn(database, "listAgentEvents");
      const append = (state: typeof run, seq: number, message: string) => persistence.appendEvent({
        id: `${state.runId}:${seq}`, runId: state.runId, seq, type: "graph_patch", phase: "building_graph",
        timestamp: state.createdAt, title: "Progress", message
      }, state);
      append(run, 3, "third");
      append(other, 2, "other run");
      append(run, 1, "first");
      append(run, 3, "duplicate");
      append(run, 2, "second");
      append(run, 1, "late duplicate");
      expect(list).not.toHaveBeenCalled();
      expect(database.listAgentEvents(run.runId).map(event => [event.seq, event.message])).toEqual([
        [1, "first"], [2, "second"], [3, "third"]
      ]);
      expect(database.listAgentEvents(other.runId).map(event => event.message)).toEqual(["other run"]);
    } finally {
      database.close();
    }
  });

  it("persists redacted agent runs and events for recovery after a new store is created", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const firstDatabase = openVdtDatabase(root, { dataDir, now: fixedClock("2026-06-29T10:00:00.000Z") });
    const createAgentRunSpy = vi.spyOn(firstDatabase, "createAgentRun");
    const updateAgentRunSpy = vi.spyOn(firstDatabase, "updateAgentRun");
    const firstStore = new AgentRunStore({
      now: fixedClock("2026-06-29T10:00:01.000Z"),
      persistence: createTestPersistence(firstDatabase)
    });

    const run = firstStore.createRun({
      mode: "generate_vdt",
      input: {
        prompt: "Build a revenue VDT.",
        rootKpi: "Revenue"
      },
      providerId: "openai_compatible",
      providerConfig: {
        apiKey: "sk-secret",
        model: "gpt-test"
      },
      options: { researchMode: "on" }
    });
    firstStore.updateRun(run.runId, { status: "running", phase: "building_graph" });
    firstStore.appendEvent(run.runId, {
      type: "graph_patch",
      phase: "building_graph",
      title: "Layer created",
      message: "Created the first visible layer.",
      metadata: { pairingToken: "pair-secret", layer: 1 }
    });

    const createRunInput = createAgentRunSpy.mock.calls[0]?.[0];
    expect(createRunInput?.request).toMatchObject({
      options: { researchMode: "on" },
      providerConfig: {
        apiKey: "[redacted]",
        model: "gpt-test"
      }
    });
    expect(JSON.stringify(createRunInput?.request)).not.toContain("sk-secret");
    expect(snapshotRequest(createRunInput?.publicSnapshot)).toEqual(createRunInput?.request);
    expect(internalStateSnapshotRequest(createRunInput?.internalState)).toEqual(createRunInput?.request);
    for (const [, patch] of updateAgentRunSpy.mock.calls) {
      expect(JSON.stringify(patch.request)).not.toContain("sk-secret");
      expect(snapshotRequest(patch.publicSnapshot)).toEqual(patch.request);
      expect(internalStateSnapshotRequest(patch.internalState)).toEqual(patch.request);
    }

    expect(firstDatabase.getAgentRun(run.runId)?.request).toMatchObject({
      options: { researchMode: "on" },
      providerConfig: {
        apiKey: "[redacted]",
        model: "gpt-test"
      }
    });
    expect(firstDatabase.listAgentEvents(run.runId)).toEqual([
      expect.objectContaining({
        id: `${run.runId}_000001`,
        seq: 1,
        metadata: {
          pairingToken: "[redacted]",
          layer: 1,
          sourceEventId: `${run.runId}:1`
        }
      })
    ]);
    firstDatabase.close();

    const reopenedDatabase = openVdtDatabase(root, { dataDir });
    const recoveredStore = new AgentRunStore({
      persistence: createTestPersistence(reopenedDatabase)
    });
    expect(recoveredStore.has(run.runId)).toBe(true);
    expect(recoveredStore.getSnapshot(run.runId)).toMatchObject({
      runId: run.runId,
      status: "running",
      phase: "building_graph",
      request: {
        options: { researchMode: "on" },
        providerConfig: {
          apiKey: "[redacted]",
          model: "gpt-test"
        }
      },
      events: [expect.objectContaining({ type: "graph_patch" })]
    });
    reopenedDatabase.close();

    const rawDb = fs.readFileSync(path.join(dataDir, "app.sqlite"), "utf8");
    expect(rawDb).not.toContain("sk-secret");
    expect(rawDb).not.toContain("pair-secret");
    expect(rawDb).toContain("[redacted]");
  });

  it("persists mutation proposals, preview files, and applied VDT revisions", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, { dataDir, now: fixedClock("2026-06-29T11:00:00.000Z") });
    const initialCommitSpy = vi.spyOn(
      database,
      "createVdtWithInitialSnapshot"
    );
    const proposalCommitSpy = vi.spyOn(database, "commitVdtRevision");
    const createProposalSpy = vi.spyOn(database, "createMutationProposal");
    const updateProposalSpy = vi.spyOn(database, "updateMutationProposal");
    const store = new AgentRunStore({
      now: fixedClock("2026-06-29T11:00:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const run = store.createRun({
      mode: "generate_vdt",
      input: {
        prompt: "Build a production volume VDT.",
        rootKpi: "Production Volume",
        unit: "t/year",
        timePeriod: "year"
      },
      workspace: {
        projectId: "mine_plan_project",
        projectName: "Mine plan",
        industry: "Mining"
      },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    store.appendChatMessage(run.runId, {
      role: "user",
      kind: "instruction",
      text: "Build a production volume VDT."
    });
    store.appendChatMessage(run.runId, {
      role: "assistant",
      kind: "question",
      questions: [
        {
          id: "operating_hours",
          question: "How many operating hours should the model assume?",
          reason: "Working time needs an operating-hours basis before downtime is decomposed.",
          required: true,
          expectedAnswerType: "number"
        }
      ]
    });
    const draft = buildDraftProject();
    const changeSet = addWorkingTimeChangeSet();
    const previewProject = previewChangeSet(draft, changeSet);
    const proposal: MutationProposal = {
      id: `${run.runId}:mutation:1`,
      runId: run.runId,
      projectId: draft.id,
      vdtId: draft.rootNodeId,
      baseRevisionId: "builder:1",
      baseRevision: 1,
      source: "agent",
      title: "Add Working time layer",
      summary: "Added Working time as the next visible layer.",
      changeSet,
      selectedChangeIds: ["add_working_time"],
      previewProject,
      validation: { valid: true, errors: [], warnings: [] },
      status: "applied",
      policy: {
        autoApply: true,
        askBeforeFirstPatch: false,
        requireApprovalForGraphStructure: false,
        requireApprovalForFormulaChanges: false,
        requireApprovalForDelete: false
      },
      createdAt: "2026-06-29T11:00:02.000Z",
      appliedAt: "2026-06-29T11:00:03.000Z"
    };

    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft,
      validationState: { valid: true, errors: [], warnings: [] }
    });
    store.updateRun(run.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: previewProject,
      pendingChangeSet: proposal.changeSet,
      mutationProposals: [proposal],
      validationState: proposal.validation
    });

    expect(database.getProject("mine_plan_project")).toMatchObject({
      id: "mine_plan_project",
      name: "Mine plan",
      industry: "Mining"
    });
    expect(database.listVdts("project_agent_workspace")).toEqual([]);

    const vdt = database.listVdts("mine_plan_project")[0];
    expect(vdt).toMatchObject({
      projectId: "mine_plan_project",
      rootKpi: "Production Volume",
      activeRevisionId: expect.stringMatching(/^revision_/)
    });
    const conversation = database.listConversations("mine_plan_project")[0];
    expect(database.getAgentRun(run.runId)).toMatchObject({
      projectId: "mine_plan_project",
      conversationId: conversation!.id
    });
    expect(conversation).toMatchObject({
      projectId: "mine_plan_project",
      vdtId: vdt!.id,
      title: "Production Volume agent thread",
      mode: "generate_vdt"
    });
    expect(database.listMessages(conversation!.id)).toEqual([
      expect.objectContaining({
        role: "user",
        content: "Build a production volume VDT.",
        agentRunId: run.runId,
        position: 1,
        runContext: expect.objectContaining({ kind: "instruction" })
      }),
      expect.objectContaining({
        role: "assistant",
        content: "How many operating hours should the model assume?",
        agentRunId: run.runId,
        position: 2,
        runContext: expect.objectContaining({
          kind: "question",
          questions: [
            expect.objectContaining({
              id: "operating_hours",
              question: "How many operating hours should the model assume?"
            })
          ]
        })
      })
    ]);
    const revisions = database.listVdtRevisions(vdt!.id);
    expect(revisions.map((revision) => revision.revisionNo)).toEqual([1, 2]);
    expect(revisions.map((revision) => revision.source)).toEqual([
      "agent",
      "agent"
    ]);
    expect(database.readVdtRevision(revisions[1]!)).toMatchObject({
      rootNodeId: "production_volume",
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "working_time", name: "Working time" })
        ])
      }
    });

    const persistedProposal = database.listMutationProposals(run.runId)[0];
    expect(persistedProposal).toMatchObject({
      id: expect.stringMatching(/^proposal_/),
      projectId: "mine_plan_project",
      status: "applied",
      title: "Add Working time layer",
      baseRevisionId: revisions[0]!.id,
      appliedAt: "2026-06-29T11:00:03.000Z"
    });
    expect(persistedProposal!.id).not.toContain(":");
    expect(persistedProposal!.previewFilePath).toMatch(/previews/);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, persistedProposal!.previewFilePath!), "utf8"))).toMatchObject({
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "working_time" })
        ])
      }
    });
    expect(initialCommitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        command: expect.objectContaining({
          idempotencyKey: `agent-run:${run.runId}:initial-v1`,
          revisionIntent: expect.objectContaining({ source: "agent" })
        })
      })
    );
    expect(proposalCommitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        command: expect.objectContaining({
          idempotencyKey: `agent-proposal:${proposal.id}:apply-v1`,
          intent: expect.objectContaining({ source: "agent" })
        })
      })
    );
    expect(createProposalSpy.mock.calls[0]?.[0]).toMatchObject({
      status: "approved",
      appliedAt: undefined,
      baseRevisionId: revisions[0]!.id
    });
    const appliedUpdate = updateProposalSpy.mock.calls.find(
      ([, patch]) => patch.status === "applied"
    );
    expect(appliedUpdate?.[1]).toMatchObject({
      status: "applied",
      appliedAt: proposal.appliedAt
    });
    expect(createProposalSpy.mock.invocationCallOrder[0]).toBeLessThan(
      proposalCommitSpy.mock.invocationCallOrder[0]!
    );
    expect(proposalCommitSpy.mock.invocationCallOrder[0]).toBeLessThan(
      updateProposalSpy.mock.invocationCallOrder.find(
        (_, index) => updateProposalSpy.mock.calls[index]?.[1].status === "applied"
      )!
    );
    const nativeWrite = vi.spyOn(storage, "writeWindowsStorageProfileFile").mockImplementation(() => undefined);
    const bytes = Buffer.from(`${JSON.stringify(previewProject, null, 2)}\n`);
    const nativeDirectory = {
      openChild: vi.fn().mockReturnThis(),
      read: vi.fn().mockReturnValueOnce(Buffer.from("older preview")).mockReturnValue(bytes),
      close: vi.fn()
    };
    const nativeProfile = vi.spyOn(storage, "getWindowsStorageForProfile")
      .mockReturnValue(nativeDirectory as unknown as storage.WindowsStorageDirectory);
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      store.updateRun(run.runId, { mutationProposals: [proposal] });
      expect(nativeWrite).toHaveBeenCalledWith(database.dataDir, persistedProposal!.previewFilePath, bytes, expect.any(Number));
      store.updateRun(run.runId, { mutationProposals: [proposal] });
      expect(nativeWrite).toHaveBeenCalledTimes(1);
      expect(nativeDirectory.read).toHaveBeenCalledTimes(2);
      expect(nativeDirectory.close.mock.calls.length).toBe(nativeDirectory.openChild.mock.calls.length);
      const fence = vi.spyOn(database, "getAgentRunSupervisorFence").mockReturnValue({
        sessionEpoch: 2, ownerToken: "unused", orphanTerminated: true
      });
      try {
        nativeWrite.mockClear();
        expect(() => store.updateRun(run.runId, { mutationProposals: [proposal] })).toThrow(/durably ended/);
        expect(nativeWrite).not.toHaveBeenCalled();
      } finally { fence.mockRestore(); }
    } finally {
      Object.defineProperty(process, "platform", platform);
      nativeWrite.mockRestore();
      nativeProfile.mockRestore();
    }
    database.close();
  });

  it("persists a failed add_driver proposal whose preview formula references a missing node", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, {
      dataDir,
      now: fixedClock("2026-06-29T11:00:00.000Z")
    });
    const store = new AgentRunStore({
      now: fixedClock("2026-06-29T11:00:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const run = store.createRun({
      mode: "generate_vdt",
      input: {
        prompt: "Build a production volume VDT.",
        rootKpi: "Production Volume",
        unit: "t/year",
        timePeriod: "year"
      },
      workspace: {
        projectId: "mine_plan_project",
        projectName: "Mine plan",
        industry: "Mining"
      },
      providerId: "mock",
      options: { autoApplyPatches: true }
    });
    const draft = buildDraftProject();
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft,
      validationState: { valid: true, errors: [], warnings: [] }
    });
    const changeSet = addCycleTimeChangeSet();
    const previewProject = previewChangeSet(draft, changeSet);
    const proposal: MutationProposal = {
      id: `${run.runId}:mutation:1`,
      runId: run.runId,
      projectId: draft.id,
      vdtId: draft.rootNodeId,
      baseRevisionId: "builder:1",
      baseRevision: 1,
      source: "agent",
      title: "Add Cycle time",
      summary: "Rejected Cycle time because the formula references a missing node.",
      changeSet,
      selectedChangeIds: ["add_cycle_time"],
      previewProject,
      validation: {
        valid: false,
        errors: [
          {
            type: "unknown_reference",
            severity: "error",
            message: 'The formula for "Cycle time" references missing node "loading_time_h"',
            nodeId: "cycle_time"
          }
        ],
        warnings: []
      },
      status: "failed",
      failureReason: 'The formula for "Cycle time" references missing node "loading_time_h"',
      policy: {
        autoApply: true,
        askBeforeFirstPatch: false,
        requireApprovalForGraphStructure: false,
        requireApprovalForFormulaChanges: false,
        requireApprovalForDelete: false
      },
      createdAt: "2026-06-29T11:00:02.000Z"
    };

    expect(() => {
      store.updateRun(run.runId, {
        status: "running",
        phase: "previewing_mutation",
        draftProject: draft,
        mutationProposals: [proposal]
      });
    }).not.toThrow();

    const persistedProposal = database.listMutationProposals(run.runId)[0];
    expect(persistedProposal).toMatchObject({
      status: "failed",
      title: "Add Cycle time"
    });
    expect(JSON.stringify(persistedProposal?.validation)).toContain("loading_time_h");
    const vdt = database.listVdts("mine_plan_project")[0]!;
    expect(database.listVdtRevisions(vdt.id).map((revision) => revision.revisionNo)).toEqual([1]);
    expect(database.readVdtRevision(database.listVdtRevisions(vdt.id)[0]!)).not.toMatchObject({
      graph: {
        nodes: expect.arrayContaining([
          expect.objectContaining({ id: "cycle_time" })
        ])
      }
    });
    database.close();
  });

  it("uses one agent-sourced combined initial commit and treats repeated state persistence as replay", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T12:00:00.000Z")
    });
    const initialCommitSpy = vi.spyOn(
      database,
      "createVdtWithInitialSnapshot"
    );
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "agent_initial_replay"
    );
    const patch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: draft,
      validationState: { valid: true, errors: [], warnings: [] }
    };
    store.updateRun(run.runId, patch);
    store.updateRun(run.runId, patch);

    const vdt = database.listVdts(projectId)[0]!;
    const revisions = database.listVdtRevisions(vdt.id);
    expect(revisions).toEqual([
      expect.objectContaining({
        revisionNo: 1,
        source: "agent",
        summary: "Initial VDT draft"
      })
    ]);
    expect(initialCommitSpy).toHaveBeenCalledTimes(2);
    expect(initialCommitSpy.mock.calls[0]?.[0]).toMatchObject({
      command: {
        idempotencyKey: `agent-run:${run.runId}:initial-v1`,
        revisionIntent: {
          source: "agent",
          summary: "Initial VDT draft"
        }
      }
    });
    expect(initialCommitSpy.mock.calls[1]?.[0]).toEqual(
      initialCommitSpy.mock.calls[0]?.[0]
    );
    expect(initialCommitSpy.mock.results[1]?.value).toEqual(
      initialCommitSpy.mock.results[0]?.value
    );
    const raw = new DatabaseSync(database.databasePath);
    expect(
      raw.prepare(`
        SELECT operation, idempotency_key, status
        FROM idempotency_records
        WHERE idempotency_key = ?
      `).all(`agent-run:${run.runId}:initial-v1`)
    ).toEqual([
      {
        operation: "vdt.create_with_initial",
        idempotency_key: `agent-run:${run.runId}:initial-v1`,
        status: "succeeded"
      }
    ]);
    raw.close();
    database.close();
  });

  it("atomically fills an existing ready empty VDT with the same stable initial key", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T12:30:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "agent_existing_empty"
    );
    const vdtId = testStorageVdtId(run.runId, draft);
    database.createVdt({
      id: vdtId,
      projectId,
      name: "Pre-created empty VDT",
      rootKpi: "Production Volume"
    });
    const combinedSpy = vi.spyOn(
      database,
      "createVdtWithInitialSnapshot"
    );
    const commitSpy = vi.spyOn(database, "commitVdtRevision");
    const patch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: draft
    };
    store.updateRun(run.runId, patch);
    store.updateRun(run.runId, patch);

    expect(combinedSpy).not.toHaveBeenCalled();
    expect(commitSpy).toHaveBeenCalledTimes(2);
    expect(commitSpy.mock.calls[0]?.[0]).toMatchObject({
      projectId,
      vdtId,
      command: {
        expectedActiveRevisionId: null,
        expectedCommitGeneration: 0,
        idempotencyKey: `agent-run:${run.runId}:initial-v1`,
        intent: { source: "agent" }
      }
    });
    expect(commitSpy.mock.calls[1]?.[0]).toEqual(
      commitSpy.mock.calls[0]?.[0]
    );
    expect(commitSpy.mock.results[1]?.value).toEqual(
      commitSpy.mock.results[0]?.value
    );
    expect(database.listVdtRevisions(vdtId)).toEqual([
      expect.objectContaining({ revisionNo: 1, source: "agent" })
    ]);
    database.close();
  });

  it("persists an approved proposal before an intervening-winner conflict and never creates a third revision", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T13:00:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "agent_conflict"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdt = database.listVdts(projectId)[0]!;
    const base = database.listVdtRevisions(vdt.id)[0]!;
    const head = database.getVdtRevisionHead(vdt.id)!;
    const runtime = database.getProjectRuntimeState(projectId)!;
    const manualWinner = database.commitVdtRevision({
      projectId,
      vdtId: vdt.id,
      actor: testStorageActor(projectId),
      command: {
        schemaVersion: "revision_commit.v2",
        expectedActiveRevisionId: head.activeRevisionId,
        expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: `manual-winner:${run.runId}`,
        intent: {
          source: "user",
          summary: "Intervening manual winner",
          validation: null,
          calculation: null
        }
      },
      project: JSON.parse(JSON.stringify(draft))
    });
    const proposal = buildAppliedProposal(run.runId, draft, "conflict");

    let conflict: unknown;
    try {
      store.updateRun(run.runId, {
        status: "running",
        phase: "applying_graph",
        draftProject: proposal.previewProject,
        mutationProposals: [proposal],
        validationState: proposal.validation
      });
    } catch (error) {
      conflict = error;
    }
    expect(conflict).toBeInstanceOf(VdtStorageError);
    expect((conflict as VdtStorageError).code).toBe("PROPOSAL_BASE_NOT_CURRENT");
    expect(database.getVdtRevisionHead(vdt.id)?.activeRevisionId).toBe(
      manualWinner.revision.id
    );
    expect(database.listVdtRevisions(vdt.id)).toHaveLength(2);
    expect(
      database.listVdtRevisions(vdt.id).map((revision) => revision.id)
    ).toContain(base.id);
    const persisted = database.listMutationProposals(run.runId);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      baseRevisionId: base.id,
      status: "approved"
    });
    expect(persisted[0]).not.toHaveProperty("appliedAt");
    database.close();
  });

  it("reconciles a committed proposal after a real store/database restart without a second revision", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, {
      dataDir,
      now: fixedClock("2026-06-29T14:00:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "agent_replay"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdt = database.listVdts(projectId)[0]!;
    const proposal = {
      ...buildAppliedProposal(run.runId, draft, "replay"),
      source: "user" as const
    };
    const commitSpy = vi.spyOn(database, "commitVdtRevision");
    const updateProposal = database.updateMutationProposal.bind(database);
    let failAppliedUpdate = true;
    vi.spyOn(database, "updateMutationProposal").mockImplementation(
      (proposalId, patch) => {
        if (patch.status === "applied" && failAppliedUpdate) {
          failAppliedUpdate = false;
          throw new Error("simulated crash after committed revision");
        }
        return updateProposal(proposalId, patch);
      }
    );
    const patch = {
      status: "running" as const,
      phase: "applying_graph" as const,
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation
    };
    expect(() => store.updateRun(run.runId, patch)).toThrow(
      "simulated crash after committed revision"
    );
    const committedHead = database.getVdtRevisionHead(vdt.id)!;
    const persistedProposalId =
      database.listMutationProposals(run.runId)[0]!.id;
    expect(database.listVdtRevisions(vdt.id)).toHaveLength(2);
    const stagedProposal = database.getMutationProposal(persistedProposalId);
    expect(stagedProposal).toMatchObject({ status: "approved" });
    expect(stagedProposal).not.toHaveProperty("appliedAt");
    const firstCommit = commitSpy.mock.calls[0]![0];
    const firstResult = commitSpy.mock.results[0]!.value;
    database.close();

    const reopened = openVdtDatabase(root, {
      dataDir,
      now: fixedClock("2026-06-29T14:00:00.000Z")
    });
    const replaySpy = vi.spyOn(reopened, "commitVdtRevision");
    const recoveredStore = new AgentRunStore({
      persistence: createTestPersistence(reopened)
    });
    expect(recoveredStore.has(run.runId)).toBe(true);
    expect(recoveredStore.getState(run.runId).mutationProposals).toEqual([
      expect.objectContaining({
        id: proposal.id,
        status: "applied",
        appliedAt: proposal.appliedAt
      })
    ]);

    expect(reopened.listVdtRevisions(vdt.id)).toHaveLength(2);
    expect(reopened.getVdtRevisionHead(vdt.id)).toEqual(committedHead);
    expect(reopened.getMutationProposal(persistedProposalId)).toMatchObject({
      status: "applied",
      appliedAt: proposal.appliedAt
    });
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(replaySpy).toHaveBeenCalledTimes(1);
    expect(replaySpy.mock.calls[0]?.[0]).toEqual(firstCommit);
    expect(replaySpy.mock.calls[0]?.[0].command).toEqual(firstCommit.command);
    expect(replaySpy.mock.calls[0]?.[0].command.intent.source).toBe("agent");
    expect(replaySpy.mock.results[0]?.value).toEqual(firstResult);
    reopened.close();
  });

  it("preserves the exact legacy base identity and full CAS across restart replay", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, {
      dataDir,
      now: fixedClock("2026-06-29T14:30:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "agent_legacy_replay"
    );
    const vdtId = testStorageVdtId(run.runId, draft);
    database.createVdt({
      id: vdtId,
      projectId,
      name: "Legacy agent VDT",
      rootKpi: "Production Volume",
      metadata: {
        sourceRunId: run.runId,
        sourceProjectId: draft.id
      }
    });
    database.saveVdtRevision({
      id: "revision_legacy_agent_base",
      projectId,
      vdtId,
      revisionNo: 1,
      source: "agent",
      summary: "Legacy initial VDT draft",
      project: draft
    });
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });

    const proposal = buildAppliedProposal(run.runId, draft, "legacy_replay");
    const commitSpy = vi.spyOn(database, "commitVdtRevision");
    const updateProposal = database.updateMutationProposal.bind(database);
    vi.spyOn(database, "updateMutationProposal").mockImplementation(
      (proposalId, patch) => {
        if (patch.status === "applied") {
          throw new Error("simulated legacy post-commit crash");
        }
        return updateProposal(proposalId, patch);
      }
    );
    expect(() => store.updateRun(run.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation
    })).toThrow("simulated legacy post-commit crash");
    const firstInput = commitSpy.mock.calls[0]![0];
    expect(firstInput.command.expectedActiveContentIdentity).toEqual({
      scheme: "legacy_graph_sha256",
      hash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/)
    });
    const committedHead = database.getVdtRevisionHead(vdtId)!;
    database.close();

    const reopened = openVdtDatabase(root, {
      dataDir,
      now: fixedClock("2026-06-29T14:30:00.000Z")
    });
    const replaySpy = vi.spyOn(reopened, "commitVdtRevision");
    const recovered = new AgentRunStore({
      persistence: createTestPersistence(reopened)
    });
    expect(recovered.has(run.runId)).toBe(true);
    expect(replaySpy).toHaveBeenCalledTimes(1);
    expect(replaySpy.mock.calls[0]![0]).toEqual(firstInput);
    expect(reopened.listVdtRevisions(vdtId)).toHaveLength(2);
    expect(reopened.getVdtRevisionHead(vdtId)).toEqual(committedHead);
    expect(reopened.listMutationProposals(run.runId)[0]).toMatchObject({
      status: "applied",
      appliedAt: proposal.appliedAt
    });
    reopened.close();
  });

  it("rejects a non-dense preview before writing a preview artifact or proposal", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T15:00:00.000Z")
    });
    const { store, run, draft } = createDraftRun(
      database,
      "agent_strict_preview"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const proposal = buildAppliedProposal(run.runId, draft, "strict_preview");
    const invalidPreview = {
      ...proposal.previewProject,
      toJSON() {
        return proposal.previewProject;
      }
    };
    const writeSpy = vi.spyOn(fs, "writeFileSync");

    expect(() => store.updateRun(run.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: draft,
      mutationProposals: [{
        ...proposal,
        status: "proposed",
        appliedAt: undefined,
        previewProject: invalidPreview
      }]
    })).toThrow(/must not define toJSON/);
    expect(writeSpy).not.toHaveBeenCalled();
    expect(database.listMutationProposals(run.runId)).toEqual([]);
    database.close();
  });

  it("fails closed when a persisted replay command is changed under the same key", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T15:30:00.000Z")
    });
    const { store, run, draft } = createDraftRun(
      database,
      "agent_replay_tamper"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const proposal = buildAppliedProposal(run.runId, draft, "tamper");
    store.updateRun(run.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation
    });

    const record = database.getAgentRun(run.runId)!;
    const internalState = structuredClone(record.internalState!);
    const replayState = internalState.__vdtStorageReplayStateV1 as {
      proposals: Array<{
        command: {
          intent: { summary: string | null };
        };
      }>;
    };
    replayState.proposals[0]!.command.intent.summary = "tampered replay";
    database.updateAgentRun(run.runId, { internalState });
    const recovered = new AgentRunStore({
      persistence: createTestPersistence(database)
    });

    expect(() => recovered.has(run.runId)).toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_KEY_REUSE" })
    );
    expect(database.listVdtRevisions(testStorageVdtId(run.runId, draft))).toHaveLength(2);
    database.close();
  });

  it("keeps unscoped legacy runs and artifacts in the default agent workspace", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "data");
    const database = openVdtDatabase(root, { dataDir, now: fixedClock("2026-06-29T12:00:00.000Z") });
    const store = new AgentRunStore({
      now: fixedClock("2026-06-29T12:00:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const run = store.createRun({
      mode: "generate_vdt",
      input: {
        prompt: "Build a production volume VDT.",
        rootKpi: "Production Volume"
      },
      providerId: "mock"
    });
    const draft = buildDraftProject();

    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });

    expect(database.getAgentRun(run.runId)?.projectId).toBe("project_agent_workspace");
    expect(database.listVdts("project_agent_workspace")).toHaveLength(1);
    expect(database.listProjects().map((project) => project.id)).toEqual(["project_agent_workspace"]);
    database.close();
  });

  it("commits continue runs to bound workspace vdtId without creating a new VDT", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T16:00:00.000Z")
    });
    const initialCommitSpy = vi.spyOn(database, "createVdtWithInitialSnapshot");
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_bound_vdt"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const existingVdt = database.listVdts(projectId)[0]!;
    const vdtCountBefore = database.listVdts(projectId).length;
    expect(vdtCountBefore).toBe(1);
    expect(initialCommitSpy).toHaveBeenCalledTimes(1);

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T16:00:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Add working time to the existing model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId,
        vdtId: existingVdt.id
      },
      providerId: "mock"
    });
    const proposal = buildAppliedProposal(continueRun.runId, draft, "continue_bound", {
      baseRevision: 0,
      baseRevisionId: "builder:0"
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const replayState = database.getAgentRun(continueRun.runId)?.internalState?.__vdtStorageReplayStateV1 as {
      initial?: { kind?: string };
    } | undefined;
    expect(replayState?.initial?.kind).toBe("existing_head_verified");
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation
    });

    expect(database.listVdts(projectId)).toHaveLength(vdtCountBefore);
    expect(initialCommitSpy).toHaveBeenCalledTimes(1);
    const revisions = database.listVdtRevisions(existingVdt.id);
    expect(revisions.map((revision) => revision.revisionNo)).toEqual([1, 2]);
    expect(database.listMutationProposals(continueRun.runId)[0]?.baseRevisionId).toBe(
      revisions[0]!.id
    );
    expect(database.getAgentRun(continueRun.runId)?.vdtId).toBe(existingVdt.id);
    database.close();
  });

  it("checks the current graph bytes on progress even after a successful strict import", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, runId, vdtId, proposal } = createLiveEditor(database);
      const head = database.getVdtRevisionHead(vdtId)!;
      const project = structuredClone(proposal.previewProject);
      const progress = () => store.updateRun(runId, { phase: "applying_graph" }).workspaceRevision;
      store.updateRun(runId, { project });
      expect(progress()?.head).toEqual(head);
      const originalName = project.name;
      project.name = "A different draft using the same object";
      expect(progress()).toBeUndefined();
      project.name = originalName;
      expect(progress()?.head).toEqual(head);
      // A JSON-omitted field must still fail the strict density check.
      Object.assign(project, { extra: undefined });
      expect(progress()).toBeUndefined();
      expect(database.getVdtRevisionHead(vdtId)).toEqual(head);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("rejects a tampered base file on the next progress update and recovers once after restoration", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, runId, vdtId } = createLiveEditor(database);
      for (let i = 0; i < 2; i++) store.updateRun(runId, { phase: "applying_graph" });
      const head = database.getVdtRevisionHead(vdtId)!;
      const base = database.listVdtRevisions(vdtId).find(record => record.id !== head.activeRevisionId)!;
      const file = path.join(database.dataDir, base.filePath);
      const bytes = fs.readFileSync(file);
      const before = database.getAgentRun(runId);
      fs.writeFileSync(file, Buffer.alloc(bytes.length));
      expect(() => store.updateRun(runId, { phase: "reporting" })).toThrow(/hash mismatch/);
      expect(database.getAgentRun(runId)).toEqual(before);
      fs.writeFileSync(file, bytes);
      const restored = new AgentRunStore({ persistence: createTestPersistence(database) });
      expect(restored.reloadPersistedRun(runId).workspaceRevision?.head).toEqual(head);
      expect(database.getVdtRevisionHead(vdtId)).toEqual(head);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("does not trust a replacement file and matching new file hash under an already verified revision ID", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, runId, vdtId } = createLiveEditor(database);
      for (let i = 0; i < 2; i++) store.updateRun(runId, { phase: "applying_graph" });
      const head = database.getVdtRevisionHead(vdtId)!;
      const base = database.listVdtRevisions(vdtId).find(record => record.id !== head.activeRevisionId)!;
      const replacement = JSON.stringify({ ...database.readVdtRevision(base), name: "A different valid tree" });
      const graphHash = createHash("sha256").update(replacement).digest("hex");
      const read = database.getVdtRevision.bind(database);
      vi.spyOn(database, "getVdtRevision").mockImplementation(id => id === base.id ? { ...base, graphHash } : read(id));
      fs.writeFileSync(path.join(database.dataDir, base.filePath), replacement);
      expect(() => store.updateRun(runId, { phase: "applying_graph" }))
        .toThrowError(expect.objectContaining({ code: "AMBIGUOUS_REVISION_RECOVERY" }));
      expect(database.getVdtRevisionHead(vdtId)).toEqual(head);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("projects progress without recommitting or rewriting identical previews and repairs missing or changed bytes", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    const writes = vi.spyOn(fs, "writeFileSync");
    const nativeWrites = vi.spyOn(storage, "writeWindowsStorageProfileFile");
    try {
      const commits = vi.spyOn(database, "commitVdtRevision");
      const updates = vi.spyOn(database, "updateMutationProposal");
      const { store, runId, vdtId, proposal } = createLiveEditor(database);
      const preview = path.join(database.dataDir, database.listMutationProposals(runId)[0]!.previewFilePath!);
      const previewWrites = () => writes.mock.calls.filter(([file]) => file === preview).length
        + nativeWrites.mock.calls.filter(([dir, file]) => path.join(dir, file) === preview).length;
      const original = fs.readFileSync(preview);
      const head = database.getVdtRevisionHead(vdtId)!;
      for (let i = 0; i < 3; i++) {
        store.updateRun(runId, { phase: "applying_graph" });
        store.appendEvent(runId, { type: "graph_patch", title: "Updated", message: "Checking graph." });
      }
      expect(store.getState(runId).workspaceRevision?.head).toEqual(head);
      expect(database.listAgentEvents(runId)).toHaveLength(3);
      expect(commits).toHaveBeenCalledTimes(1);
      expect(updates).toHaveBeenCalledTimes(1);
      expect(previewWrites()).toBe(1);
      fs.unlinkSync(preview);
      store.updateRun(runId, { mutationProposals: [proposal] });
      expect(fs.readFileSync(preview)).toEqual(original);
      fs.writeFileSync(preview, Buffer.alloc(original.length));
      store.updateRun(runId, { phase: "applying_graph" });
      expect(fs.readFileSync(preview)).toEqual(original);
      expect(previewWrites()).toBe(4);
      expect(commits).toHaveBeenCalledTimes(1);

      store.reloadPersistedRun(runId);
      expect(commits).toHaveBeenCalledTimes(2);
      store.updateRun(runId, { phase: "applying_graph" });
      expect(commits).toHaveBeenCalledTimes(3);
      store.updateRun(runId, { status: "succeeded", project: proposal.previewProject });
      expect(commits).toHaveBeenCalledTimes(4);
      store.reloadPersistedRun(runId);
      expect(commits).toHaveBeenCalledTimes(4);
      expect(database.listVdtRevisions(vdtId)).toHaveLength(2);
    } finally {
      writes.mockRestore();
      nativeWrites.mockRestore();
      database.close();
    }
  });

  it("revalidates a live editor replay if its durable command changes under the same key", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, runId, vdtId } = createLiveEditor(database);
      const internalState = database.getAgentRun(runId)!.internalState!;
      const replay = internalState.__vdtStorageReplayStateV1 as {
        proposals: Array<{ command: { intent: { summary: string } } }>;
      };
      replay.proposals[0]!.command.intent.summary = "changed under the same key";
      database.updateAgentRun(runId, { internalState });
      expect(() => store.updateRun(runId, { phase: "applying_graph" }))
        .toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_KEY_REUSE" }));
      expect(database.listVdtRevisions(vdtId)).toHaveLength(2);
    } finally {
      database.close();
    }
  });

  it("rejects a progress update after an intervening editor commit even with a warm replay tip", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, { dataDir: path.join(root, "data") });
    try {
      const { store, runId, vdtId, projectId, proposal } = createLiveEditor(database);
      const head = database.getVdtRevisionHead(vdtId)!;
      const runtime = database.getProjectRuntimeState(projectId)!;
      const winner = database.commitVdtRevision({
        projectId, vdtId, actor: testStorageActor(projectId),
        command: {
          schemaVersion: "revision_commit.v2",
          expectedActiveRevisionId: head.activeRevisionId,
          expectedActiveContentIdentity: head.activeContentIdentity,
          expectedCommitGeneration: head.commitGeneration,
          expectedRuntimeGeneration: runtime.runtimeGeneration,
          expectedGenerationVersion: runtime.generationVersion,
          idempotencyKey: "external-editor",
          intent: { source: "user", summary: "Manual descendant", validation: null, calculation: null }
        },
        project: previewChangeSet(proposal.previewProject, addOperatingHoursChangeSet())
      });
      expect(() => store.updateRun(runId, { phase: "applying_graph" }))
        .toThrowError(expect.objectContaining({ code: "REVISION_CONFLICT" }));
      expect(database.getVdtRevisionHead(vdtId)).toEqual(winner.head);
    } finally {
      database.close();
    }
  });

  it("applies two continue proposals against the persisted head in one updateRun", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T16:15:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_two_proposals"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const existingVdt = database.listVdts(projectId)[0]!;
    const vdtCountBefore = database.listVdts(projectId).length;

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T16:15:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the existing model in two steps.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId,
        vdtId: existingVdt.id
      },
      providerId: "mock"
    });
    const firstProposal = buildAppliedProposal(continueRun.runId, draft, "continue_two_a", {
      baseRevision: 0,
      baseRevisionId: "builder:0"
    });
    const secondProposal = buildAppliedProposal(continueRun.runId, draft, "continue_two_b", {
      baseRevision: 0,
      baseRevisionId: "builder:0",
      draft: firstProposal.previewProject,
      changeSet: addOperatingHoursChangeSet(),
      title: "Add Operating hours layer",
      summary: "Added Operating hours under Working time.",
      selectedChangeIds: ["add_operating_hours"],
      appliedAt: "2026-06-29T16:15:04.000Z"
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "applying_graph",
      draftProject: secondProposal.previewProject,
      mutationProposals: [firstProposal, secondProposal],
      validationState: secondProposal.validation
    });

    expect(database.listVdts(projectId)).toHaveLength(vdtCountBefore);
    expect(database.listVdtRevisions(existingVdt.id).map((revision) => revision.revisionNo)).toEqual([
      1,
      2,
      3
    ]);
    expect(database.listMutationProposals(continueRun.runId)).toHaveLength(2);
    database.close();
  });

  it("rejects graph projectId when workspace vdtId belongs to a different storage project", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T16:45:00.000Z")
    });
    const storageProjectId = "project_Ore_haulage_abc";
    const { store, run, draft, projectId } = createDraftRun(
      database,
      storageProjectId
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const existingVdt = database.listVdts(projectId)[0]!;
    expect(projectId).toBe(storageProjectId);
    expect(draft.id).not.toBe(storageProjectId);

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T16:45:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId: draft.id,
        vdtId: existingVdt.id
      },
      providerId: "mock"
    });

    let error: unknown;
    try {
      continueStore.updateRun(continueRun.runId, {
        status: "running",
        phase: "building_graph",
        draftProject: draft
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(VdtStorageError);
    expect((error as VdtStorageError).message).toContain(`does not belong to project ${draft.id}`);
    database.close();
  });

  it("persists continue runs when workspace projectId matches the bound storage project", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T16:50:00.000Z")
    });
    const storageProjectId = "project_Ore_haulage_abc";
    const { store, run, draft, projectId } = createDraftRun(
      database,
      storageProjectId
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const existingVdt = database.listVdts(projectId)[0]!;

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T16:50:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId: storageProjectId,
        vdtId: existingVdt.id
      },
      providerId: "mock"
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });

    const replayState = database.getAgentRun(continueRun.runId)?.internalState?.__vdtStorageReplayStateV1 as {
      initial?: { kind?: string };
    } | undefined;
    expect(replayState?.initial?.kind).toBe("existing_head_verified");
    expect(database.getAgentRun(continueRun.runId)?.vdtId).toBe(existingVdt.id);
    database.close();
  });

  it("rejects invalid workspace vdtId without minting an orphan VDT", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T16:30:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_invalid_vdt"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdtCountBefore = database.listVdts(projectId).length;
    database.createProject({
      id: "other_project",
      name: "Other project"
    });
    database.createVdt({
      id: "vdt_other_project",
      projectId: "other_project",
      name: "Foreign VDT",
      rootKpi: "Production Volume"
    });

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T16:30:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId,
        vdtId: "vdt_other_project"
      },
      providerId: "mock"
    });

    let error: unknown;
    try {
      continueStore.updateRun(continueRun.runId, {
        status: "running",
        phase: "building_graph",
        draftProject: draft
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(VdtStorageError);
    expect((error as VdtStorageError).code).toBe("VDT_NOT_FOUND");
    expect(database.listVdts(projectId)).toHaveLength(vdtCountBefore);
    expect(database.listVdts("other_project")).toHaveLength(1);
    database.close();
  });

  it("replays an applied continue proposal on a UI-created VDT without rewriting or failing the run", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:15:00.000Z")
    });
    const projectId = "project_Ore_haulage_ui";
    const draft = buildDraftProject();
    database.createProject({
      id: projectId,
      name: "Ore haulage"
    });
    const runtime = database.getProjectRuntimeState(projectId)!;
    const initialCommitSpy = vi.spyOn(database, "createVdtWithInitialSnapshot");
    const userVdt = database.createVdtWithInitialSnapshot({
      actor: testStorageActor(projectId),
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1",
        projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: `user-create:${projectId}:initial-v1`,
        vdt: {
          requestedVdtId: "vdt_ore_shipped",
          name: "Ore shipped by dump trucks VDT",
          rootKpi: "Ore shipped by dump trucks",
          unit: "tonnes/month",
          timePeriod: null,
          status: "draft",
          metadata: null
        },
        revisionIntent: {
          source: "user",
          summary: "Initial VDT snapshot",
          validation: null,
          calculation: null
        }
      },
      project: draft
    });
    const vdtCountBefore = database.listVdts(projectId).length;
    expect(vdtCountBefore).toBe(1);
    expect(initialCommitSpy).toHaveBeenCalledTimes(1);
    expect(database.listVdtRevisions(userVdt.vdt.id)[0]).toMatchObject({
      revisionNo: 1,
      source: "user",
      summary: "Initial VDT snapshot"
    });

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:15:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Add haul cycle time to the model.",
        rootKpi: "Ore shipped by dump trucks",
        project: draft
      },
      workspace: {
        projectId,
        vdtId: userVdt.vdt.id
      },
      providerId: "mock"
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const proposal = buildAppliedProposal(
      continueRun.runId,
      draft,
      "ui_continue_replay",
      {
        baseRevision: 0,
        baseRevisionId: "builder:0",
        calculation: incompleteCalculationSummary(draft.rootNodeId)
      }
    );
    const appliedPatch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation,
      calculationState: proposal.calculation
    };
    continueStore.updateRun(continueRun.runId, appliedPatch);
    continueStore.updateRun(continueRun.runId, appliedPatch);

    const replayState = database.getAgentRun(continueRun.runId)?.internalState?.__vdtStorageReplayStateV1 as {
      initial?: { kind?: string };
      proposals?: unknown[];
    } | undefined;
    expect(replayState?.initial?.kind).toBe("existing_head_verified");
    expect(replayState?.proposals).toHaveLength(1);
    expect(database.listVdts(projectId)).toHaveLength(vdtCountBefore);
    expect(initialCommitSpy).toHaveBeenCalledTimes(1);
    expect(database.listVdtRevisions(userVdt.vdt.id)).toEqual([
      expect.objectContaining({ revisionNo: 1, source: "user", summary: "Initial VDT snapshot" }),
      expect.objectContaining({
        revisionNo: 2,
        source: "agent",
        parentRevisionId: userVdt.revision.id,
        calculation: proposal.calculation
      })
    ]);
    expect(database.listMutationProposals(continueRun.runId)).toEqual([
      expect.objectContaining({ status: "applied", calculation: proposal.calculation })
    ]);

    const recoveredStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:15:05.000Z"),
      persistence: createTestPersistence(database)
    });
    expect(recoveredStore.getSnapshot(continueRun.runId)).toMatchObject({
      status: "running",
      phase: "building_graph"
    });
    expect(database.listVdtRevisions(userVdt.vdt.id)).toHaveLength(2);
    database.close();
  });

  it("rejects a foreign descendant after an applied continue proposal", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:17:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_foreign_descendant"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdt = database.listVdts(projectId)[0]!;
    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:17:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: { projectId, vdtId: vdt.id },
      providerId: "mock"
    });
    continueStore.updateRun(continueRun.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const proposal = buildAppliedProposal(
      continueRun.runId,
      draft,
      "foreign_descendant"
    );
    const appliedPatch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: proposal.previewProject,
      mutationProposals: [proposal],
      validationState: proposal.validation
    };
    continueStore.updateRun(continueRun.runId, appliedPatch);

    const head = database.getVdtRevisionHead(vdt.id)!;
    const runtime = database.getProjectRuntimeState(projectId)!;
    database.commitVdtRevision({
      projectId,
      vdtId: vdt.id,
      actor: testStorageActor(projectId),
      command: {
        schemaVersion: "revision_commit.v2",
        expectedActiveRevisionId: head.activeRevisionId,
        expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: `manual-foreign:${continueRun.runId}`,
        intent: {
          source: "user",
          summary: "Manual descendant",
          validation: null,
          calculation: null
        }
      },
      project: previewChangeSet(
        proposal.previewProject,
        addOperatingHoursChangeSet()
      )
    });

    expect(() => continueStore.updateRun(continueRun.runId, appliedPatch)).toThrowError(
      expect.objectContaining({
        code: "AMBIGUOUS_REVISION_RECOVERY",
        message: expect.stringContaining("exact recorded replay tip")
      })
    );
    expect(database.listVdtRevisions(vdt.id)).toHaveLength(3);
    database.close();
  });

  it("rejects a changed active head before a continue run records proposals", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:18:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_changed_base"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdt = database.listVdts(projectId)[0]!;
    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:18:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: { prompt: "Extend the model.", rootKpi: "Production Volume", project: draft },
      workspace: { projectId, vdtId: vdt.id },
      providerId: "mock"
    });
    const boundPatch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: draft
    };
    continueStore.updateRun(continueRun.runId, boundPatch);

    const head = database.getVdtRevisionHead(vdt.id)!;
    const runtime = database.getProjectRuntimeState(projectId)!;
    database.commitVdtRevision({
      projectId,
      vdtId: vdt.id,
      actor: testStorageActor(projectId),
      command: {
        schemaVersion: "revision_commit.v2",
        expectedActiveRevisionId: head.activeRevisionId,
        expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: `manual-before-proposal:${continueRun.runId}`,
        intent: {
          source: "user",
          summary: "Manual head change",
          validation: null,
          calculation: null
        }
      },
      project: previewChangeSet(draft, addWorkingTimeChangeSet())
    });

    expect(() => continueStore.updateRun(continueRun.runId, boundPatch)).toThrowError(
      expect.objectContaining({ code: "AMBIGUOUS_REVISION_RECOVERY" })
    );
    database.close();
  });

  it("rejects tampering with the pinned continue revision bytes", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:19:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_tampered_base"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdt = database.listVdts(projectId)[0]!;
    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:19:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: { prompt: "Extend the model.", rootKpi: "Production Volume", project: draft },
      workspace: { projectId, vdtId: vdt.id },
      providerId: "mock"
    });
    const boundPatch = {
      status: "running" as const,
      phase: "building_graph" as const,
      draftProject: draft
    };
    continueStore.updateRun(continueRun.runId, boundPatch);
    const pinnedRevision = database.listVdtRevisions(vdt.id)[0]!;
    fs.appendFileSync(path.join(database.dataDir, pinnedRevision.filePath), "\n", "utf8");

    expect(() => continueStore.updateRun(continueRun.runId, boundPatch)).toThrowError(
      expect.objectContaining({
        message: expect.stringContaining("Revision graph hash mismatch")
      })
    );
    database.close();
  });

  it("rejects unbound generate when the target VDT has a user-owned initial revision", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:20:00.000Z")
    });
    const projectId = "unbound_user_vdt_guard";
    const draft = buildDraftProject();
    database.createProject({
      id: projectId,
      name: "User VDT guard"
    });
    const store = new AgentRunStore({
      now: fixedClock("2026-06-29T17:20:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const run = store.createRun({
      mode: "generate_vdt",
      input: {
        prompt: "Build a production volume VDT.",
        rootKpi: "Production Volume",
        unit: "t/year",
        timePeriod: "year"
      },
      workspace: {
        projectId,
        projectName: "User VDT guard"
      },
      providerId: "mock"
    });
    const vdtId = testStorageVdtId(run.runId, draft);
    const runtime = database.getProjectRuntimeState(projectId)!;
    database.createVdtWithInitialSnapshot({
      actor: testStorageActor(projectId),
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1",
        projectId,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion,
        idempotencyKey: `user-create:${vdtId}:initial-v1`,
        vdt: {
          requestedVdtId: vdtId,
          name: "User-owned VDT",
          rootKpi: "Production Volume",
          unit: "t/year",
          timePeriod: "year",
          status: "draft",
          metadata: null
        },
        revisionIntent: {
          source: "user",
          summary: "Initial VDT snapshot",
          validation: null,
          calculation: null
        }
      },
      project: draft
    });
    const revisionCountBefore = database.listVdtRevisions(vdtId).length;

    let error: unknown;
    try {
      store.updateRun(run.runId, {
        status: "running",
        phase: "building_graph",
        draftProject: draft
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(VdtStorageError);
    expect((error as VdtStorageError).code).toBe("VDT_NOT_READY");
    expect((error as VdtStorageError).message).toContain(
      "was not created from an agent-owned initial revision"
    );
    expect(database.listVdtRevisions(vdtId)).toHaveLength(revisionCountBefore);
    database.close();
  });

  it("rejects missing workspace vdtId without minting an orphan VDT", () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-06-29T17:00:00.000Z")
    });
    const { store, run, draft, projectId } = createDraftRun(
      database,
      "continue_missing_vdt"
    );
    store.updateRun(run.runId, {
      status: "running",
      phase: "building_graph",
      draftProject: draft
    });
    const vdtCountBefore = database.listVdts(projectId).length;

    const continueStore = new AgentRunStore({
      now: fixedClock("2026-06-29T17:00:01.000Z"),
      persistence: createTestPersistence(database)
    });
    const continueRun = continueStore.createRun({
      mode: "continue_project",
      input: {
        prompt: "Extend the model.",
        rootKpi: "Production Volume",
        project: draft
      },
      workspace: {
        projectId,
        vdtId: "vdt_does_not_exist"
      },
      providerId: "mock"
    });

    let error: unknown;
    try {
      continueStore.updateRun(continueRun.runId, {
        status: "running",
        phase: "building_graph",
        draftProject: draft
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(VdtStorageError);
    expect((error as VdtStorageError).code).toBe("VDT_NOT_FOUND");
    expect(database.listVdts(projectId)).toHaveLength(vdtCountBefore);
    expect(database.getVdt("vdt_does_not_exist")).toBeNull();
    database.close();
  });

  it("persists a value write after vdt.layout instead of failing on a missing builder revision", async () => {
    const root = tempRoot();
    const database = openVdtDatabase(root, {
      dataDir: path.join(root, "data"),
      now: fixedClock("2026-09-13T12:00:00.000Z")
    });
    const { store, run, projectId } = createDraftRun(database, "agent_layout_then_write");
    store.updateRun(run.runId, {
      request: {
        ...store.getState(run.runId).request,
        options: { autoApplyPatches: true }
      }
    });
    const builder = new VdtBuilderSession({ now: fixedClock("2026-09-13T12:00:00.000Z") });
    const context = {
      runId: run.runId,
      store,
      emit: (event: Parameters<typeof store.appendEvent>[1]) => store.appendEvent(run.runId, event),
      getRun: () => store.getSnapshot(run.runId),
      updateRun: (patch: Parameters<typeof store.updateRun>[1]) => store.updateRun(run.runId, patch),
      builder,
      signal: store.getState(run.runId).abortController.signal
    };
    const registry = createDefaultToolRegistry();

    const draft = await registry.run("vdt.create_draft", {
      projectTitle: "Production Volume Driver Model",
      rootKpi: "Production Volume",
      unit: "t/year",
      timePeriod: "year"
    }, context);
    expect(draft.ok).toBe(true);
    const rootNodeId = builder.getProject().rootNodeId;
    const added = await registry.run("vdt.add_driver", {
      parentNodeId: rootNodeId,
      nodeId: "payload_t",
      name: "Payload",
      type: "input"
    }, context);
    expect(added.ok).toBe(true);

    const vdt = database.listVdts(projectId)[0]!;
    const revisionsAfterAdd = database.listVdtRevisions(vdt.id);
    const builderRevisionAfterAdd = builder.getRevision();
    expect(revisionsAfterAdd.length).toBeGreaterThanOrEqual(1);

    const layout = await registry.run("vdt.layout", {}, context);
    expect(layout.ok).toBe(true);
    expect(builder.getRevision()).toBeGreaterThan(builderRevisionAfterAdd);
    expect(database.listVdtRevisions(vdt.id)).toHaveLength(revisionsAfterAdd.length);

    store.updateRun(run.runId, { answers: { payload_t: 40 } });
    const write = await registry.run("vdt.update_node", {
      nodeId: "payload_t",
      patch: {
        value: 40,
        baselineValue: 40,
        valueStatus: "user_provided_value",
        valueSource: { note: "User supplied in this run" }
      }
    }, context);
    expect(write.ok).toBe(true);
    expect(write.error).toBeUndefined();
    const revisionsAfterWrite = database.listVdtRevisions(vdt.id);
    expect(revisionsAfterWrite.length).toBe(revisionsAfterAdd.length + 1);
    const committed = database.readVdtRevision(revisionsAfterWrite.at(-1)!);
    const live = builder.getProject();
    const livePayload = live.graph.nodes.find((node) => node.id === "payload_t");
    expect(livePayload?.position).toEqual(expect.objectContaining({
      x: expect.any(Number),
      y: expect.any(Number)
    }));
    expect(committed.graph.nodes.find((node) => node.id === "payload_t")?.position).toEqual(livePayload?.position);
    for (const node of live.graph.nodes) {
      expect(committed.graph.nodes.find((item) => item.id === node.id)?.position).toEqual(node.position);
    }
    database.close();
  });
});

function createLiveEditor(database: ReturnType<typeof openVdtDatabase>) {
  const { store, run, draft, projectId } = createDraftRun(database, "active_editor");
  store.updateRun(run.runId, { status: "running", draftProject: draft });
  const vdtId = database.listVdts(projectId)[0]!.id;
  const head = database.getVdtRevisionHead(vdtId)!;
  const runtime = database.getProjectRuntimeState(projectId)!;
  const { runId } = store.createRun({
    providerId: "mock", mode: "continue_project",
    input: { project: draft, prompt: "Add working time." },
    workspace: {
      projectId, vdtId,
      expectedRevision: {
        expectedActiveRevisionId: head.activeRevisionId,
        expectedActiveContentIdentity: head.activeContentIdentity,
        expectedCommitGeneration: head.commitGeneration,
        expectedRuntimeGeneration: runtime.runtimeGeneration,
        expectedGenerationVersion: runtime.generationVersion
      }
    }
  });
  store.updateRun(runId, { status: "running", draftProject: draft });
  const proposal = buildAppliedProposal(runId, draft, "live");
  store.updateRun(runId, { draftProject: proposal.previewProject, mutationProposals: [proposal] });
  return { store, runId, vdtId, projectId, proposal };
}

function createDraftRun(
  database: ReturnType<typeof openVdtDatabase>,
  projectId: string
) {
  const store = new AgentRunStore({
    now: fixedClock("2026-06-29T12:00:01.000Z"),
    persistence: createTestPersistence(database)
  });
  const run = store.createRun({
    mode: "generate_vdt",
    input: {
      prompt: "Build a production volume VDT.",
      rootKpi: "Production Volume",
      unit: "t/year",
      timePeriod: "year"
    },
    workspace: {
      projectId,
      projectName: "Agent persistence test"
    },
    providerId: "mock"
  });
  return {
    store,
    run,
    draft: buildDraftProject(),
    projectId
  };
}

function buildAppliedProposal(
  runId: string,
  draft: ReturnType<typeof buildDraftProject>,
  suffix: string,
  overrides: Partial<
    Pick<
      MutationProposal,
      "baseRevision" | "baseRevisionId" | "title" | "summary" | "selectedChangeIds" | "appliedAt" | "calculation"
    >
  > & {
    changeSet?: VdtChangeSet;
    draft?: ReturnType<typeof buildDraftProject>;
  } = {}
): MutationProposal {
  const sourceDraft = overrides.draft ?? draft;
  const changeSet = overrides.changeSet ?? addWorkingTimeChangeSet();
  return {
    id: `${runId}:mutation:${suffix}`,
    runId,
    projectId: draft.id,
    vdtId: draft.rootNodeId,
    baseRevisionId: overrides.baseRevisionId ?? "builder:1",
    baseRevision: overrides.baseRevision ?? 1,
    source: "agent",
    title: overrides.title ?? "Add Working time layer",
    summary: overrides.summary ?? "Added Working time as the next visible layer.",
    changeSet,
    selectedChangeIds: overrides.selectedChangeIds ?? ["add_working_time"],
    previewProject: previewChangeSet(sourceDraft, changeSet),
    validation: { valid: true, errors: [], warnings: [] },
    ...(overrides.calculation ? { calculation: overrides.calculation } : {}),
    status: "applied",
    policy: {
      autoApply: true,
      askBeforeFirstPatch: false,
      requireApprovalForGraphStructure: false,
      requireApprovalForFormulaChanges: false,
      requireApprovalForDelete: false
    },
    createdAt: "2026-06-29T12:00:02.000Z",
    appliedAt: overrides.appliedAt ?? "2026-06-29T12:00:03.000Z"
  };
}

function incompleteCalculationSummary(
  rootNodeId: string
): NonNullable<MutationProposal["calculation"]> {
  return {
    rootNodeId,
    valueCount: 0,
    errors: [
      {
        type: "missing_value",
        severity: "error",
        message: "The progressive tree is not calculable yet.",
        nodeId: rootNodeId,
        repairHints: ["Add the next driver layer."]
      }
    ],
    warnings: [],
    tracePreview: []
  };
}

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vdt-agent-persistence-"));
  tempDirs.push(dir);
  return dir;
}

function fixedClock(value: string): () => string {
  return () => value;
}

function createTestPersistence(database: ReturnType<typeof openVdtDatabase>) {
  return createSqliteAgentRunPersistence(database, {
    actorFactory: testStorageActor
  });
}

function testStorageActor(projectId: string) {
  return createStorageWriteActor(projectId, {
    env: { VDT_APP_MODE: "development_web" },
    now: fixedClock("2026-06-29T10:00:00.000Z")
  });
}

function testStorageVdtId(
  runId: string,
  draft: ReturnType<typeof buildDraftProject>
): string {
  return testSafeStorageId("vdt", `${draft.rootNodeId || draft.id}_${runId}`);
}

function testSafeStorageId(prefix: string, value: string): string {
  const hash = createHash("sha256").update(value).digest("hex").slice(0, 12);
  const body =
    value
      .replace(/[^A-Za-z0-9_-]+/g, "_")
      .replace(/^[^A-Za-z0-9]+/, "")
      .slice(0, 90) || "item";
  return `${prefix}_${body}_${hash}`;
}

function snapshotRequest(value: unknown): unknown {
  return (value as { request?: unknown } | undefined)?.request;
}

function internalStateSnapshotRequest(value: unknown): unknown {
  return (value as { snapshot?: { request?: unknown } } | undefined)?.snapshot?.request;
}

function buildDraftProject() {
  const builder = new VdtBuilderSession({ providerId: "test", now: fixedClock("2026-06-29T11:00:00.000Z") });
  return builder.createDraft({
    projectTitle: "Production Volume Driver Model",
    rootKpi: "Production Volume",
    unit: "t/year",
    timePeriod: "year"
  }).project;
}

function addCycleTimeChangeSet(): VdtChangeSet {
  return {
    id: "changeset_cycle_time",
    taskType: "generate_tree",
    backendId: "mock",
    createdAt: "2026-06-29T11:00:02.000Z",
    additions: [
      {
        id: "add_cycle_time",
        nodeId: "cycle_time",
        parentNodeId: "production_volume",
        relation: "multiplicative_driver",
        name: "Cycle time",
        type: "calculated",
        formula: "loading_time_h",
        aiConfidence: 0.8,
        aiRationale: "Cycle time should decompose loading time once that driver exists."
      }
    ],
    updates: [],
    deletions: [],
    edgeChanges: [],
    assumptions: [],
    questions: [],
    warnings: []
  };
}

function addWorkingTimeChangeSet(): VdtChangeSet {
  return {
    id: "changeset_working_time_layer",
    taskType: "generate_tree",
    backendId: "mock",
    createdAt: "2026-06-29T11:00:02.000Z",
    additions: [
      {
        id: "add_working_time",
        nodeId: "working_time",
        parentNodeId: "production_volume",
        relation: "multiplicative_driver",
        name: "Working time",
        type: "input",
        unit: "h/year",
        aiConfidence: 0.8,
        aiRationale: "Working time exposes downtime losses and supports deeper decomposition."
      }
    ],
    updates: [],
    deletions: [],
    edgeChanges: [],
    assumptions: [],
    questions: [],
    warnings: []
  };
}

function addOperatingHoursChangeSet(): VdtChangeSet {
  return {
    id: "changeset_operating_hours_layer",
    taskType: "generate_tree",
    backendId: "mock",
    createdAt: "2026-06-29T16:15:03.000Z",
    additions: [
      {
        id: "add_operating_hours",
        nodeId: "operating_hours",
        parentNodeId: "working_time",
        relation: "multiplicative_driver",
        name: "Operating hours",
        type: "input",
        unit: "h/year",
        aiConfidence: 0.8,
        aiRationale: "Operating hours decompose working time into productive uptime."
      }
    ],
    updates: [],
    deletions: [],
    edgeChanges: [],
    assumptions: [],
    questions: [],
    warnings: []
  };
}

describe("resolveCliSessionForbiddenRoots", () => {
  it("skips a missing data directory and includes it once it exists", () => {
    const root = tempRoot();
    const dataDir = path.join(root, ".vdt");
    vi.stubEnv("VDT_DATA_DIR", dataDir);

    expect(resolveCliSessionForbiddenRoots(root)).toEqual([path.resolve(root)]);

    fs.mkdirSync(dataDir, { recursive: true });
    expect(resolveCliSessionForbiddenRoots(root)).toEqual([path.resolve(root), path.resolve(dataDir)]);
  });

  it("dedupes when VDT_DATA_DIR resolves to the project root", () => {
    const root = tempRoot();
    vi.stubEnv("VDT_DATA_DIR", root);
    expect(resolveCliSessionForbiddenRoots(root)).toEqual([path.resolve(root)]);
  });

  it("resolves a relative VDT_DATA_DIR against the project root", () => {
    const root = tempRoot();
    const dataDir = path.join(root, "relative-data");
    fs.mkdirSync(dataDir, { recursive: true });
    vi.stubEnv("VDT_DATA_DIR", "relative-data");
    expect(resolveCliSessionForbiddenRoots(root)).toEqual([path.resolve(root), path.resolve(dataDir)]);
  });
});
