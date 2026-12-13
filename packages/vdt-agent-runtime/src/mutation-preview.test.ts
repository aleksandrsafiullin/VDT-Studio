import { describe, expect, it } from "vitest";
import { VdtBuilderSession, type VdtChangeSet } from "@vdt-studio/vdt-core";
import { applyPendingMutationProposal, previewPendingMutation, proposeAndMaybeApplyMutation,
  rejectPendingMutationProposal, type MutationPreviewCheck } from "./mutation-pipeline";
import { AgentRunStore } from "./run-store";
import type { AgentToolContext } from "./tool-registry";

const now = "2026-12-13T00:00:00.000Z";
const factors = ["first", "second", "third", "fourth"];
const replacement = { id: "method", nodeId: "total", patch: { formula: "first + second + third - fourth" } };
const rename = { id: "label", nodeId: "first", patch: { name: "Corrected label" } };

function fixture(blank = false) {
  const builder = new VdtBuilderSession({ now: () => now });
  builder.createDraft({ projectTitle: "Total", rootKpi: "Total" });
  if (!blank) {
    for (const nodeId of factors) builder.addDriver({ parentNodeId: "total", nodeId, name: nodeId, baselineValue: 1 });
    builder.setFormula({ nodeId: "total", formula: factors.join(" + ") });
  }
  const base = builder.getProject();
  const store = new AgentRunStore({ now: () => now });
  const { runId, abortController } = store.createRun({
    mode: "continue_project", input: { project: base }, providerId: "mock", options: { autoApplyPatches: true }
  });
  store.updateRun(runId, { builder, draftProject: base, status: "running" });
  const context: AgentToolContext = {
    builder, store, runId, signal: abortController.signal,
    emit: event => store.appendEvent(runId, event), getRun: () => store.getSnapshot(runId),
    updateRun: patch => { store.updateRun(runId, patch); }
  };
  const propose = (patch: Partial<VdtChangeSet>, selectedChangeIds?: string[]) => proposeAndMaybeApplyMutation(context, {
    title: "Edit", summary: "A small adjustment", selectedChangeIds,
    changeSet: { id: "edit", backendId: "test", taskType: "review_model", createdAt: now, additions: [],
      updates: [], deletions: [], edgeChanges: [], assumptions: [], questions: [], warnings: [], ...patch }
  });
  return { context, builder, base, propose, abortController };
}

