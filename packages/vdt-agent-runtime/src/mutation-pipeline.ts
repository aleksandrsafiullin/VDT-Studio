import {
  calculateGraph,
  inspectDecompositionHierarchy,
  reconcileIncomingKpiPlan,
  previewChangeSet,
  validateGraph,
  type VdtChangeSet,
  type VdtProject
} from "@vdt-studio/vdt-core";
import { DERIVED_ROOT_REQUIREMENT, hasDerivedRoot } from "./model-acceptance-contract";
import { AgentToolError, type AgentToolContext } from "./tool-registry";
import { assertRunSkillSelectionCurrent } from "./tools/run-skill-library";
import { summarizeCalculation, summarizeValidation } from "./summaries";
import { inspectMutationPreview, matchesPresentedChanges, type MutationPreviewCheck, type MutationPreviewRisk } from "./mutation-preview";
export type { MutationPreviewCheck, MutationPreviewChange, MutationPreviewDecision, MutationPreviewRisk } from "./mutation-preview";
import type {
  CalculationStateSummary,
  MutationPolicy,
  MutationProposal,
  MutationProposalSource,
  ProgressiveBuildState,
  ProgressiveMutationScope,
  ValidationStateSummary,
  VdtAgentStartRequest
} from "./types";

export const defaultAgentMutationPolicy: MutationPolicy = {
  autoApply: false,
  askBeforeFirstPatch: true,
  requireApprovalForGraphStructure: true,
  requireApprovalForFormulaChanges: true,
  requireApprovalForDelete: true
};

export const defaultProgressiveBuildPolicy = {
  maxAutoDepth: 3,
  maxNodesPerLayer: 8,
  requireUserInputOnAmbiguity: true,
  requireUserInputOnMissingValues: false,
  allowStructureWithoutValues: true,
  allowFormulaWithoutBaselineValues: true,
  stopOnFormulaError: true
} as const;

export interface ProposeMutationInput {
  source?: MutationProposalSource | undefined;
  title: string;
  summary: string;
  changeSet: VdtChangeSet;
  targetNodeId?: string | undefined;
  selectedChangeIds?: string[] | undefined;
  allowSkillDefinedDepth?: boolean | undefined;
  /** Only for a host-compiled partition with complete source lineage. */
  compiledFileBranch?: { datasetId: string; targetNodeId: string };
}

export interface MutationPipelineResult {
  proposal: MutationProposal;
  applied: boolean;
  revision: number;
  validation: ValidationStateSummary;
  calculation?: CalculationStateSummary | undefined;
}

