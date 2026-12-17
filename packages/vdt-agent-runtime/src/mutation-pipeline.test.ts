import { describe, expect, it } from "vitest";
import { VdtBuilderSession, inspectDecompositionHierarchy, type VdtChangeSet } from "@vdt-studio/vdt-core";
import { applyPendingMutationProposal, proposeAndMaybeApplyMutation, rejectPendingMutationProposal } from "./mutation-pipeline";
import { AgentRunStore } from "./run-store";
import type { AgentToolContext } from "./tool-registry";

const timestamp = "2026-06-29T00:00:00.000Z";

describe("retained source on later agent turns", () => {
  function openRetainedTree(datasetId?: string) {
    const initial = createMutationContext();
    const root = initial.builder.getProject().rootNodeId;
    initial.builder.addDriver({ parentNodeId: root, nodeId: "time", name: "Time", baselineValue: 24 });
    initial.builder.addDriver({ parentNodeId: root, nodeId: "lost", name: "Downtime" });
    initial.builder.addDriver({ parentNodeId: "lost", nodeId: "stop", name: "Stop", baselineValue: 2 });
    initial.builder.setFormula({ nodeId: "lost", formula: "stop" });
    initial.builder.setFormula({ nodeId: root, formula: "time - lost" });
    const project = initial.builder.getProject();
    project.graph.nodes.find(node => node.id === "stop")!.dataMapping = {
      sourceId: "original", field: "hours", incomingKpi: {
        schemaVersion: "incoming_kpi_lineage.v1", datasetId: "original", contentHash: "sha256:" + "a".repeat(64),
        tableId: "sheet_1", targetNodeId: "lost", path: [{ column: "cause", value: "Stop" }],
        duration: { mode: "column", column: "hours", unit: "hours" }, normalization: { mode: "period_total" },
        factor: 1, denominator: 1, unit: "hours", rowCount: 1, totalRows: 1
      }
    };
    const builder = new VdtBuilderSession({ project });
    const context = { ...initial.context, builder };
    const input = { project, ...(datasetId ? { fileRequest: { datasetId, intent: "build" as const } } : {}) };
    context.updateRun({ builder, draftProject: project, request: { ...context.getRun().request, mode: "continue_project", input } });
    return { context, project, builder };
  }

  it.each([undefined, "different", "original"])("keeps the bound partition with attachment %s", datasetId => {
    const { context, project, builder } = openRetainedTree(datasetId);
    for (const update of [
      { nodeId: "stop", patch: { baselineValue: 0 } },
      { nodeId: "lost", patch: { formula: "2 * stop" } }
    ]) {
      const changes = changeSet("rewrite", []);
      changes.updates.push({ id: "rewrite", ...update });
      expect(() => proposeAndMaybeApplyMutation(context, { changeSet: changes, title: "Edit", summary: "Edit" }))
        .toThrowError(expect.objectContaining({ code: "FILE_BRANCH_REVIEW_REQUIRED" }));
    }
    expect(builder.getProject()).toEqual(project);
    const sibling = changeSet("calendar", []);
    sibling.updates.push({ id: "calendar", nodeId: "time", patch: { baselineValue: 48 } });
    proposeAndMaybeApplyMutation(context, { changeSet: sibling, title: "Calendar", summary: "Change time" });
    if (context.getRun().pendingMutationProposal) applyPendingMutationProposal(context);
    expect(builder.getProject().graph.nodes.find(node => node.id === "time")?.baselineValue).toBe(48);
  });
});