describe("effective workspace changes before applying a proposal", () => {
  it("requires review for a hidden formula replacement even when the host allows the scope", () => {
    const { context, builder, base, propose } = fixture();
    context.checkMutationPreview = () => "allow";
    const pending = propose({ updates: [rename, replacement] });
    expect(pending.applied).toBe(false);
    expect(previewPendingMutation(context)).toMatchObject({
      risk: { existingFormula: true, requiresApproval: true },
      changes: expect.arrayContaining([
        { kind: "node", id: "total", action: "update", fields: ["formula"] },
        { kind: "node", id: "first", action: "update", fields: ["name"] }
      ])
    });
    expect(builder.getProject()).toEqual(base);
    rejectPendingMutationProposal(context, "Keep the formula.");
    expect(builder.getProject()).toEqual(base);
  });

  it("compares effective fields, ignoring no-op patches and exposing cleared fields to the host", () => {
    const { context, builder, base, propose } = fixture();
    const observations: MutationPreviewCheck[] = [];
    context.checkMutationPreview = input => {
      observations.push(input);
      return input.changes.some(entry => entry.fields.includes("owner")) ? "deny" : "allow";
    };
    expect(() => propose({ updates: [
      { id: "clear", nodeId: "first", patch: { clearInputValue: true } },
      { id: "extra", nodeId: "second", patch: { owner: "Other" } }
    ] })).toThrow(expect.objectContaining({ code: "MUTATION_SCOPE_VIOLATION" }));
    expect(observations[0]?.changes).toEqual([
      { kind: "node", id: "first", action: "update", fields: ["baselineValue", "valueStatus"] },
      { kind: "node", id: "second", action: "update", fields: ["owner"] }
    ]);
    expect(builder.getProject()).toEqual(base);
    expect(propose({ updates: [rename, { ...replacement, patch: { formula: factors.join(" + ") } }] }).applied).toBe(true);
    expect(observations[1]?.changes).toEqual([{ kind: "node", id: "first", action: "update", fields: ["name"] }]);
    expect(observations[2]?.phase).toBe("apply");
    expect(observations[2]?.previewHash).toBe(observations[1]?.previewHash);
  });

  it("keeps the full proposal pending when a review is missing or a different subset was reviewed", () => {
    const { context, builder, base, propose } = fixture();
    let allowed: string | undefined;
    context.checkMutationPreview = preview => preview.previewHash === allowed ? "allow" : "review";
    expect(propose({ updates: [rename, replacement] }).applied).toBe(false);
    const full = previewPendingMutation(context);
    allowed = full.previewHash;
    expect(previewPendingMutation(context, ["method", "label"]).previewHash).toBe(allowed);
    const subset = previewPendingMutation(context, ["label"]);
    expect(subset.previewHash).not.toBe(allowed);
    expect(subset.risk.requiresApproval).toBe(false);
    expect(subset.semanticReviewRequired).toBe(true);
    expect(subset.changes.map(change => change.id)).toEqual(["first"]);
    expect(() => applyPendingMutationProposal(context, ["label"])).toThrow(expect.objectContaining({ code: "MUTATION_REVIEW_REQUIRED" }));
    expect(() => applyPendingMutationProposal({ ...context, checkMutationPreview: undefined }))
      .toThrow(expect.objectContaining({ code: "MUTATION_REVIEW_REQUIRED" }));
    expect(context.getRun().pendingMutationProposal?.status).toBe("proposed");
    expect(builder.getProject()).toEqual(base);
    allowed = subset.previewHash;
    const applied = applyPendingMutationProposal(context, ["label"]);
    expect(applied.revision).toBe(full.baseRevision + 1);
    expect(builder.getProject().graph.nodes[0]?.formula).toBe(factors.join(" + "));
    expect(builder.getProject().graph.nodes[1]?.name).toBe(rename.patch.name);
    expect(() => applyPendingMutationProposal(context)).toThrow(expect.objectContaining({ code: "NO_PENDING_MUTATION" }));
  });

  it("blocks widening, duplicate IDs and cancellation before the approved write", () => {
    const { context, builder, base, propose, abortController } = fixture();
    context.checkMutationPreview = input => input.phase === "proposal" ? "review" : "allow";
    expect(propose({ updates: [rename, replacement] }, ["label"]).applied).toBe(false);
    for (const ids of [[], ["label", "method"], ["method"], ["label", "label"], ["unknown"]]) {
      expect(() => applyPendingMutationProposal(context, ids)).toThrow(expect.objectContaining({ code: "MUTATION_SCOPE_VIOLATION" }));
    }
    abortController.abort();
    expect(() => applyPendingMutationProposal(context)).toThrow();
    expect(builder.getProject()).toEqual(base);
  });

  it("revalidates reference integrity for the selected subset before calling the reviewer", () => {
    const { context, builder, base, propose } = fixture();
    propose({
      additions: [{ id: "add", nodeId: "extra", name: "Extra", parentNodeId: "total", relation: "positive_driver", baselineValue: 1 }],
      updates: [{ ...replacement, patch: { formula: "first + second + third + fourth + extra" } }]
    });
    expect(previewPendingMutation(context).changes).toContainEqual(expect.objectContaining({ kind: "edge", action: "add" }));
    expect(() => previewPendingMutation(context, ["method"])).toThrow(expect.objectContaining({ code: "MUTATION_VALIDATION_FAILED" }));
    expect(() => applyPendingMutationProposal(context, ["method"])).toThrow(expect.objectContaining({ code: "MUTATION_VALIDATION_FAILED" }));
    expect(builder.getProject()).toEqual(base);
  });

  it("blocks a hidden intermediate formula and permits a subset of disjoint fields", () => {
    const { context, builder, base, propose } = fixture();
    context.checkMutationPreview = input => input.phase === "proposal" ? "review" : "allow";
    propose({ updates: [replacement, { id: "restore", nodeId: "total", patch: { formula: factors.join(" + ") } },
      rename, { id: "owner", nodeId: "first", patch: { owner: "Operations" } }] });
    expect(previewPendingMutation(context).changes).toEqual([{ kind: "node", id: "first", action: "update", fields: ["name", "owner"] }]);
    expect(() => applyPendingMutationProposal(context, ["method"])).toThrow(expect.objectContaining({ code: "MUTATION_SCOPE_VIOLATION" }));
    expect(builder.getProject()).toEqual(base);
    expect(applyPendingMutationProposal(context, ["label"]).applied).toBe(true);
    expect(builder.getProject().graph.nodes[1]?.owner).toBeUndefined();
  });

  it("protects the existing decomposition plan even without changes to nodes or edges in the request", () => {
    const { context, builder, base, propose } = fixture();
    const pending = propose({ updates: [{ id: "plan", nodeId: "total", patch: {
      decompositionPlan: { version: 1, goal: "Different method", nodes: factors.map(nodeId => ({
        nodeId, parentNodeId: "total", kind: "input" as const
      })) }
    } }] });
    expect(pending.applied).toBe(false);
    expect(previewPendingMutation(context).risk.existingStructure).toBe(true);
    expect(builder.getProject()).toEqual(base);
  });

  it("distinguishes three reversible assignments from four actual changes including scenario values", () => {
    const edits = factors.map(nodeId => ({ id: nodeId, nodeId, patch: { baselineValue: 2 } }));
    expect(fixture().propose({ updates: edits.slice(0, 3) }).applied).toBe(true);
    const { context, propose } = fixture();
    expect(propose({ updates: edits }).applied).toBe(false);
    expect(previewPendingMutation(context).risk.bulk).toBe(true);
    const scenario = fixture();
    expect(scenario.propose({ workspaceChange: {
      id: "save", kind: "scenario", context: { operationId: "save", now },
      command: { kind: "save", name: "Alternative", overrides: factors.map(nodeId => ({ nodeId, value: 2 })) }
    } }).applied).toBe(false);
    expect(previewPendingMutation(scenario.context)).toMatchObject({
      risk: { bulk: true }, changes: [{ kind: "scenario", action: "add", fields: expect.arrayContaining(["overrides"]) }]
    });
  });

  it("carries the count over split calls, retries and unrelated work until the next explicit approval", () => {
    const { context, builder, propose } = fixture();
    function edit(nodeId: string, baselineValue = 2) {
      return propose({ updates: [{ id: nodeId, nodeId, patch: { baselineValue } }] });
    }
    expect(edit("first").applied).toBe(true);
    expect(edit("first", 3).applied).toBe(true);
    expect(edit("second").applied).toBe(true);
    expect(edit("third").applied).toBe(true);
    const beforeFourth = builder.getProject();
    expect(edit("fourth").applied).toBe(false);
    expect(previewPendingMutation(context).risk.bulk).toBe(true);
    rejectPendingMutationProposal(context, "Keep the fourth value.");
    expect(edit("fourth", 4).applied).toBe(false);
    expect(builder.getProject()).toEqual(beforeFourth);
    expect(applyPendingMutationProposal(context).applied).toBe(true);
    expect(edit("second", 5).applied).toBe(true);
    expect(context.store.getState(context.runId).mutationProposals?.at(-1)?.policy.unconfirmedKpiIds).toEqual(["second"]);
  });

  it("continues a blank saved root without repeated structural approval during construction", () => {
    const { propose, builder } = fixture(true);
    expect(propose({ additions: factors.map(nodeId => ({
      id: nodeId, nodeId, name: nodeId, parentNodeId: "total", relation: "positive_driver", baselineValue: 1
    })) }).applied).toBe(true);
    expect(propose({ updates: [replacement] }).applied).toBe(true);
    expect(builder.calculate().calculation.rootValue).toBe(2);
  });
});