export function proposeAndMaybeApplyMutation(
  context: AgentToolContext,
  input: ProposeMutationInput
): MutationPipelineResult {
  const builder = context.builder;
  if (!builder) throw new AgentToolError("NO_DRAFT_PROJECT", "VDT builder session is not available for this run.");

  const state = context.store.getState(context.runId);
  const baseProject = builder.getProject();
  const rawChangeSet = normalizeChangeSetForApply(input.changeSet);
  const rawScopeError = validateSingleLayerRunScope(state, rawChangeSet, input.targetNodeId);
  // The agent cannot submit a whole-plan edit. Only the host derives this
  // selected-layer plan/type/edge delta before the authoritative receipt.
  const changeSet = state.request.mode === "deepen_node" && !rawScopeError
    ? reconcileIncomingKpiPlan(baseProject, rawChangeSet, state.request.input.selectedNodeId!) : rawChangeSet;
  const normalizedInput = { ...input, changeSet };
  const baseRevision = builder.getRevision();
  const selectedChangeIds = normalizedInput.selectedChangeIds
    ? [...new Set([...normalizedInput.selectedChangeIds, ...collectChangeIds(changeSet).filter(id => !collectChangeIds(rawChangeSet).includes(id))])]
    : collectChangeIds(changeSet);
  validateSelection(selectedChangeIds, collectChangeIds(changeSet));
  const selection = new Set(selectedChangeIds);
  const previewProject = previewChangeSet(baseProject, changeSet, selection);
  const proposalId = `${context.runId}:mutation:${(state.mutationProposals?.length ?? 0) + 1}`;
  const preview = inspectMutationPreview({
    phase: "proposal", proposalId, baseRevision, baseProject, previewProject, changeSet, selectedChangeIds
  }, state.request.input.project, priorKpiIds(state.mutationProposals));
  checkRoot(context, input.source, preview);
  const validation = summarizeValidation(validateGraph(previewProject, undefined, { purpose: "draft" }));
  const calculation = validation.valid ? summarizeCalculation(calculateGraph(previewProject)) : undefined;
  const policy = mutationPolicyForRun(state.request, preview.risk);
  const boundedScope = progressiveScopeForMutation(baseProject, changeSet, normalizedInput.targetNodeId);
  const boundedScopeError = validateProgressiveMutationScope(baseProject, changeSet, boundedScope);
  const partition = normalizedInput.compiledFileBranch;
  const fileHierarchy = partition && partition.targetNodeId === input.targetNodeId
    && state.request.input.fileRequest?.intent === "build" && state.request.input.fileRequest.datasetId === partition.datasetId
    && changeSet.additions.length > 0 && changeSet.additions.every(item => {
      const parent = item.parentNodeId;
      if (parent !== partition.targetNodeId && !changeSet.additions.some(candidate => candidate.nodeId === parent)) return false;
      const link = item.dataMapping?.incomingKpi;
      return link?.targetNodeId === partition.targetNodeId && link.datasetId === partition.datasetId;
    });
  // A model-defined classification changes the business meaning of raw
  // categories. Require review of this exact grouped partition.
  if (fileHierarchy && changeSet.additions.some(item => item.dataMapping?.incomingKpi?.classification)) policy.autoApply = false;
  const bypassBoundedScope = (normalizedInput.allowSkillDefinedDepth === true || !!fileHierarchy) && boundedScopeError !== undefined;
  const scope = bypassBoundedScope ? undefined : boundedScope;
  const scopeError = rawScopeError ?? (bypassBoundedScope ? undefined : boundedScopeError);
  const hostDecision = !scopeError && validation.valid ? checkHost(context, preview) : "allow";
  const approvalRequired = !scopeError && validation.valid && (hostDecision === "review"
    || requiresApproval(policy, preview.risk, state.mutationProposals ?? []));
  if (approvalRequired && context.checkMutationPreview) policy.requiresPreviewCheck = true;
  if (hostDecision === "review") policy.semanticReviewRequired = true;
  if (!approvalRequired && preview.unconfirmedKpiIds.length) policy.unconfirmedKpiIds = preview.unconfirmedKpiIds;
  const proposal = buildMutationProposal({
    runId: context.runId,
    project: baseProject,
    baseRevision,
    input: normalizedInput,
    selectedChangeIds,
    previewProject,
    validation,
    calculation,
    policy,
    scope,
    proposalId
  });

  context.emit({
    type: "mutation_proposed",
    phase: "previewing_mutation",
    title: "Mutation proposal created",
    message: proposal.summary,
    patch: proposal.changeSet,
    metadata: {
      proposalId: proposal.id,
      status: proposal.status,
      selectedChangeIds,
      validationValid: validation.valid,
      approvalRequired,
      targetNodeId: scope?.targetNodeId
    }
  });

  if (scopeError || !validation.valid) {
    const failed = updateProposal(proposal, {
      status: "failed",
      failureReason: scopeError ?? validation.errors.map((error) => error.message).join("; ")
    });
    try {
      storeProposal(context, failed);
    } catch {
      // Proposal persistence is not a mutation. The graph was not applied.
    }
    try {
      context.emit({
        type: "mutation_rejected",
        phase: "previewing_mutation",
        title: scopeError ? "Mutation scope rejected" : "Mutation validation failed",
        message: failed.failureReason ?? "Mutation proposal failed validation.",
        patch: failed.changeSet,
        metadata: { proposalId: failed.id, status: failed.status }
      });
    } catch {
      // Intentional forensic gap: a rejected mutation still returns
      // MUTATION_VALIDATION_FAILED even if this event cannot be appended.
      // The graph was not applied; do not escalate to ambiguous.
    }
    throw new AgentToolError(
      scopeError ? "MUTATION_SCOPE_VIOLATION" : "MUTATION_VALIDATION_FAILED",
      failed.failureReason ?? "Mutation proposal failed validation.",
      { proposalId: failed.id, validation }
    );
  }

  if (approvalRequired) {
    storeProposal(context, proposal, { pending: true });
    context.store.updateRun(context.runId, {
      status: "waiting_approval",
      phase: "previewing_mutation",
      pendingChangeSet: proposal.changeSet,
      pendingMutationProposal: proposal,
      validationState: validation,
      ...(calculation ? { calculationState: calculation } : {})
    });
    return {
      proposal,
      applied: false,
      revision: baseRevision,
      validation,
      ...(calculation ? { calculation } : {})
    };
  }

  return applyProposalToBuilder(context, proposal, selectedChangeIds);
}