describe("deleting existing nodes with automatic patches", () => {
  function deletionFixture() {
    const { builder, context } = createMutationContext({ autoApplyPatches: true });
    const root = builder.getProject().rootNodeId;
    builder.addDriver({ parentNodeId: root, nodeId: "original", name: "Original", baselineValue: 1 });
    const request = context.getRun().request;
    context.updateRun({ request: { ...request, mode: "continue_project", input: { project: builder.getProject() } } });
    applyLayer(context, root, [{ nodeId: "new", name: "New", baselineValue: 2 }]);
    // Attaching a new branch to the original tree requires its own approval.
    expect(context.getRun().pendingMutationProposal?.policy.requireApprovalForGraphStructure).toBe(true);
    applyPendingMutationProposal(context);
    const changes = changeSet("delete", []);
    changes.deletions = ["original", "new"].map(nodeId => ({ id: "delete_" + nodeId, nodeId, cascadeEdges: true }));
    const propose = (selectedChangeIds?: string[]) => proposeAndMaybeApplyMutation(context, {
      title: "Delete drivers", summary: "Remove selected branches", changeSet: changes, selectedChangeIds
    });
    return { builder, context, propose };
  }

  it("leaves a mixed deletion and its edges untouched upon rejection", () => {
    const { builder, context, propose } = deletionFixture();
    const before = builder.getProject();
    const revision = builder.getRevision();
    expect(propose()).toMatchObject({ applied: false, proposal: { policy: { requireApprovalForDelete: true } } });
    expect(context.getRun()).toMatchObject({
      status: "waiting_approval",
      pendingMutationProposal: { baseRevision: revision, selectedChangeIds: ["delete_original", "delete_new"] }
    });
    expect(builder.getProject()).toEqual(before);
    rejectPendingMutationProposal(context, "Keep both drivers");
    expect(builder.getRevision()).toBe(revision);
    expect(builder.getProject()).toEqual(before);
  });

  it("only removes the original node after approval of the preview", () => {
    const { builder, context, propose } = deletionFixture();
    expect(propose(["delete_original"]).applied).toBe(false);
    expect(applyPendingMutationProposal(context).applied).toBe(true);
    expect(builder.getProject().graph.nodes.map(node => node.id)).toEqual(["production_volume", "new"]);
    expect(builder.getProject().graph.edges.map(edge => edge.targetNodeId)).toEqual(["new"]);
  });

  it("can still remove only a node added in this run without a pause", () => {
    const { builder, context, propose } = deletionFixture();
    expect(propose(["delete_new"]).applied).toBe(true);
    expect(context.getRun().pendingMutationProposal).toBeUndefined();
    expect(builder.getProject().graph.nodes.map(node => node.id)).toEqual(["production_volume", "original"]);
  });
});