function validateSelection(selected: string[], allowed: string[]): void {
  const ids = new Set(allowed);
  if (!selected.length || selected.some(id => !ids.has(id)) || new Set(selected).size !== selected.length) {
    throw new AgentToolError("MUTATION_SCOPE_VIOLATION", "Select only changes included in the current preview.");
  }
}

function priorKpiIds(proposals: MutationProposal[] = []): string[] {
  // A rejection or failed attempt does not clear earlier automatic changes.
  for (let i = proposals.length - 1; i >= 0; i--) {
    const previous = proposals[i]!;
    if (previous.status === "applied") return previous.policy.unconfirmedKpiIds ?? [];
  }
  return [];
}

function checkRoot(context: AgentToolContext, source: MutationProposalSource | undefined, preview: MutationPreviewCheck) {
  const { baseProject, previewProject, changeSet, selectedChangeIds } = preview;
  if (source !== "user") {
    if (source === "import" && changeSet.additions.some(item => item.dataMapping?.incomingKpi)
      && selectedChangeIds.length !== collectChangeIds(changeSet).length) {
      throw new AgentToolError("MUTATION_SCOPE_VIOLATION", "Apply the complete source partition or request a new preview.");
    }
    // A later turn can have no attachment, or a completely different one.
    // Actual saved mappings still own the partition in both cases.
    const protectedIds = new Set<string>();
    for (const node of baseProject.graph.nodes) {
      const link = node.dataMapping?.incomingKpi;
      if (link) {
        protectedIds.add(node.id);
        protectedIds.add(link.targetNodeId);
      }
    }
    const protectedFields = ["formula", "baselineValue", "value", "unit", "name", "dataMapping", "valueSource", "goalSeek"];
    const changedPartition = preview.changes.some(change => change.kind === "node" && protectedIds.has(change.id)
      && (change.action === "remove" || change.fields.some(field => protectedFields.includes(field))));
    const changedEdges = new Set(preview.changes.filter(change => change.kind === "edge"
      && (change.action !== "update" || change.fields.some(field => ["sourceNodeId", "targetNodeId", "relation"].includes(field))))
      .map(change => change.id));
    if (changedPartition || (changedEdges.size > 0 && [baseProject, previewProject].some(project =>
      project.graph.edges.some(edge => changedEdges.has(edge.id) && protectedIds.has(edge.sourceNodeId)
        && edge.relation !== "contextual_influence")))) {
      throw new AgentToolError("FILE_BRANCH_REVIEW_REQUIRED", "Compare the retained source in the editor before changing its calculated branch.");
    }
  }
  if (context.requireDerivedRoot && source !== "user"
    && changeSet.updates.some(({ id, nodeId, patch }) =>
      selectedChangeIds.includes(id) && nodeId === baseProject.rootNodeId
      && (patch.formula?.trim() || Number.isFinite(patch.baselineValue) || Number.isFinite(patch.value)))
    && !hasDerivedRoot(previewProject)) {
    throw new AgentToolError("ROOT_NOT_DERIVED", DERIVED_ROOT_REQUIREMENT, { nodeId: baseProject.rootNodeId });
  }
}

function checkHost(context: AgentToolContext, preview: MutationPreviewCheck, required = false): "allow" | "review" {
  const decision = context.checkMutationPreview ? context.checkMutationPreview(preview) : required ? "review" : "allow";
  if (decision === "review" && preview.phase === "apply") {
    throw new AgentToolError("MUTATION_REVIEW_REQUIRED", "Review the exact selected changes before applying them.");
  }
  if (decision !== "allow" && decision !== "review") {
    throw new AgentToolError("MUTATION_SCOPE_VIOLATION", "The proposed changes exceed the authorized scope.");
  }
  return decision;
}

function validateSingleLayerRunScope(
  state: ReturnType<AgentToolContext["store"]["getState"]>,
  changeSet: VdtChangeSet,
  targetNodeId?: string | undefined
): string | undefined {
  if (state.request.mode !== "deepen_node") return undefined;
  if (changeSet.workspaceChange) return "A selected KPI task can only change that KPI's incoming layer.";
  const selectedNodeId = state.request.input.selectedNodeId;
  if (!selectedNodeId) {
    return "Single-level decomposition requires a selected KPI.";
  }
  if (targetNodeId && targetNodeId !== selectedNodeId) {
    return `Single-level decomposition can mutate only the selected KPI "${selectedNodeId}".`;
  }
  if (changeSet.additions.some((addition) => addition.parentNodeId !== selectedNodeId)) {
    return `Single-level decomposition can add only immediate children of "${selectedNodeId}".`;
  }
  if (changeSet.updates.some((update) => update.nodeId !== selectedNodeId)) {
    return `Single-level decomposition can update only the selected KPI "${selectedNodeId}".`;
  }
  if (changeSet.updates.some(update => update.patch.decompositionPlan !== undefined)) return "The agent cannot replace a decomposition plan during a selected-node incoming step.";
  if (changeSet.deletions.length > 0) {
    return "Single-level decomposition cannot delete KPI nodes.";
  }
  if (changeSet.edgeChanges.some((change) =>
    change.action !== "add" || change.edge.sourceNodeId !== selectedNodeId
  )) {
    return `Single-level decomposition can add edges only from the selected KPI "${selectedNodeId}".`;
  }
  return undefined;
}

export function applyPendingMutationProposal(
  context: AgentToolContext,
  selectedChangeIds?: string[] | undefined
): MutationPipelineResult {
  const state = context.store.getState(context.runId);
  const proposal = state.pendingMutationProposal;
  if (!proposal) throw new AgentToolError("NO_PENDING_MUTATION", "No pending mutation proposal is waiting for approval.");
  return applyProposalToBuilder(context, proposal, selectedChangeIds ?? proposal.selectedChangeIds, true);
}

/** Build the candidate for a bounded host review without changing run or builder state.
 * The result confers no write authority. Apply rebuilds and checks it synchronously. */
export function previewPendingMutation(context: AgentToolContext, selectedChangeIds?: string[]): MutationPreviewCheck {
  const proposal = context.store.getState(context.runId).pendingMutationProposal;
  if (!proposal) throw new AgentToolError("NO_PENDING_MUTATION", "No pending mutation proposal is waiting for approval.");
  return prepareApplyPreview(context, proposal, selectedChangeIds ?? proposal.selectedChangeIds);
}