describe("mutation pipeline progressive scope", () => {
  it("owns only the selected incoming plan delta in the saved mutation receipt", () => {
    const { builder, context } = createMutationContext({ mode: "deepen_node", selectedNodeId: "selected" });
    builder.addDriver({ parentNodeId: "production_volume", nodeId: "selected", name: "Selected", unit: "tonnes", baselineValue: 3 });
    builder.setFormula({ nodeId: "production_volume", formula: "selected" });
    builder.updateNode({ nodeId: "production_volume", patch: { decompositionPlan: { version: 1, goal: "One selected input", nodes: [{ nodeId: "selected", parentNodeId: "production_volume", kind: "input" }] } } });
    const changes = changeSet("selected_formula", [{ nodeId: "new_factor", parentNodeId: "selected", name: "Measured factor" }]);
    changes.additions[0]!.type = "input"; changes.additions[0]!.unit = "tonnes";
    changes.updates.push({ id: "set_selected_formula", nodeId: "selected", patch: { formula: "new_factor", type: "calculated" } });
    const applied = proposeAndMaybeApplyMutation(context, { targetNodeId: "selected", title: "Selected formula", summary: "One layer", changeSet: changes });
    expect(applied.applied).toBe(true); expect(inspectDecompositionHierarchy(builder.getProject(), "incremental_user_apply").valid).toBe(true);
    expect(applied.proposal.changeSet.updates.some(update => update.nodeId === "production_volume" && update.patch.decompositionPlan?.nodes.some(entry => entry.nodeId === "new_factor"))).toBe(true);
    const forbidden = changeSet("unowned_plan", []); forbidden.updates.push({ id: "replace_plan", nodeId: "production_volume", patch: { decompositionPlan: { version: 1, goal: "Injected", nodes: [] } } });
    expect(() => proposeAndMaybeApplyMutation(context, { targetNodeId: "selected", title: "Bad plan", summary: "Unowned", changeSet: forbidden })).toThrow(/only the selected KPI/);
  });
  it("marks only approval-pausing proposals for an immediate public snapshot refresh", () => {
    const automatic = createMutationContext({ autoApplyPatches: true });
    applyLayer(automatic.context, "production_volume", [
      { nodeId: "auto_child", name: "Auto child", baselineValue: 1 }
    ]);
    expect(automatic.context.store.getState(automatic.context.runId).events.find(
      (event) => event.type === "mutation_proposed"
    )?.metadata?.approvalRequired).toBe(false);

    const approval = createMutationContext({ autoApplyPatches: false });
    applyLayer(approval.context, "production_volume", [
      { nodeId: "approval_child", name: "Approval child", baselineValue: 1 }
    ]);
    expect(approval.context.store.getState(approval.context.runId).events.find(
      (event) => event.type === "mutation_proposed"
    )?.metadata?.approvalRequired).toBe(true);
    expect(approval.context.store.getSnapshot(approval.context.runId).status).toBe("waiting_approval");
  });

  it("never applies an approved proposal after the project head changed", () => {
    const { builder, context } = createMutationContext({ autoApplyPatches: false });
    applyLayer(context, "production_volume", [
      { nodeId: "stale_child", name: "Stale child", baselineValue: 1 }
    ]);
    const proposalRevision = context.store.getState(context.runId).pendingMutationProposal?.baseRevision;

    builder.updateNode({
      nodeId: "production_volume",
      patch: { name: "Manually renamed production" }
    });

    expect(() => applyPendingMutationProposal(context)).toThrow(/is stale/);
    expect(builder.getRevision()).not.toBe(proposalRevision);
    expect(builder.getProject().graph.nodes.map((node) => node.id)).not.toContain("stale_child");
    expect(context.store.getState(context.runId).pendingMutationProposal).toBeUndefined();
    expect(context.store.getState(context.runId).mutationProposals?.at(-1)).toMatchObject({
      status: "failed",
      failureReason: expect.stringContaining("is stale")
    });
  });

  it("allows progressive mutations beyond the legacy maxAutoDepth one layer at a time", () => {
    const { builder, context } = createMutationContext();

    applyLayer(context, "production_volume", [
      { nodeId: "throughput_rate", name: "Throughput rate", baselineValue: 10 },
      { nodeId: "working_time", name: "Working time" }
    ]);
    applyLayer(context, "working_time", [
      { nodeId: "scheduled_shift_time", name: "Scheduled shift time", baselineValue: 100 },
      { nodeId: "downtime", name: "Downtime" }
    ]);
    applyLayer(context, "downtime", [
      { nodeId: "planned_downtime", name: "Planned downtime", baselineValue: 10 },
      { nodeId: "unplanned_downtime", name: "Unplanned downtime", baselineValue: 5 }
    ]);

    applyLayer(context, "planned_downtime", [
      { nodeId: "maintenance_downtime", name: "Maintenance downtime", baselineValue: 2 }
    ]);

    expect(builder.getProject().graph.nodes.map((node) => node.id)).toContain("maintenance_downtime");
    expect(context.store.getSnapshot(context.runId).progressiveBuild).toMatchObject({
      currentDepth: 4,
      frontierNodeIds: expect.arrayContaining(["maintenance_downtime"])
    });
  });

  it("rejects one proposal that connects newly added nodes as parent and child", () => {
    const { builder, context } = createMutationContext();

    expect(() =>
      proposeAndMaybeApplyMutation(context, {
        title: "Deep layer rejected",
        summary: "Attempted to add a visible layer and its child in one proposal.",
        targetNodeId: "production_volume",
        changeSet: changeSet("deep_layer", [
          { nodeId: "working_time", parentNodeId: "production_volume", name: "Working time" },
          { nodeId: "planned_downtime", parentNodeId: "production_volume", name: "Planned downtime" }
        ], [
          {
            id: "edge_working_time_planned_downtime",
            action: "add",
            edge: {
              id: "edge_working_time_planned_downtime",
              sourceNodeId: "working_time",
              targetNodeId: "planned_downtime",
              relation: "subtractive_component"
            }
          }
        ])
      })
    ).toThrow(/cannot connect newly added nodes as parent and child/);

    expect(builder.getProject().graph.nodes.map((node) => node.id)).toEqual(["production_volume"]);
  });

  it("bypasses the generic one-layer bound only when explicitly allowed and never for deepen_node", () => {
    const ordinaryAllowedLayer = createMutationContext();
    const ordinaryAllowedProposal = proposeAndMaybeApplyMutation(ordinaryAllowedLayer.context, {
      title: "Allowed ordinary layer",
      summary: "Existing skill-defined layers keep progressive bookkeeping.",
      targetNodeId: "production_volume",
      changeSet: changeSet("allowed_ordinary_layer", [
        { nodeId: "ordinary_child", parentNodeId: "production_volume", name: "Ordinary child" }
      ]),
      allowSkillDefinedDepth: true
    });
    expect(ordinaryAllowedProposal.proposal.progressiveScope).toMatchObject({
      targetNodeId: "production_volume",
      allowGrandchildrenInSingleMutation: false
    });

    const deepChangeSet = changeSet("explicit_deep_tree", [
      { nodeId: "working_time", parentNodeId: "production_volume", name: "Working time" },
      { nodeId: "planned_downtime", parentNodeId: "working_time", name: "Planned downtime" }
    ]);
    const ordinary = createMutationContext();
    expect(() => proposeAndMaybeApplyMutation(ordinary.context, {
      title: "Ordinary deep tree",
      summary: "Ordinary tools remain one-layer bounded.",
      targetNodeId: "production_volume",
      changeSet: deepChangeSet
    })).toThrow(/only one target node|cannot add grandchildren/);
    expect(ordinary.builder.getProject().graph.nodes.map((node) => node.id)).toEqual(["production_volume"]);

    const explicitlyAllowed = createMutationContext();
    proposeAndMaybeApplyMutation(explicitlyAllowed.context, {
      title: "Explicit deep tree",
      summary: "A deterministic domain tool may submit a prevalidated subtree.",
      targetNodeId: "production_volume",
      changeSet: deepChangeSet,
      allowSkillDefinedDepth: true
    });
    expect(explicitlyAllowed.builder.getProject().graph.nodes.map((node) => node.id)).toEqual([
      "production_volume",
      "working_time",
      "planned_downtime"
    ]);

    const deepen = createMutationContext({ mode: "deepen_node", selectedNodeId: "production_volume" });
    expect(() => proposeAndMaybeApplyMutation(deepen.context, {
      title: "Deepen mode deep tree",
      summary: "Deepen mode remains one-layer bounded.",
      targetNodeId: "production_volume",
      changeSet: deepChangeSet,
      allowSkillDefinedDepth: true
    })).toThrow(/immediate children/);
    expect(deepen.builder.getProject().graph.nodes.map((node) => node.id)).toEqual(["production_volume"]);
  });

  it("keeps deepen_node runs on the selected KPI's immediate child layer", () => {
    const { builder, context } = createMutationContext({
      mode: "deepen_node",
      selectedNodeId: "production_volume"
    });

    applyLayer(context, "production_volume", [
      { nodeId: "throughput_rate", name: "Throughput rate" },
      { nodeId: "working_time", name: "Working time" }
    ]);

    expect(() =>
      applyLayer(context, "working_time", [
        { nodeId: "scheduled_shift_time", name: "Scheduled shift time" }
      ])
    ).toThrow(/only the selected KPI "production_volume"/);

    expect(builder.getProject().graph.nodes.map((node) => node.id)).toEqual([
      "production_volume",
      "throughput_rate",
      "working_time"
    ]);
  });
});