function prepareApplyPreview(context: AgentToolContext, proposal: MutationProposal, selectedChangeIds: string[]): MutationPreviewCheck {
  const { builder } = context;
  if (!builder) throw new AgentToolError("NO_DRAFT_PROJECT", "VDT builder session is not available for this run.");
  if (builder.getRevision() !== proposal.baseRevision) {
    throw new AgentToolError("STALE_REVISION", "The proposal is stale. Review the current project first.");
  }
  validateSelection(selectedChangeIds, proposal.selectedChangeIds);
  const state = context.store.getState(context.runId);
  const baseProject = builder.getProject();
  const previewProject = previewChangeSet(baseProject, proposal.changeSet, new Set(selectedChangeIds));
  const preview = inspectMutationPreview({
    phase: "apply", proposalId: proposal.id, baseRevision: proposal.baseRevision, baseProject, previewProject,
    changeSet: proposal.changeSet, selectedChangeIds,
    ...(proposal.policy.semanticReviewRequired ? { semanticReviewRequired: true } : {})
  }, state.request.input.project, priorKpiIds(state.mutationProposals));
  checkRoot(context, proposal.source, preview);
  if (state.pendingMutationProposal?.id === proposal.id && !matchesPresentedChanges(preview, proposal.previewProject)) {
    throw new AgentToolError("MUTATION_SCOPE_VIOLATION", "Selecting these changes exposes a different result. Request a fresh preview.");
  }
  const validation = validateGraph(previewProject, undefined, { purpose: "draft" });
  if (!validation.valid) {
    throw new AgentToolError("MUTATION_VALIDATION_FAILED", validation.errors.map(error => error.message).join("; "));
  }
  if (state.request.mode === "deepen_node" && previewProject.graph.nodes.find(node => node.id === previewProject.rootNodeId)?.decompositionPlan) {
    const hierarchy = inspectDecompositionHierarchy(previewProject, "incremental_user_apply");
    if (!hierarchy.valid) throw new AgentToolError("MUTATION_VALIDATION_FAILED", hierarchy.errors[0] ?? "Keep the incoming layer and its plan in one selection.");
  }
  return preview;
}

export function rejectPendingMutationProposal(context: AgentToolContext, reason: string): MutationProposal {
  const state = context.store.getState(context.runId);
  const proposal = state.pendingMutationProposal;
  if (!proposal) throw new AgentToolError("NO_PENDING_MUTATION", "No pending mutation proposal is waiting for approval.");
  const rejected = updateProposal(proposal, {
    status: "rejected",
    rejectedAt: new Date().toISOString(),
    failureReason: reason
  });
  storeProposal(context, rejected);
  context.store.updateRun(context.runId, {
    status: "needs_user_input",
    phase: "planning_decomposition",
    pendingMutationProposal: undefined,
    pendingChangeSet: undefined,
    lastToolResult: {
      toolName: "approval",
      ok: false,
      error: { code: "MUTATION_REJECTED", message: reason },
      projectChanged: false,
      validation: rejected.validation,
      mutationProposal: proposalSummary(rejected),
      emittedEventIds: []
    }
  });
  context.emit({
    type: "mutation_rejected",
    phase: "previewing_mutation",
    title: "Mutation proposal rejected",
    message: reason,
    patch: rejected.changeSet,
    metadata: { proposalId: rejected.id, status: rejected.status }
  });
  return rejected;
}

export function proposalSummary(
  proposal: MutationProposal
): Pick<MutationProposal, "id" | "status" | "title" | "summary" | "selectedChangeIds"> {
  return {
    id: proposal.id,
    status: proposal.status,
    title: proposal.title,
    summary: proposal.summary,
    selectedChangeIds: proposal.selectedChangeIds
  };
}

function applyProposalToBuilder(
  context: AgentToolContext,
  proposal: MutationProposal,
  selectedChangeIds: string[],
  approved = false
): MutationPipelineResult {
  const builder = context.builder;
  if (!builder) throw new AgentToolError("NO_DRAFT_PROJECT", "VDT builder session is not available for this run.");
  const beforeRevision = builder.getRevision();
  if (beforeRevision !== proposal.baseRevision) {
    const message = `Proposal revision ${proposal.baseRevision} is stale; current revision is ${beforeRevision}.`;
    const failed = updateProposal(proposal, {
      status: "failed",
      failureReason: message
    });
    storeProposal(context, failed);
    context.store.updateRun(context.runId, {
      pendingMutationProposal: undefined,
      pendingChangeSet: undefined
    });
    context.emit({
      type: "mutation_rejected",
      phase: "applying_graph",
      title: "Stale mutation proposal rejected",
      message,
      patch: failed.changeSet,
      metadata: {
        proposalId: failed.id,
        status: failed.status,
        expectedRevision: proposal.baseRevision,
        currentRevision: beforeRevision
      }
    });
    throw new AgentToolError("STALE_REVISION", message, {
      proposalId: failed.id,
      expectedRevision: proposal.baseRevision,
      currentRevision: beforeRevision
    });
  }
  const preview = prepareApplyPreview(context, proposal, selectedChangeIds);
  if (!approved && preview.risk.requiresApproval) {
    throw new AgentToolError("MUTATION_REVIEW_REQUIRED", "The current changes require approval.");
  }
  checkHost(context, preview, proposal.policy.requiresPreviewCheck);
  if (context.signal.aborted || builder.getRevision() !== beforeRevision) {
    throw new AgentToolError("STALE_REVISION", "The run stopped or changed before the selected changes could be applied.");
  }
  // A manual Context change can race an async tool, host review or approval.
  // Recheck on the shared apply path after all previews, just before writing.
  assertRunSkillSelectionCurrent(context);
  const result = builder.applyChangeSet(proposal.changeSet, new Set(selectedChangeIds));
  const afterRevision = builder.getRevision();

  if (afterRevision === beforeRevision) {
    const failed = updateProposal(proposal, {
      status: "failed",
      failureReason: result.warnings.map((warning) => warning.message).join("; ") || "Mutation could not be applied."
    });
    storeProposal(context, failed);
    context.store.updateRun(context.runId, {
      pendingMutationProposal: undefined,
      pendingChangeSet: undefined,
      validationState: failed.validation
    });
    context.emit({
      type: "mutation_rejected",
      phase: "applying_graph",
      title: "Mutation apply failed",
      message: failed.failureReason ?? "Mutation could not be applied.",
      patch: failed.changeSet,
      metadata: { proposalId: failed.id, status: failed.status }
    });
    throw new AgentToolError("MUTATION_APPLY_FAILED", failed.failureReason ?? "Mutation could not be applied.", {
      proposalId: failed.id
    });
  }

  const project = builder.getProject();
  const validation = summarizeValidation(builder.validate().validation);
  const calculation = validation.valid ? summarizeCalculation(calculateGraph(project)) : undefined;
  const applied = updateProposal(proposal, {
    status: "applied",
    appliedAt: new Date().toISOString(),
    selectedChangeIds,
    previewProject: project,
    validation,
    calculation
  });
  const progressiveBuild = updateProgressiveBuild(
    context.store.getState(context.runId).progressiveBuild,
    project,
    applied,
    context.store.getState(context.runId).request.options?.maxAutoDepth
  );
  storeProposal(context, applied);
  context.store.updateRun(context.runId, {
    status: "running",
    phase: "applying_graph",
    draftProject: project,
    pendingChangeSet: applied.changeSet,
    pendingMutationProposal: undefined,
    validationState: validation,
    progressiveBuild,
    ...(calculation ? { calculationState: calculation } : {})
  });
  context.emit({
    type: "mutation_applied",
    phase: "applying_graph",
    title: "Mutation proposal applied",
    message: applied.summary,
    patch: applied.changeSet,
    metadata: {
      proposalId: applied.id,
      status: applied.status,
      revision: afterRevision,
      selectedChangeIds
    }
  });
  context.emit({
    type: "graph_patch",
    phase: "applying_graph",
    title: applied.title,
    message: applied.summary,
    patch: applied.changeSet,
    metadata: {
      proposalId: applied.id,
      revision: afterRevision,
      nodeIds: applied.changeSet.additions.map((addition) => addition.nodeId),
      edgeIds: applied.changeSet.edgeChanges
        .filter((change) => change.action === "add")
        .map((change) => change.edge.id)
    }
  });
  return {
    proposal: applied,
    applied: true,
    revision: afterRevision,
    validation,
    ...(calculation ? { calculation } : {})
  };
}

function buildMutationProposal(input: {
  runId: string;
  project: VdtProject;
  baseRevision: number;
  input: ProposeMutationInput;
  selectedChangeIds: string[];
  previewProject: VdtProject;
  validation: ValidationStateSummary;
  calculation?: CalculationStateSummary | undefined;
  policy: MutationPolicy;
  scope?: ProgressiveMutationScope | undefined;
  proposalId: string;
}): MutationProposal {
  const proposal: MutationProposal = {
    id: input.proposalId,
    runId: input.runId,
    projectId: input.project.id,
    vdtId: input.project.rootNodeId || input.project.id,
    baseRevisionId: `builder:${input.baseRevision}`,
    baseRevision: input.baseRevision,
    source: input.input.source ?? "agent",
    title: input.input.title,
    summary: input.input.summary,
    changeSet: input.input.changeSet,
    selectedChangeIds: input.selectedChangeIds,
    previewProject: input.previewProject,
    validation: input.validation,
    status: "proposed",
    policy: input.policy,
    createdAt: new Date().toISOString()
  };
  if (input.calculation) proposal.calculation = input.calculation;
  if (input.scope) proposal.progressiveScope = input.scope;
  return proposal;
}