function createMutationContext(options: {
  mode?: "generate_vdt" | "deepen_node";
  selectedNodeId?: string | undefined;
  autoApplyPatches?: boolean | undefined;
} = {}): { builder: VdtBuilderSession; context: AgentToolContext } {
  const store = new AgentRunStore({ now: () => timestamp });
  const run = store.createRun({
    mode: options.mode ?? "generate_vdt",
    input: {
      rootKpi: "Production Volume",
      unit: "tonnes",
      timePeriod: "month",
      ...(options.selectedNodeId ? { selectedNodeId: options.selectedNodeId } : {})
    },
    providerId: "mock",
    options: { autoApplyPatches: options.autoApplyPatches ?? true }
  });
  const builder = new VdtBuilderSession({ now: () => timestamp });
  builder.createDraft({
    projectTitle: "Production Volume Driver Model",
    rootKpi: "Production Volume",
    unit: "tonnes",
    timePeriod: "month"
  });
  store.updateRun(run.runId, { builder, draftProject: builder.getProject() });
  const context: AgentToolContext = {
    runId: run.runId,
    store,
    emit: (event) => store.appendEvent(run.runId, event),
    getRun: () => store.getSnapshot(run.runId),
    updateRun: (patch) => {
      store.updateRun(run.runId, patch);
    },
    builder,
    signal: run.abortController.signal
  };
  return { builder, context };
}

function applyLayer(
  context: AgentToolContext,
  parentNodeId: string,
  nodes: Array<{ nodeId: string; name: string; baselineValue?: number | undefined }>
): void {
  proposeAndMaybeApplyMutation(context, {
    title: "Layer added",
    summary: `Added ${nodes.length} node${nodes.length === 1 ? "" : "s"} under ${parentNodeId}.`,
    targetNodeId: parentNodeId,
    changeSet: changeSet(`${parentNodeId}_${nodes.map((node) => node.nodeId).join("_")}`, nodes.map((node) => ({
      ...node,
      parentNodeId
    })))
  });
}

function changeSet(
  id: string,
  additions: Array<{
    nodeId: string;
    parentNodeId: string;
    name: string;
    baselineValue?: number | undefined;
  }>,
  edgeChanges: VdtChangeSet["edgeChanges"] = []
): VdtChangeSet {
  return {
    id: `changeset_${id}`,
    taskType: "generate_tree",
    backendId: "test",
    createdAt: timestamp,
    additions: additions.map((addition) => ({
      id: `add_${addition.nodeId}`,
      nodeId: addition.nodeId,
      parentNodeId: addition.parentNodeId,
      relation: "positive_driver",
      name: addition.name,
      type: addition.baselineValue === undefined ? "calculated" : "input",
      ...(addition.baselineValue !== undefined ? { baselineValue: addition.baselineValue } : {})
    })),
    updates: [],
    deletions: [],
    edgeChanges,
    assumptions: [],
    questions: [],
    warnings: []
  };
}