function updateProposal(
  proposal: MutationProposal,
  patch: Partial<MutationProposal>
): MutationProposal {
  const next: MutationProposal = { ...proposal, ...patch };
  return next;
}

function storeProposal(
  context: AgentToolContext,
  proposal: MutationProposal,
  options: { pending?: boolean | undefined } = {}
): void {
  const state = context.store.getState(context.runId);
  const existing = state.mutationProposals ?? [];
  const proposals = existing.some((candidate) => candidate.id === proposal.id)
    ? existing.map((candidate) => candidate.id === proposal.id ? proposal : candidate)
    : [...existing, proposal];
  context.store.updateRun(context.runId, {
    mutationProposals: proposals,
    ...(options.pending ? { pendingMutationProposal: proposal, pendingChangeSet: proposal.changeSet } : {})
  });
}

function mutationPolicyForRun(
  { options }: VdtAgentStartRequest,
  risk: MutationPreviewRisk
): MutationPolicy {
  if (options?.autoApplyPatches === true) {
    return {
      autoApply: true,
      askBeforeFirstPatch: options.askBeforeFirstPatch ?? false,
      requireApprovalForGraphStructure: risk.existingStructure,
      requireApprovalForFormulaChanges: risk.existingFormula,
      requireApprovalForDelete: risk.destructive
    };
  }
  return {
    ...defaultAgentMutationPolicy,
    ...(options?.askBeforeFirstPatch !== undefined ? { askBeforeFirstPatch: options.askBeforeFirstPatch } : {})
  };
}

function requiresApproval(
  policy: MutationPolicy,
  risk: MutationPreviewRisk,
  existing: MutationProposal[]
): boolean {
  return risk.requiresApproval || !policy.autoApply
    || (policy.askBeforeFirstPatch && existing.every((proposal) => proposal.status !== "applied"));
}

function progressiveScopeForMutation(
  project: VdtProject,
  changeSet: VdtChangeSet,
  targetNodeId?: string | undefined
): ProgressiveMutationScope | undefined {
  if (changeSet.additions.length === 0) return undefined;
  const parentIds = [...new Set(changeSet.additions.map((addition) => addition.parentNodeId))];
  const target = targetNodeId ?? (parentIds.length === 1 ? parentIds[0] : project.rootNodeId);
  if (!target) return undefined;
  return {
    targetNodeId: target,
    maxDepthDelta: 1,
    maxNodesPerLayer: defaultProgressiveBuildPolicy.maxNodesPerLayer,
    allowGrandchildrenInSingleMutation: false
  };
}

function validateProgressiveMutationScope(
  project: VdtProject,
  changeSet: VdtChangeSet,
  scope: ProgressiveMutationScope | undefined
): string | undefined {
  if (!scope) return undefined;
  if (changeSet.additions.length > scope.maxNodesPerLayer) {
    return `Mutation adds ${changeSet.additions.length} nodes, exceeding the one-layer limit of ${scope.maxNodesPerLayer}.`;
  }
  const parentIds = new Set(changeSet.additions.map((addition) => addition.parentNodeId));
  if (parentIds.size > 1) {
    return "One mutation can add children under only one target node.";
  }
  if (![...parentIds].every((parentId) => parentId === scope.targetNodeId)) {
    return `Mutation target must be "${scope.targetNodeId}".`;
  }
  const existingNodeIds = new Set(project.graph.nodes.map((node) => node.id));
  if (!existingNodeIds.has(scope.targetNodeId)) {
    return `Mutation target "${scope.targetNodeId}" does not exist.`;
  }
  const addedNodeIds = new Set(changeSet.additions.map((addition) => addition.nodeId));
  if (changeSet.additions.some((addition) => addedNodeIds.has(addition.parentNodeId))) {
    return "One mutation cannot add grandchildren; decompose the next layer in a separate proposal.";
  }
  if (
    changeSet.edgeChanges.some((change) =>
      change.action === "add" &&
      addedNodeIds.has(change.edge.sourceNodeId) &&
      addedNodeIds.has(change.edge.targetNodeId)
    )
  ) {
    return "One mutation cannot connect newly added nodes as parent and child in the same proposal.";
  }
  return undefined;
}

function updateProgressiveBuild(
  current: ProgressiveBuildState | undefined,
  project: VdtProject,
  proposal: MutationProposal,
  requestedMaxAutoDepth?: number | undefined
): ProgressiveBuildState {
  const childrenByParent = new Map<string, string[]>();
  for (const edge of project.graph.edges) {
    childrenByParent.set(edge.sourceNodeId, [...(childrenByParent.get(edge.sourceNodeId) ?? []), edge.targetNodeId]);
  }
  const depths = collectDepths(project, childrenByParent);
  const maxAutoDepth = current?.maxAutoDepth ?? requestedMaxAutoDepth ?? defaultProgressiveBuildPolicy.maxAutoDepth;
  const frontierNodeIds = project.graph.nodes
    .map((node) => node.id)
    .filter((nodeId) => (childrenByParent.get(nodeId)?.length ?? 0) === 0);
  const completedLayerNodeIds = new Set(current?.completedLayerNodeIds ?? []);
  if (proposal.progressiveScope?.targetNodeId) completedLayerNodeIds.add(proposal.progressiveScope.targetNodeId);
  const currentDepth = Math.max(0, ...depths.values());
  return {
    rootNodeId: project.rootNodeId,
    currentDepth,
    maxAutoDepth,
    completedLayerNodeIds: [...completedLayerNodeIds],
    frontierNodeIds,
    blockedNodeIds: current?.blockedNodeIds ?? []
  };
}

function collectDepths(project: VdtProject, childrenByParent?: Map<string, string[]>): Map<string, number> {
  const children = childrenByParent ?? new Map<string, string[]>();
  if (!childrenByParent) {
    for (const edge of project.graph.edges) {
      children.set(edge.sourceNodeId, [...(children.get(edge.sourceNodeId) ?? []), edge.targetNodeId]);
    }
  }
  const depths = new Map<string, number>();
  const visit = (nodeId: string, depth: number): void => {
    const previous = depths.get(nodeId);
    if (previous !== undefined && previous <= depth) return;
    depths.set(nodeId, depth);
    for (const childId of children.get(nodeId) ?? []) visit(childId, depth + 1);
  };
  if (project.rootNodeId) visit(project.rootNodeId, 0);
  return depths;
}

function collectChangeIds(changeSet: VdtChangeSet): string[] {
  return [
    ...changeSet.additions.map((entry) => entry.id),
    ...changeSet.updates.map((entry) => entry.id),
    ...changeSet.deletions.map((entry) => entry.id),
    ...changeSet.edgeChanges.map((entry) => entry.id),
    ...(changeSet.dataSourceChanges ?? []).map(entry => entry.id),
    ...(changeSet.dataMappingChanges ?? []).map(entry => entry.id),
    ...(changeSet.taxonomyChanges ?? []).map(entry => entry.id),
    ...(changeSet.workspaceChange ? [changeSet.workspaceChange.id] : [])
  ];
}

function normalizeChangeSetForApply(changeSet: VdtChangeSet): VdtChangeSet {
  if (changeSet.additions.length === 0 || changeSet.edgeChanges.length === 0) return changeSet;
  const implicitEdges = new Set(changeSet.additions.map((addition) => `${addition.parentNodeId}->${addition.nodeId}`));
  const edgeChanges = changeSet.edgeChanges.filter((change) => {
    if (change.action !== "add") return true;
    return !implicitEdges.has(`${change.edge.sourceNodeId}->${change.edge.targetNodeId}`);
  });
  if (edgeChanges.length === changeSet.edgeChanges.length) return changeSet;
  return {
    ...changeSet,
    edgeChanges
  };
}
