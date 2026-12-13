import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  applyInputValueOperation,
  constructionNodeUpdateTypes,
  evaluateModelReadiness,
  extractFormulaReferences,
  plannedAdditionCandidates,
  plannedFactorNodeTypes,
  plannedFormulaTargets,
  plannedOrphanLinks,
  prepareEdgeEdit,
  parseValidationUnit,
  readNodeBaselineValue,
  hasTypedDecompositionRelationship,
  readDecompositionAssumptions,
  serializeFormulaTokens,
  stableSnakeId,
  tokenizeFormula,
  uniqueId,
  type InputValueCommand,
  type VdtBuilderSession,
  type VdtChangeSet,
  type VdtEdge,
  type VdtEdgeRelation,
  type VdtNode,
  type VdtNodeAddition,
  type VdtNodePatch,
  type VdtProject
} from "@vdt-studio/vdt-core";
import { defaultProgressiveBuildPolicy, proposeAndMaybeApplyMutation } from "../mutation-pipeline";
import { requiresDerivedRootForRun, unboundQuotedFormulaFacts } from "../model-acceptance-contract";
import { constructionFinishEvidence, constructionSourceFacts, isRunCreatedInputLeaf, matchesQuotedSourceUnit, sourceBindingIssue } from "../construction-source-facts";
import { literalUserNumberSpans, normalizeQuotedInputUnit } from "../value-provenance-contract";
import { AgentToolError, isAgentToolError, type AgentTool, type AgentToolContext, type ToolRegistry } from "../tool-registry";
import type { VdtAgentRunState } from "../types";
import { summarizeCalculation, summarizeValidation } from "../summaries";
import { cloneBuilder, combineChangeSets, requireBuilder, requireChangeSet, wrapBuilderError } from "./builder-mutation-utils";
import { assertUserProvidedValueGrounded, groundedQuotedInputUnit, quoteGroundsValue, runHasUserAnswerForNode } from "./value-provenance";
import { requirePlannedAdditions } from "./hierarchy-tools";

const nodeTypeSchema = z.enum(["root_kpi", "calculated", "input", "assumption", "external_factor", "data_mapped"]);
const nodeStatusSchema = z.enum([
  "ai_suggested",
  "accepted",
  "edited",
  "rejected",
  "needs_data",
  "formula_issue",
  "unit_issue",
  "assumption",
  "external_factor"
]);
const edgeRelationSchema = z.enum([
  "positive_driver",
  "negative_driver",
  "multiplicative_driver",
  "divisive_driver",
  "additive_component",
  "subtractive_component",
  "contextual_influence",
  "formula_dependency"
]);

function normalizeEnumText(value: unknown): string | undefined {
  return typeof value === "string"
    ? value.trim().toLowerCase().replace(/[\s-]+/g, "_")
    : undefined;
}

function normalizeNodeType(value: unknown): unknown {
  const normalized = normalizeEnumText(value);
  if (!normalized) return value;
  if (nodeTypeSchema.options.includes(normalized as never)) return normalized;
  if (edgeRelationSchema.options.includes(normalized as never)) {
    throw new AgentToolError(
      "ENUM_FIELD_MISMATCH",
      `Node field "type" received edge relation "${normalized}". Use a node type such as "input" and pass "${normalized}" in the "relation" field.`,
      {
        field: "type",
        received: normalized,
        expected: nodeTypeSchema.options,
        relationField: "relation"
      }
    );
  }
  if (["driver", "factor", "lever", "input_driver", "input_kpi", "variable"].includes(normalized)) return "input";
  if (["calculation", "calculated_kpi", "computed", "derived", "formula", "formula_node"].includes(normalized)) return "calculated";
  if (["root", "kpi", "root_metric", "root_driver"].includes(normalized)) return "root_kpi";
  if (["external", "context", "external_driver"].includes(normalized)) return "external_factor";
  if (["data", "mapped", "data_source", "data_mapped_node"].includes(normalized)) return "data_mapped";
  return value;
}

function normalizeEdgeRelation(value: unknown): unknown {
  const normalized = normalizeEnumText(value);
  if (!normalized) return value;
  if (edgeRelationSchema.options.includes(normalized as never)) return normalized;
  if (["determines", "drives", "driver", "influences", "contributes", "affects", "impacts"].includes(normalized)) {
    return "positive_driver";
  }
  if (["multiply", "multiplies", "multiplier", "factor", "multiplicative"].includes(normalized)) return "multiplicative_driver";
  if (["divides", "denominator", "inverse", "divisive"].includes(normalized)) return "divisive_driver";
  if (["adds", "addition", "component", "part", "additive", "additive_driver"].includes(normalized)) return "additive_component";
  if (["subtracts", "reduction", "reduces", "negative", "decreases"].includes(normalized)) return "negative_driver";
  if (["dependency", "formula", "formula_reference", "depends_on"].includes(normalized)) return "formula_dependency";
  return value;
}

const nodeTypeInputSchema = z.preprocess(normalizeNodeType, nodeTypeSchema);
const edgeRelationInputSchema = z.preprocess(normalizeEdgeRelation, edgeRelationSchema);
const nullToUndefined = (value: unknown): unknown => value === null ? undefined : value;
const optionalInput = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(nullToUndefined, schema.optional());
const valueStatusSchema = z.enum([
  "unknown",
  "user_provided_value",
  "default_assumption",
  "calculated",
  "partially_calculable"
]);
const valueSourceSchema = z.object({
  sourceTier: optionalInput(z.string().max(120)),
  confidence: optionalInput(z.string().max(80)),
  catalogRef: optionalInput(z.string().max(240)),
  acceptedByUserInDialog: optionalInput(z.boolean()),
  editableInDialog: optionalInput(z.boolean()),
  note: optionalInput(z.string().max(500)),
  range: optionalInput(z.tuple([z.number().finite(), z.number().finite()]))
}).strict();

const isRelationshipNote = (note: string) =>
  hasTypedDecompositionRelationship(note) || readDecompositionAssumptions({ assumptions: [note] }).length > 0;
function appendInputAssumption(existing: string[], note: string): string[] {
  const ordinary = existing.filter(candidate => !isRelationshipNote(candidate));
  const relationships = existing.filter(isRelationshipNote);
  return [...[...new Set([...ordinary, note])].slice(-20), ...relationships];
}

const ordinaryAssumptionSchema = z.string().max(300).refine(note => !isRelationshipNote(note),
  "Use vdt.record_decomposition_assumption for relationship evidence.");

const nodePatchSchema = z.object({
  name: optionalInput(z.string().min(1).max(200)),
  description: optionalInput(z.string().max(1_000)),
  type: optionalInput(nodeTypeInputSchema),
  unit: optionalInput(z.string().max(80)),
  formula: optionalInput(z.string().max(500)),
  baselineValue: optionalInput(z.number().finite()),
  value: optionalInput(z.number().finite()),
  valueStatus: optionalInput(valueStatusSchema),
  valueSource: optionalInput(valueSourceSchema),
  status: optionalInput(nodeStatusSchema),
  assumptions: optionalInput(z.array(ordinaryAssumptionSchema).max(20)),
  tags: optionalInput(z.array(z.string().max(80)).max(20)),
  controllability: optionalInput(z.enum(["high", "medium", "low", "none"])),
  materiality: optionalInput(z.enum(["high", "medium", "low", "unknown"]))
}).strict();

const vdtNodeIdSchema = z.string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Node ids must be valid formula identifiers.");

const instantiateNodeOverrideSchema = nodePatchSchema.extend({
  nodeId: optionalInput(vdtNodeIdSchema),
  relation: optionalInput(edgeRelationInputSchema),
  aiRationale: optionalInput(z.string().max(800))
}).strict();

const MAX_SUBTREE_OVERRIDES = 200;
const instantiateSubtreeInputSchema = z.object({
  sourceRootNodeId: z.string().min(1).max(160),
  targetParentNodeId: z.string().min(1).max(160),
  overrides: optionalInput(
    z.record(z.string().min(1).max(160), instantiateNodeOverrideSchema)
      .refine((value) => Object.keys(value).length <= MAX_SUBTREE_OVERRIDES, "At most 200 node overrides are allowed.")
      .meta({ maxProperties: MAX_SUBTREE_OVERRIDES })
  )
}).strict();

type InstantiateNodeOverride = z.infer<typeof instantiateNodeOverrideSchema>;

export function createVdtBuilderTools(): AgentTool[] {
  return [
    createDraftTool,
    addDriverTool,
    addDriversBatchTool,
    instantiateSubtreeTool,
    addEdgeTool,
    editEdgeTool,
    updateNodeTool,
    setInputValuesBatchTool,
    deleteNodeTool,
    setFormulaTool,
    validateTool,
    layoutTool,
    calculateTool
  ];
}

const addDriverInputSchema = z.object({
  parentNodeId: z.string().min(1).max(160),
  nodeId: optionalInput(z.string().max(160)),
  name: z.string().min(1).max(200),
  type: optionalInput(nodeTypeInputSchema),
  unit: optionalInput(z.string().max(80)),
  relation: optionalInput(edgeRelationInputSchema),
  formula: optionalInput(z.string().max(500)),
  baselineValue: optionalInput(z.number().finite()),
  description: optionalInput(z.string().max(1_000)),
  aiRationale: optionalInput(z.string().max(800)),
  assumptions: optionalInput(z.array(ordinaryAssumptionSchema).max(20))
});

type AddDriverToolInput = z.infer<typeof addDriverInputSchema>;

function assertNewDriverId(input: AddDriverToolInput, nodeIds: ReadonlySet<string>): void {
  // Non-Latin names share the builder's fallback base ("driver"). They are
  // distinct names, not attempts to write an existing ID; retain automatic
  // unique IDs for callers that did not supply an identifier.
  if (input.nodeId === undefined && !/[a-z0-9]/i.test(input.name)) return;
  const candidate = stableSnakeId(input.nodeId ?? input.name, "driver");
  if (!nodeIds.has(candidate)) return;
  throw new AgentToolError(
    "NODE_ID_EXISTS",
    `Node id "${candidate}" already exists. To fill its value or formula, use vdt.update_node or vdt.set_formula on that exact nodeId; adding another driver does not update it. Use a distinct explicit nodeId only for a genuinely separate quantity.`,
    { nodeId: candidate }
  );
}

function requireDedicatedFormulaTool(context: AgentToolContext, formula: string | undefined, nodeId?: string): void {
  if (context.requirePlanOperands && formula !== undefined) {
    throw new AgentToolError("FORMULA_TOOL_REQUIRED", "Use vdt.set_formula for construction formulas once the planned operands exist.", { nodeId });
  }
}

const createDraftTool: AgentTool = {
  name: "vdt.create_draft",
  description: "Create a draft VDT project and root KPI node.",
  inputSchema: z.object({
    projectTitle: z.string().min(1).max(240),
    rootKpi: z.string().min(1).max(200),
    unit: optionalInput(z.string().max(80)),
    timePeriod: optionalInput(z.string().max(80)),
    industry: optionalInput(z.string().max(160)),
    businessContext: optionalInput(z.string().max(2_000)),
    goal: optionalInput(z.string().max(1_000)),
    replaceExisting: optionalInput(z.boolean())
  }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const existing = builder.getProject();
    if (existing.graph.nodes.length > 0 && input.replaceExisting !== true) {
      throw new AgentToolError("DRAFT_ALREADY_EXISTS", "Draft project already exists. Pass replaceExisting=true to replace it.");
    }
    const protectedBrief = protectedBriefFromRun(context);
    if (protectedBrief.rootKpi && !sameVisibleValue(input.rootKpi, protectedBrief.rootKpi)) {
      throw new AgentToolError(
        "VISIBLE_BRIEF_CONFLICT",
        `Draft root KPI "${input.rootKpi}" conflicts with the visible brief root KPI "${protectedBrief.rootKpi}". Ask the user before changing scope.`
      );
    }
    const result = builder.createDraft({
      ...input,
      ...(protectedBrief.rootKpi ? { rootKpi: protectedBrief.rootKpi, projectTitle: `${protectedBrief.rootKpi} Driver Model` } : {}),
      ...(protectedBrief.unit ? { unit: protectedBrief.unit } : {}),
      ...(protectedBrief.timePeriod ? { timePeriod: protectedBrief.timePeriod } : {})
    });
    const validation = summarizeValidation(builder.validate().validation);
    context.store.updateRun(context.runId, {
      draftProject: result.project,
      validationState: validation
    });
    context.emit({
      type: "graph_patch",
      phase: "building_graph",
      title: "Draft root created",
      message: result.event.message,
      metadata: { revision: result.revision, rootNodeId: result.project.rootNodeId }
    });
    return { projectId: result.project.id, rootNodeId: result.project.rootNodeId, revision: result.revision, validation };
  }
};

const addDriverTool: AgentTool = {
  name: "vdt.add_driver",
  description: "Add one driver node and edge under an existing parent node.",
  inputSchema: addDriverInputSchema,
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    requireDedicatedFormulaTool(context, input.formula, input.nodeId);
    requirePlannedAdditions(context, [input]);
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const nodeIds = new Set(project.graph.nodes.map((node) => node.id));
    if (!nodeIds.has(input.parentNodeId)) {
      throw new AgentToolError("PARENT_NOT_FOUND", `Parent node "${input.parentNodeId}" was not found.`);
    }
    assertNewDriverId(input, nodeIds);
    const previewBuilder = cloneBuilder(context);
    const result = previewBuilder.addDriver(input);
    const changeSet = requireChangeSet(result.changeSet);
    const nodeId = result.changeSet?.additions[0]?.nodeId ?? input.nodeId ?? input.name;
    const edgeId = result.changeSet?.edgeChanges[0]?.action === "add"
      ? result.changeSet.edgeChanges[0].edge.id
      : "";
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Driver added",
      summary: result.event.message,
      changeSet,
      targetNodeId: input.parentNodeId
    });
    return {
      nodeId,
      edgeId,
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const addDriversBatchTool: AgentTool = {
  name: "vdt.add_drivers_batch",
  description: `Add 2 to ${defaultProgressiveBuildPolicy.maxNodesPerLayer} sibling driver nodes under one parent in one visible layer, optionally setting that parent's explicit formula atomically. For exactly one driver, use vdt.add_driver with the driver's fields directly; do not wrap one driver in a batch.`,
  inputSchema: z.object({
    drivers: z.array(addDriverInputSchema).min(2).max(defaultProgressiveBuildPolicy.maxNodesPerLayer),
    parentFormula: optionalInput(z.string().min(1).max(500))
  }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    requirePlannedAdditions(context, input.drivers);
    const builder = requireBuilder(context.builder);
    const drivers = input.drivers as AddDriverToolInput[];
    const parentNodeIds = new Set(drivers.map((driver) => driver.parentNodeId));
    if (parentNodeIds.size > 1) {
      throw new AgentToolError("MUTATION_SCOPE_VIOLATION", "Batch driver mutations must add one visible layer under a single parent node.");
    }
    const targetNodeId = drivers[0]?.parentNodeId;
    if (!targetNodeId) throw new AgentToolError("INVALID_TOOL_ARGS", "At least one driver is required.");
    requireDedicatedFormulaTool(context, input.parentFormula, targetNodeId);
    const previewBuilder = cloneBuilder(context);
    const added: Array<{ nodeId: string; edgeId: string; parentNodeId: string; name: string }> = [];
    const changeSets: VdtChangeSet[] = [];

    for (const driver of drivers) {
      requireDedicatedFormulaTool(context, driver.formula, driver.nodeId);
      const project = previewBuilder.getProject();
      const nodeIds = new Set(project.graph.nodes.map((node) => node.id));
      if (!nodeIds.has(driver.parentNodeId)) {
        throw new AgentToolError("PARENT_NOT_FOUND", `Parent node "${driver.parentNodeId}" was not found.`);
      }
      assertNewDriverId(driver, nodeIds);
      const result = previewBuilder.addDriver(driver);
      changeSets.push(requireChangeSet(result.changeSet));
      const nodeId = result.changeSet?.additions[0]?.nodeId ?? driver.nodeId ?? driver.name;
      const edgeId = result.changeSet?.edgeChanges[0]?.action === "add"
        ? result.changeSet.edgeChanges[0].edge.id
        : "";
      added.push({ nodeId, edgeId, parentNodeId: driver.parentNodeId, name: driver.name });
    }

    if (input.parentFormula) {
      const previewProject = previewBuilder.getProject();
      assertFormulaReferencesIfPresent(previewProject, input.parentFormula, targetNodeId);
      const formulaResult = previewBuilder.setFormula({
        nodeId: targetNodeId,
        formula: input.parentFormula
      });
      changeSets.push(requireChangeSet(formulaResult.changeSet));
    }

    const summary = [
      `Added ${added.length} drivers: ${added.map((driver) => `"${driver.name}"`).join(", ")}.`,
      input.parentFormula ? `Set the explicit formula for "${targetNodeId}" in the same atomic change.` : undefined
    ].filter(Boolean).join(" ");
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Drivers added",
      summary,
      changeSet: combineChangeSets(changeSets, context),
      targetNodeId
    });
    return {
      nodeIds: added.map((driver) => driver.nodeId),
      edgeIds: added.map((driver) => driver.edgeId),
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const instantiateSubtreeTool: AgentTool = {
  name: "vdt.instantiate_subtree",
  description: "Clone one deterministic non-root subtree under an existing parent, with new node ids, source-id-keyed overrides, and internal formula-reference remapping.",
  inputSchema: instantiateSubtreeInputSchema,
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const nodesById = new Map(project.graph.nodes.map((node) => [node.id, node]));
    const sourceRoot = nodesById.get(input.sourceRootNodeId);
    if (!sourceRoot) {
      throw new AgentToolError("SOURCE_NOT_FOUND", `Source subtree root "${input.sourceRootNodeId}" was not found.`);
    }
    if (!nodesById.has(input.targetParentNodeId)) {
      throw new AgentToolError("PARENT_NOT_FOUND", `Target parent node "${input.targetParentNodeId}" was not found.`);
    }
    if (sourceRoot.id === project.rootNodeId || sourceRoot.type === "root_kpi") {
      throw new AgentToolError("SOURCE_ROOT_NOT_CLONEABLE", "The project root cannot be instantiated as a child subtree.");
    }

    const discovered = discoverDeterministicSubtree(project, sourceRoot.id);
    const sourceNodeIds = new Set(discovered.orderedNodeIds);
    if (sourceNodeIds.has(input.targetParentNodeId)) {
      throw new AgentToolError(
        "TARGET_INSIDE_SOURCE_SUBTREE",
        `Target parent "${input.targetParentNodeId}" is inside source subtree "${sourceRoot.id}".`
      );
    }

    const overrides = input.overrides ?? {};
    const unknownOverrideIds = Object.keys(overrides).filter((sourceNodeId) => !sourceNodeIds.has(sourceNodeId));
    if (unknownOverrideIds.length > 0) {
      throw new AgentToolError(
        "UNKNOWN_SUBTREE_OVERRIDE",
        `Overrides reference nodes outside the source subtree: ${unknownOverrideIds.join(", ")}.`,
        { sourceRootNodeId: sourceRoot.id, unknownSourceNodeIds: unknownOverrideIds }
      );
    }

    const sourceToTargetNodeIds = allocateSubtreeNodeIds(
      discovered.orderedNodeIds,
      nodesById,
      overrides,
      new Set(nodesById.keys()),
      sourceRoot.id
    );
    const additions = discovered.orderedNodeIds.map((sourceNodeId, index) => {
      const sourceNode = nodesById.get(sourceNodeId)!;
      const override = overrides[sourceNodeId];
      const incomingEdge = discovered.incomingEdgeByNodeId.get(sourceNodeId)!;
      const targetNodeId = sourceToTargetNodeIds[sourceNodeId]!;
      const parentNodeId = sourceNodeId === sourceRoot.id
        ? input.targetParentNodeId
        : sourceToTargetNodeIds[incomingEdge.sourceNodeId]!;
      const formula = remapSubtreeFormula(
        override?.formula ?? sourceNode.formula,
        sourceNodeId,
        sourceNodeIds,
        sourceToTargetNodeIds
      );
      const type = override?.type ?? sourceNode.type;
      if (type === "root_kpi") {
        throw new AgentToolError(
          "CLONED_NODE_TYPE_INVALID",
          `Cloned node "${sourceNodeId}" cannot have type "root_kpi".`
        );
      }
      return subtreeAddition({
        id: `instantiate_${index + 1}_${targetNodeId}`,
        context,
        sourceNode,
        override,
        nodeId: targetNodeId,
        parentNodeId,
        relation: override?.relation ?? incomingEdge.relation,
        formula
      });
    });
    const statusUpdates = discovered.orderedNodeIds.flatMap((sourceNodeId, index) => {
      const status = overrides[sourceNodeId]?.status;
      if (!status) return [];
      return [{
        id: `instantiate_status_${index + 1}_${sourceToTargetNodeIds[sourceNodeId]}`,
        nodeId: sourceToTargetNodeIds[sourceNodeId]!,
        patch: { status }
      }];
    });
    const changeSet: VdtChangeSet = {
      id: `changeset_${context.runId}_instantiate_${builder.getRevision() + 1}`,
      taskType: "generate_tree",
      backendId: context.getRun().request.providerId,
      createdAt: new Date().toISOString(),
      additions,
      updates: statusUpdates,
      deletions: [],
      edgeChanges: [],
      assumptions: [],
      questions: [],
      warnings: []
    };
    const targetRootNodeId = sourceToTargetNodeIds[sourceRoot.id]!;
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Subtree instantiated",
      summary: `Instantiated ${additions.length} nodes from "${sourceRoot.name}" under "${input.targetParentNodeId}".`,
      changeSet,
      targetNodeId: input.targetParentNodeId,
      allowSkillDefinedDepth: true
    });
    return {
      sourceRootNodeId: sourceRoot.id,
      targetRootNodeId,
      sourceToTargetNodeIds,
      nodeIds: additions.map((addition) => addition.nodeId),
      edgeIds: additions.map((addition) => `edge_${addition.parentNodeId}_${addition.nodeId}`),
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const addEdgeTool: AgentTool = {
  name: "vdt.add_edge",
  description: "Add one visual or formula-dependency edge between existing nodes.",
  inputSchema: z.object({
    sourceNodeId: z.string().min(1).max(160),
    targetNodeId: z.string().min(1).max(160),
    relation: edgeRelationInputSchema,
    label: optionalInput(z.string().max(120))
  }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const nodeIds = new Set(project.graph.nodes.map((node) => node.id));
    if (!nodeIds.has(input.sourceNodeId)) throw new AgentToolError("SOURCE_NOT_FOUND", `Source node "${input.sourceNodeId}" was not found.`);
    if (!nodeIds.has(input.targetNodeId)) throw new AgentToolError("TARGET_NOT_FOUND", `Target node "${input.targetNodeId}" was not found.`);
    const hasPlan = project.graph.nodes.some((node) => node.id === project.rootNodeId && node.decompositionPlan);
    if (context.requirePlanOperands || (context.requireDecompositionPlan && hasPlan)) {
      const links = plannedOrphanLinks(project);
      if (!links.some(({ nodeId, parentNodeId, kind }) => nodeId === input.targetNodeId && parentNodeId === input.sourceNodeId
        && (kind === "context") === (input.relation === "contextual_influence"))) {
        throw new AgentToolError("CONSTRUCTION_EDGE_NOT_ADMITTED", "A construction link can restore only an orphan to its declared parent with the planned relation kind. Driver additions already create visual links. Use vdt.reparent_branch to change the primary parent, and sharedWith in the plan plus vdt.set_formula for extra formula users.", {
          sourceNodeId: input.sourceNodeId, targetNodeId: input.targetNodeId,
          orphanLinks: links.slice(0, 12).map(({ nodeId, parentNodeId, kind }) => ({ nodeId, parentNodeId, kind }))
        });
      }
    }
    const edit = prepareEdgeEdit(project, { kind: "add", ...input }, {
      id: `edge_add_${builder.getRevision()}`,
      backendId: context.getRun().request.providerId,
      createdAt: new Date().toISOString()
    }, { aiGenerated: true });
    if (!edit.ok) throw new AgentToolError(edit.code, edit.message);
    const { edgeId, changeSet } = edit;
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Edge added",
      summary: `Added edge "${edgeId}".`,
      changeSet,
      targetNodeId: input.sourceNodeId
    });
    return {
      edgeId,
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const editEdgeTool: AgentTool = {
  name: "vdt.edit_edge",
  description: "Change the relation or remove a link by its edge ID without changing any KPI formula. The draft must remain reachable and cycle-free.",
  inputSchema: z.object({
    kind: z.enum(["set_relation", "remove"]),
    edgeId: z.string().min(1).max(500),
    relation: optionalInput(edgeRelationSchema).describe("Required for set_relation. Omit for remove.")
  }).strict(),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "repairing_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    if (input.kind === "set_relation" ? !input.relation : input.relation !== undefined) {
      throw new AgentToolError("INVALID_EDGE_EDIT", "Set relation requires a relation. Remove accepts only an edge ID.");
    }
    const edit = prepareEdgeEdit(project, input.kind === "remove" ? {
      kind: "remove", edgeId: input.edgeId
    } : { kind: "set_relation", edgeId: input.edgeId, relation: input.relation }, {
      id: `edge_edit_${builder.getRevision()}`,
      backendId: context.getRun().request.providerId,
      createdAt: new Date().toISOString()
    });
    if (!edit.ok) throw new AgentToolError(edit.code, edit.message);
    const root = project.graph.nodes.find(node => node.id === project.rootNodeId);
    if (context.requirePlanOperands || (context.requireDecompositionPlan && root?.decompositionPlan)) {
      const primary = root?.decompositionPlan?.nodes.find(entry =>
        entry.nodeId === edit.targetNodeId && entry.parentNodeId === edit.sourceNodeId);
      if (primary) {
        const expectsContext = primary.kind === "context";
        const retainsPrimaryRelation = input.kind === "remove" ? project.graph.edges.some(edge =>
          edge.id !== edit.edgeId && edge.sourceNodeId === edit.sourceNodeId && edge.targetNodeId === edit.targetNodeId
            && (edge.relation === "contextual_influence") === expectsContext
        ) : (input.relation === "contextual_influence") === expectsContext;
        if (!retainsPrimaryRelation) {
          throw new AgentToolError("CONSTRUCTION_EDGE_NOT_ADMITTED", "Preserve the declared primary link and its contextual or mathematical kind. Revise the plan and reparent the branch if its primary parent has changed.");
        }
      }
    }
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: input.kind === "remove" ? "Link removed" : "Link relation changed",
      summary: `Edited link "${edit.edgeId}".`,
      changeSet: edit.changeSet,
      targetNodeId: edit.sourceNodeId
    });
    return { edgeId: edit.edgeId, revision: mutation.revision, validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status } };
  }
};

function isAgentOwnedConstructionLeaf(state: VdtAgentRunState, project: VdtProject, node: VdtNode): boolean {
  return isRunCreatedInputLeaf(state, project, node)
    && (node.status === "ai_suggested" || node.status === "accepted")
    && !state.manualChanges.some(({ change }) => change.nodeId === node.id
      || change.kind === "project_replaced" || change.kind === "change_set_applied");
}

function sourceUnitCorrection(
  context: AgentToolContext, project: VdtProject, node: VdtNode,
  evidence: { value?: number | undefined; quote?: string | undefined },
  proposedUnit = node.unit, sourceUnit?: string
) {
  const state = context.store.getState(context.runId);
  if (node.status !== "ai_suggested" || Number.isFinite(node.baselineValue ?? node.value)
    || !isAgentOwnedConstructionLeaf(state, project, node)) return undefined;
  const unit = sourceUnit ?? groundedQuotedInputUnit(context, evidence, state.visibleContext.brief.unit);
  return provisionalSourceUnitCorrection(node.id, proposedUnit, unit, context.requirePlanOperands || context.requireDecompositionPlan);
}

function provisionalSourceUnitCorrection(nodeId: string, current: string | undefined, unit: string | undefined, normalizeAlias = false) {
  if (!unit) return undefined;
  const currentUnit = current?.trim();
  if (currentUnit?.toUpperCase() === unit.toUpperCase()) return undefined;
  const equivalentAlias = normalizeAlias && currentUnit && matchesQuotedSourceUnit(currentUnit, unit)
    && JSON.stringify(parseValidationUnit(currentUnit, true)) !== JSON.stringify(parseValidationUnit(normalizeQuotedInputUnit(currentUnit), true));
  const [numerator = unit, denominator] = unit.split("/");
  const rateBasisOnly = denominator === "h" && /^(?:cycle|lift)$/.test(numerator) && matchesQuotedSourceUnit(currentUnit, denominator);
  const replicatedMachineCount = unit === "1" && (matchesQuotedSourceUnit(currentUnit, "count")
    || /^(?:machines?|loaders?|excavators?|shovels?|машин(?:а|ы)?|экскаватор(?:а|ов|ы)?|погрузчик(?:а|ов|и)?)$/iu.test(currentUnit ?? ""));
  const provisional = equivalentAlias || replicatedMachineCount || (unit === "%" ? /^(1|fraction|ratio|decimal(?: fraction)?)$/i.test(currentUnit ?? "")
    : rateBasisOnly || (denominator !== undefined && matchesQuotedSourceUnit(currentUnit, numerator)));
  if (currentUnit && !provisional) return undefined;
  return { nodeId, previousUnit: currentUnit || null, unit };
}

function assertDraftEstimateAllowed(context: AgentToolContext, nodeId: string): void {
  if (context.getRun().request.options?.continueWithAssumptions === false) {
    throw new AgentToolError("ASSUMPTIONS_NOT_AUTHORIZED",
      `The user did not authorize an estimate for "${nodeId}". Use grounded source values and exact formulas or file queries for derived quantities. Ask only for a genuinely missing fact.`);
  }
}

function inputValuePatch(context: AgentToolContext, project: VdtProject, command: InputValueCommand): VdtNodePatch {
  const operation = applyInputValueOperation(project, command, {
    operationId: `${context.runId}:input:${command.nodeId}`,
    now: new Date().toISOString()
  });
  if (operation.status === "error") throw new AgentToolError(operation.code, operation.message);
  return operation.patch;
}

function appliedSelectedBaselineReplay(
  context: AgentToolContext, project: VdtProject, node: VdtNode,
  requested: VdtNodePatch, patch: VdtNodePatch, revision: number
) {
  const value = requested.baselineValue;
  if (node.type !== "input" || node.goalSeek || node.formula?.trim() || value === undefined
    || Object.entries(requested).some(([key, argument]) => key !== "baselineValue" && argument !== undefined)
    || node.baselineValue !== value || node.value !== value) return;

  const state = context.store.getState(context.runId);
  if (state.status !== "running" || state.pendingMutationProposal || state.pendingPlan
    || state.request.mode !== "continue_project" || state.request.input.selectedNodeId !== node.id) return;
  const prior = state.mutationProposals?.at(-1);
  if (prior?.status !== "applied" || prior.source !== "agent" || prior.policy.autoApply
    || prior.runId !== context.runId || prior.projectId !== project.id || prior.vdtId !== (project.rootNodeId || project.id)
    || prior.baseRevision !== revision - 1 || prior.baseRevisionId !== `builder:${prior.baseRevision}`) return;
  if (state.pendingChangeSet && !isDeepStrictEqual(state.pendingChangeSet, prior.changeSet)) return;

  const { updates, workspaceChange, ...changes } = prior.changeSet;
  // Keep this exact replay check closed to any other change-set collection,
  // including data sources, mappings, taxonomy and metadata collections.
  if (updates.length !== 1 || workspaceChange
    || Object.values(changes).some(change => Array.isArray(change) && change.length > 0)) return;
  const [update] = updates;
  if (!update || update.nodeId !== node.id
    || prior.selectedChangeIds.length !== 1 || prior.selectedChangeIds[0] !== update.id) return;
  const normalizedPatch = (value: VdtNodePatch) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
  const baselinePatch = { baselineValue: value, value, status: node.status };
  if (!isDeepStrictEqual(normalizedPatch(patch), baselinePatch)
    || !isDeepStrictEqual(normalizedPatch(update.patch), baselinePatch)
    || !isDeepStrictEqual(prior.previewProject, project)) return;
  // The applied proposal and current builder state establish a local no-op.
  // Durable approval and saved-head verification still belong to the Gateway.
  return prior.id;
}

// A matching answer can authorize a write without proving the supplied note.
// Only classify evidence when the quote identifies one complete number in
// this run's user text. The initial instruction can mirror the brief.
function uniqueUserQuote(state: VdtAgentRunState, note: string, value: number): string | undefined {
  if (literalUserNumberSpans(note).length !== 1) return;
  const { prompt, businessContext } = state.request.input;
  const sources = new Set([prompt?.trim(), businessContext?.trim()]);
  for (const message of state.chatMessages) {
    if (message.runId !== state.runId || message.role !== "user") continue;
    if (message.kind === "instruction" || (message.kind === "answer" && !message.answers?.length)) {
      sources.add(message.text?.trim());
    } else if (message.kind === "answer") {
      // A rendered answer may repeat the assistant's question and options.
      for (const answer of message.answers ?? []) {
        sources.add(answer.freeText?.trim());
        for (const field of Object.values(answer.fields ?? {})) if (typeof field === "string") sources.add(field.trim());
      }
    }
  }
  const quoted = [...note.matchAll(/["«“]([^"»”\n]+)["»”]/g)];
  const excerpt = quoted.length === 1 && ![...sources].some(text => text?.includes(note))
    ? quoted[0]![1]! : note;
  let found = false;
  for (const text of sources) {
    if (!text) continue;
    const start = text.indexOf(excerpt);
    if (start < 0) continue;
    if (found || start !== text.lastIndexOf(excerpt)) return;
    const end = start + excerpt.length;
    const spans = literalUserNumberSpans(text).filter(span => span.start < end && span.end > start);
    const span = spans[0];
    if (spans.length !== 1 || !span || span.start < start || span.end > end || span.value !== value) return;
    found = true;
  }
  return found ? excerpt : undefined;
}

function canonicalizeQuotedInput(
  context: AgentToolContext, project: VdtProject, node: VdtNode, patch: VdtNodePatch,
  sourceFacts: ReturnType<typeof constructionSourceFacts> | undefined
): void {
  const source = patch.valueSource;
  const value = patch.baselineValue ?? patch.value;
  if (patch.valueStatus !== "user_provided_value" || !source?.note || source.sourceTier === "user_input"
    || value === undefined || (patch.value !== undefined && patch.value !== value)
    || node.dataMapping || node.goalSeek || node.formula?.trim() || patch.formula?.trim()
    || (node.type !== "input" && node.type !== "external_factor") || (patch.type && patch.type !== node.type)
    || patch.status === "assumption" || patch.status === "rejected"
    || (node.valueStatus && node.valueStatus !== "unknown" && node.valueStatus !== "user_provided_value")) return;
  for (const evidence of [source, node.valueSource]) {
    if (evidence && (evidence.catalogRef !== undefined || evidence.acceptedByUserInDialog === false || evidence.range
      || !["", "user_input", "user_message", "user_provided", "user_provided_value"].includes(normalizeEnumText(evidence.sourceTier) ?? ""))) return;
  }
  const state = context.store.getState(context.runId);
  const answer = Object.hasOwn(state.answers, node.id) ? state.answers[node.id] : undefined;
  if (answer !== undefined && answer !== value && answer !== String(value)) return;
  const quote = uniqueUserQuote(state, source.note.trim(), value);
  if (!quote || !quoteGroundsValue(context, { value, quote: source.note })) return;
  const facts = sourceFacts ?? constructionSourceFacts(project, state);
  const { fact, ambiguous } = facts.resolve(value, quote);
  if (sourceBindingIssue(facts.bindings, { ...fact, nodeId: node.id }, patch.unit ?? node.unit, ambiguous)) return;
  // Construction bindings only include inputs added during this run.
  if (project.graph.nodes.some(other => other.id !== node.id && other.valueStatus === "user_provided_value"
    && (other.baselineValue ?? other.value) === value && other.valueSource?.note
    && facts.resolve(value, other.valueSource.note).fact.quote === fact.quote)) return;
  patch.valueSource = { ...source, sourceTier: "user_input" };
}

const updateNodeTool: AgentTool = {
  name: "vdt.update_node",
  description: "Update allowed fields on an existing node. Use patch.clearInputValue=true to remove its input value and provenance.",
  inputSchema: z.object({ nodeId: z.string().min(1), patch: nodePatchSchema.extend({
    clearInputValue: optionalInput(z.literal(true))
  }) }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const node = project.graph.nodes.find((candidate) => candidate.id === input.nodeId);
    if (!node) {
      throw new AgentToolError("NODE_NOT_FOUND", `Node "${input.nodeId}" was not found.`);
    }
    requireDedicatedFormulaTool(context, input.patch.formula, input.nodeId);
    if (input.nodeId === project.rootNodeId) {
      const protectedBrief = protectedBriefFromRun(context);
      if (input.patch.type && input.patch.type !== "root_kpi") {
        throw new AgentToolError("ROOT_TYPE_PROTECTED", "The root node type is protected by the visible brief.");
      }
      if (protectedBrief.rootKpi && input.patch.name && !sameVisibleValue(input.patch.name, protectedBrief.rootKpi)) {
        throw new AgentToolError(
          "VISIBLE_BRIEF_CONFLICT",
          `Root node rename "${input.patch.name}" conflicts with the visible brief root KPI "${protectedBrief.rootKpi}". Ask the user before changing scope.`
        );
      }
    }
    if (context.requirePlanOperands && input.patch.type && input.nodeId !== project.rootNodeId) {
      const root = project.graph.nodes.find(({ id }) => id === project.rootNodeId);
      const kind = root?.decompositionPlan?.nodes.find(({ nodeId }) => nodeId === node.id)?.kind;
      const allowedTypes = constructionNodeUpdateTypes(node, project.rootNodeId, kind);
      if (allowedTypes && !allowedTypes.includes(input.patch.type)) {
        const declaredTypes = kind && plannedFactorNodeTypes(kind);
        const sourceProtected = !declaredTypes || declaredTypes.includes(input.patch.type);
        throw new AgentToolError(sourceProtected ? "SOURCE_INPUT_TYPE_PROTECTED" : "PLANNED_NODE_KIND_MISMATCH",
          sourceProtected ? "Keep the sourced input in its measured role. Revise the decomposition plan around its existing type and value."
            : `Node ${node.id} is planned as ${kind}. Use a compatible type or revise the plan without changing its sourced inputs.`,
          { nodeId: node.id, plannedKind: kind, actualType: node.type, allowedTypes });
      }
    }
    assertFormulaReferencesIfPresent(project, input.patch.formula, input.nodeId);
    const requested: VdtNodePatch = input.patch.assumptions === undefined ? input.patch : {
      ...input.patch,
      assumptions: [...input.patch.assumptions, ...(node.assumptions ?? []).filter(isRelationshipNote)]
    };
    let patch: VdtNodePatch = { ...requested };
    if (requested.clearInputValue) {
      if (node.formula?.trim() || node.goalSeek || node.type === "calculated") {
        throw new AgentToolError("INPUT_VALUE_READ_ONLY", `Node "${node.id}" is calculated.`);
      }
      if (requested.value !== undefined || requested.baselineValue !== undefined
        || requested.valueStatus !== undefined || requested.valueSource !== undefined || requested.formula !== undefined
        || requested.type !== undefined || requested.status !== undefined) {
        throw new AgentToolError("CONFLICTING_INPUT_VALUE_EDIT", "Clear an input value separately from setting its value, provenance, status, type or formula.");
      }
      patch = { ...requested, ...inputValuePatch(context, project, { nodeId: node.id, value: null }) };
    } else {
      const value = requested.baselineValue ?? requested.value;
      const singleValue = requested.baselineValue === undefined || requested.value === undefined || requested.value === requested.baselineValue;
      if (!singleValue && requested.valueStatus === "user_provided_value") {
        throw new AgentToolError("CONFLICTING_INPUT_VALUE_EDIT", "A user-supplied measurement needs one value. Supply matching value and baselineValue or send only one.");
      }
      if (value !== undefined && singleValue && !node.goalSeek && !node.formula?.trim() && !requested.formula?.trim()
        && node.type !== "calculated" && requested.type !== "calculated") {
        const valuePatch = inputValuePatch(context, project, { nodeId: node.id, value, evidence: requested.valueSource });
        patch = {
          ...requested,
          ...valuePatch,
          valueStatus: requested.valueStatus ?? valuePatch.valueStatus,
          ...(requested.status ? { status: requested.status } : {})
        };
      }
    }
    const writesEstimate = patch.valueStatus === "default_assumption"
      || (patch.valueStatus === undefined && node.valueStatus === "default_assumption"
        && (patch.baselineValue !== undefined || patch.value !== undefined));
    if (writesEstimate && (patch.valueSource ?? node.valueSource)?.sourceTier !== "native_web_search") {
      assertDraftEstimateAllowed(context, node.id);
    }
    let correction: ReturnType<typeof sourceUnitCorrection>;
    const sourceFacts = context.requirePlanOperands || context.requireDecompositionPlan
      ? constructionSourceFacts(project, context.store.getState(context.runId)) : undefined;
    const checksSourceWrite = !patch.clearInputValue && sourceFacts?.inputIds.has(node.id) && (patch.valueStatus ?? node.valueStatus) === "user_provided_value"
      && (patch.valueStatus !== undefined || patch.value !== undefined || patch.baselineValue !== undefined
        || patch.valueSource !== undefined || patch.unit !== undefined);
    if (sourceFacts && checksSourceWrite) {
      const value = patch.baselineValue ?? node.baselineValue ?? patch.value ?? node.value;
      const quote = (patch.valueSource ?? node.valueSource)?.note;
      const evidence = { value, quote };
      assertUserProvidedValueGrounded(context, node.id, evidence);
      if (value !== undefined && quote) {
        const { fact, ambiguous } = sourceFacts.resolve(value, quote);
        correction = sourceUnitCorrection(context, project, node, evidence, patch.unit, fact.unit);
        const issue = sourceBindingIssue(sourceFacts.bindings, { ...fact, nodeId: node.id }, correction?.unit ?? patch.unit ?? node.unit, ambiguous);
        if (issue) throw new AgentToolError(issue.code, issue.detail, issue);
        if (correction) patch.unit = correction.unit;
      }
    } else if (patch.valueStatus === "user_provided_value") {
      const evidence = {
        value: input.patch.value ?? input.patch.baselineValue,
        quote: input.patch.valueSource?.note
      };
      assertUserProvidedValueGrounded(context, input.nodeId, evidence);
      if (!patch.formula?.trim() && patch.type !== "calculated" && patch.type !== "root_kpi"
        && (patch.baselineValue === undefined || patch.baselineValue === evidence.value)) {
        correction = sourceUnitCorrection(context, project, node, evidence, patch.unit);
        if (correction) patch.unit = correction.unit;
      }
    }
    canonicalizeQuotedInput(context, project, node, patch, sourceFacts);
    const revision = builder.getRevision();
    const appliedProposalId = appliedSelectedBaselineReplay(context, project, node, requested, patch, revision);
    if (appliedProposalId) {
      return { nodeId: node.id, revision, baselineValue: node.baselineValue, changed: false, appliedProposalId,
        message: "The current builder checkpoint already contains this exact baseline from the applied proposal. Continue from the current project." };
    }
    const previewBuilder = cloneBuilder(context);
    const result = previewBuilder.updateNode({ nodeId: input.nodeId, patch });
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Node updated",
      summary: result.event.message,
      changeSet: requireChangeSet(result.changeSet),
      targetNodeId: input.nodeId
    });
    return {
      nodeId: input.nodeId,
      revision: mutation.revision,
      ...(correction ? { sourceUnitCorrections: [correction] } : {}),
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

/** Opt-in only. The host must authorize the entire instruction again at dispatch. */
export function registerInputEditsTool(tools: ToolRegistry): void {
  const name = "vdt.update_input_values_batch";
  if (tools.has(name)) return;
  tools.register({
    name,
    description: "Update 2–3 populated input leaves together, in instruction order, with exact user quotes. Units stay unchanged.",
    inputSchema: z.object({ values: z.array(z.object({
      nodeId: z.string().min(1).max(160),
      value: z.number().finite(),
      provenance: z.literal("user_provided_value"),
      note: z.string().min(4).max(160).refine(note => note.trim() === note && !isRelationshipNote(note))
    }).strict()).min(2).max(3) }).strict(),
    outputSchema: z.record(z.string(), z.unknown()),
    mutatesProject: true,
    requiresDraftProject: true,
    phase: "building_graph",
    run(context, { values }) {
      const builder = requireBuilder(context.builder);
      const state = context.store.getState(context.runId);
      const { mode, outcome, input, options } = state.request;
      const project = builder.getProject();
      const initial = input.project;
      // Pure value updates under this policy cannot become a selectable pending proposal.
      if (!context.invocation || context.signal.aborted || state.status !== "running" || state.builder !== builder
        || mode !== "continue_project" || (outcome !== "calculated_baseline" && outcome !== "structural_model")
        || options?.autoApplyPatches !== true || options.askBeforeFirstPatch
        || state.pendingMutationProposal || state.pendingChangeSet || state.pendingPlan || state.pendingQuestions?.length
        || state.manualChanges.length || Object.keys(state.answers).length
        || !initial || initial.id !== project.id || initial.rootNodeId !== project.rootNodeId) {
        throw new AgentToolError("INPUT_EDITS_NOT_AUTHORIZED", "This batch requires an active, automatic baseline edit.");
      }
      const resolved = context.resolveInputEdits?.();
      if (!resolved || resolved.revision !== builder.getRevision() || resolved.values.length !== values.length
        || new Set(values.map(item => item.nodeId)).size !== values.length) {
        throw new AgentToolError("INPUT_EDITS_MISMATCH", "The complete instruction must match the current builder revision.");
      }
      for (const [index, item] of values.entries()) {
        const expected = resolved.values[index];
        if (!expected || expected.nodeId !== item.nodeId || expected.value !== item.value || expected.note !== item.note
          || !Number.isFinite(expected.expectedValue) || expected.expectedValue === item.value || !input.prompt?.includes(item.note)) {
          throw new AgentToolError("INPUT_EDITS_MISMATCH", "Every edit must match its original instruction and source quote.");
        }
        const evidence = { value: item.value, quote: item.note };
        assertUserProvidedValueGrounded(context, item.nodeId, evidence);
        const quotedUnit = groundedQuotedInputUnit(context, evidence);
        const original = initial.graph.nodes.find(node => node.id === item.nodeId);
        for (const snapshot of [initial, project]) {
          const node = snapshot.graph.nodes.find(entry => entry.id === item.nodeId);
          if (!node || node.type !== "input" || node.id === snapshot.rootNodeId || node.name !== original?.name
            || node.formula || node.goalSeek || node.dataMapping || node.valueSource?.editableInDialog === false
            || node.status === "rejected" || node.valueStatus === "calculated" || node.valueStatus === "partially_calculable"
            || snapshot.graph.edges.some(edge => edge.sourceNodeId === node.id)
            || readNodeBaselineValue(node) !== expected.expectedValue || node.unit !== expected.unit
            || /%|percent|процент/iu.test(node.unit ?? "") || (quotedUnit && !matchesQuotedSourceUnit(node.unit, quotedUnit))) {
            throw new AgentToolError("INPUT_EDITS_MISMATCH", "An input, its original value or its unit is no longer eligible.");
          }
        }
      }
      const preview = cloneBuilder(context);
      const changes = values.map(({ nodeId, value, note }) => requireChangeSet(preview.updateNode({
        nodeId,
        patch: inputValuePatch(context, project, {
          nodeId, value, evidence: { sourceTier: "user_input", note, editableInDialog: true, acceptedByUserInDialog: true }
        })
      }).changeSet));
      const mutation = proposeAndMaybeApplyMutation(context, {
        title: "Input values updated",
        summary: `Updated ${values.length} baseline inputs from the user instruction.`,
        changeSet: combineChangeSets(changes, context),
        targetNodeId: project.rootNodeId
      });
      return {
        nodeIds: values.map(item => item.nodeId), revision: mutation.revision,
        validation: mutation.validation, mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
      };
    }
  });
}

interface InputValueWrite {
  nodeId: string;
  value: number;
  provenance: "user_provided_value" | "default_assumption";
  note: string;
}

const setInputValuesBatchTool: AgentTool<{ values: InputValueWrite[] }> = {
  name: "vdt.fill_input_values_batch",
  description: "Fill 1-8 UNPOPULATED existing numeric input leaves atomically. Copy the exact source value and quote from literalUserQuantities. In new construction each quoted measurement belongs to one input, with its explicit source unit. Use vdt.update_node for intentional edits of populated inputs.",
  inputSchema: z.object({ values: z.array(z.object({
    nodeId: vdtNodeIdSchema,
    value: z.number().finite(),
    provenance: z.enum(["user_provided_value", "default_assumption"]),
    note: z.string().trim().min(4).max(160).refine(note => !isRelationshipNote(note),
      "Use vdt.record_decomposition_assumption for relationship evidence.")
  }).strict()).min(1).max(8) }).strict(),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const nodes = new Map(project.graph.nodes.map((node) => [node.id, node]));
    const { values } = input;
    const seen = new Set<string>();
    const groundingErrors: Array<{ nodeId: string; error: AgentToolError }> = [];
    // Validate the entire batch before previewing or committing any write.
    for (const item of values) {
      const node = nodes.get(item.nodeId);
      if (!node) throw new AgentToolError("NODE_NOT_FOUND", `Node "${item.nodeId}" was not found. Use an existing input ID from the working graph.`);
      if (seen.has(item.nodeId)) throw new AgentToolError("DUPLICATE_INPUT_WRITE", `Input "${item.nodeId}" occurs more than once in the batch.`);
      seen.add(item.nodeId);
      if (node.id === project.rootNodeId || ["root_kpi", "calculated"].includes(node.type) || node.formula?.trim()) {
        throw new AgentToolError("INPUT_LEAF_REQUIRED", `Node "${item.nodeId}" is calculated or is the root. This tool only fills numeric input leaves; use vdt.set_formula for calculations.`);
      }
      if (project.graph.edges.some((edge) => edge.sourceNodeId === item.nodeId)) {
        throw new AgentToolError("INPUT_LEAF_REQUIRED", `Node "${item.nodeId}" has children and is not an input leaf.`);
      }
      if (Number.isFinite(node.baselineValue ?? node.value)) {
        throw new AgentToolError("INPUT_ALREADY_POPULATED", `Input "${item.nodeId}" already has a value. Fill remaining unresolved inputs; use vdt.update_node for an intentional edit.`);
      }
      if (item.provenance === "default_assumption") assertDraftEstimateAllowed(context, node.id);
      if (item.provenance === "user_provided_value") {
        try { assertUserProvidedValueGrounded(context, item.nodeId, { value: item.value, quote: item.note }); }
        catch (error) {
          if (!(error instanceof AgentToolError)) throw error;
          groundingErrors.push({ nodeId: item.nodeId, error });
        }
      }
    }
    if (groundingErrors.length === 1) throw groundingErrors[0]!.error;
    if (groundingErrors.length > 1) throw new AgentToolError("USER_PROVIDED_VALUE_UNGROUNDED",
      `No values were applied. Correct all ${groundingErrors.length} ungrounded entries: ${groundingErrors.map(({ nodeId, error }) => `${nodeId}: ${error.message}`).join("\n")}`,
      { issues: groundingErrors.map(({ nodeId, error }) => ({ nodeId, code: error.code, message: error.message })) });
    const sourceFacts = context.requirePlanOperands || context.requireDecompositionPlan
      ? constructionSourceFacts(project, context.store.getState(context.runId)) : undefined;
    const bindings = [...(sourceFacts?.bindings ?? [])];
    const sourceUnitCorrections = values.flatMap((item) => {
      if (item.provenance !== "user_provided_value") return [];
      const node = nodes.get(item.nodeId)!;
      const evidence = { value: item.value, quote: item.note };
      const resolved = sourceFacts?.inputIds.has(node.id) ? sourceFacts.resolve(item.value, item.note) : undefined;
      const correction = sourceUnitCorrection(context, project, node, evidence, node.unit, resolved?.fact.unit);
      if (resolved) {
        const binding = { ...resolved.fact, nodeId: node.id };
        const issue = sourceBindingIssue(bindings, binding, correction?.unit ?? node.unit, resolved.ambiguous);
        if (issue) throw new AgentToolError(issue.code, issue.detail, issue);
        bindings.push(binding);
      }
      return correction ?? [];
    });
    const quotedUnits = new Map(sourceUnitCorrections.map(({ nodeId, unit }) => [nodeId, unit]));
    const preview = cloneBuilder(context);
    const changes = values.map((item) => requireChangeSet(preview.updateNode({
      nodeId: item.nodeId,
      patch: {
        ...inputValuePatch(context, project, {
          nodeId: item.nodeId,
          value: item.value,
          evidence: {
            sourceTier: item.provenance === "default_assumption" ? "default_assumption" : "user_input",
            note: item.provenance === "default_assumption" ? `Editable draft assumption: ${item.note}` : item.note,
            editableInDialog: true,
            acceptedByUserInDialog: item.provenance === "user_provided_value"
          }
        }),
        ...(quotedUnits.has(item.nodeId) ? { unit: quotedUnits.get(item.nodeId) } : {}),
        status: item.provenance === "default_assumption" ? "assumption" : "accepted",
        ...(item.provenance === "default_assumption" ? {
          assumptions: appendInputAssumption(nodes.get(item.nodeId)?.assumptions ?? [], item.note)
        } : {})
      }
    }).changeSet));
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Input values captured", summary: `Filled ${values.length} existing numeric inputs with explicit provenance.${quotedUnits.size ? " Retained explicit units from the source quotes on the new draft inputs." : ""}`,
      changeSet: combineChangeSets(changes, context), targetNodeId: context.store.getState(context.runId).request.mode === "deepen_node"
        ? context.store.getState(context.runId).request.input.selectedNodeId ?? project.rootNodeId : project.rootNodeId
    });
    return {
      nodeIds: values.map((item) => item.nodeId), revision: mutation.revision,
      ...(sourceUnitCorrections.length ? { sourceUnitCorrections } : {}),
      validation: mutation.validation, mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const deleteNodeTool: AgentTool = {
  name: "vdt.delete_node",
  description: "Delete one non-root node, optionally removing connected edges.",
  inputSchema: z.object({
    nodeId: z.string().min(1).max(160),
    cascadeEdges: z.boolean().optional()
  }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    if (!project.graph.nodes.some((node) => node.id === input.nodeId)) {
      throw new AgentToolError("NODE_NOT_FOUND", `Node "${input.nodeId}" was not found.`);
    }
    if (input.nodeId === project.rootNodeId) {
      throw new AgentToolError("ROOT_NODE_PROTECTED", "Root node cannot be deleted.");
    }
    const removedEdgeIds = project.graph.edges
      .filter((edge) => edge.sourceNodeId === input.nodeId || edge.targetNodeId === input.nodeId)
      .map((edge) => edge.id);
    const previewBuilder = cloneBuilder(context);
    let result;
    try {
      result = previewBuilder.deleteNode(input);
    } catch (error) {
      wrapBuilderError(error);
    }
    const mutation = proposeAndMaybeApplyMutation(context, {
      title: "Node deleted",
      summary: result.event.message,
      changeSet: requireChangeSet(result.changeSet),
      targetNodeId: input.nodeId
    });
    return {
      deletedNodeId: input.nodeId,
      removedEdgeIds,
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const setFormulaTool: AgentTool = {
  name: "vdt.set_formula",
  description: "Set one node's formula. Send only the expression, such as quantity * rate. The node ID is a separate argument.",
  inputSchema: z.object({
    nodeId: z.string().min(1).max(160),
    formula: z.string().min(1).max(500).describe("Formula expression without a leading equals sign or a node assignment. Parentheses group operations.")
  }),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "building_graph",
  run(context, input) {
    const builder = requireBuilder(context.builder);
    const project = builder.getProject();
    const node = project.graph.nodes.find(({ id }) => id === input.nodeId);
    if (!node) {
      throw new AgentToolError("NODE_NOT_FOUND", `Node "${input.nodeId}" was not found.`);
    }
    if (context.requirePlanOperands) {
      if (node.formula?.trim() && node.formula.trim() === input.formula.trim()) {
        const nextAdditions = plannedAdditionCandidates(project).slice(0, 12)
          .map(({ nodeId, parentNodeId, kind }) => ({ nodeId, parentNodeId, kind }));
        throw new AgentToolError("FORMULA_UNCHANGED", "This formula is already recorded. Continue with an unfinished factor or use a changed formula after correcting the plan.", {
          nodeId: input.nodeId, nextAdditions
        });
      }
      const readyTargets = plannedFormulaTargets(project);
      if (!readyTargets.includes(input.nodeId)) {
        throw new AgentToolError("FORMULA_TARGET_NOT_READY", "Formula writes require the root or a planned calculation with all its declared factors present in their planned types. Add missing factors, correct the node type, or revise the plan before writing this formula.", {
          nodeId: input.nodeId, readyTargets
        });
      }
    }
    assertFormulaReferencesIfPresent(project, input.formula, input.nodeId);
    const state = context.store.getState(context.runId);
    if (requiresDerivedRootForRun(state.request)) {
      const { quantities } = constructionSourceFacts(project, state);
      const unboundSourceFacts = unboundQuotedFormulaFacts(project, state.request, input, quantities);
      if (unboundSourceFacts.length) {
        throw new AgentToolError("SOURCE_PROVENANCE_INCOMPLETE", "This formula inlines supplied values. Keep each quoted amount or percentage in an editable input leaf. Revise the plan, add and fill the leaves, then reference their IDs in the formula.", {
          nodeId: input.nodeId, unboundSourceFacts
        });
      }
    }
    const previewBuilder = cloneBuilder(context);
    const result = previewBuilder.setFormula(input);
    let mutation: ReturnType<typeof proposeAndMaybeApplyMutation>;
    try {
      mutation = proposeAndMaybeApplyMutation(context, {
        title: "Formula set",
        summary: result.event.message,
        changeSet: requireChangeSet(result.changeSet),
        targetNodeId: input.nodeId
      });
    } catch (error) {
      if (!isAgentToolError(error) || error.code !== "MUTATION_VALIDATION_FAILED") throw error;
      const details = error.details as { validation?: ReturnType<typeof summarizeValidation> } | undefined;
      if (!details?.validation?.errors.some(({ type, nodeId }) => type === "unit_mismatch" && nodeId === input.nodeId)) throw error;
      const state = context.store.getState(context.runId);
      const sourceUnitRepairs = extractFormulaReferences(input.formula).slice(0, 8).flatMap((nodeId) => {
        const node = project.graph.nodes.find((candidate) => candidate.id === nodeId);
        if (node?.valueStatus !== "user_provided_value" || !isAgentOwnedConstructionLeaf(state, project, node)) return [];
        const quoteUnit = groundedQuotedInputUnit(context, {
          value: node.baselineValue ?? node.value, quote: node.valueSource?.note
        }, state.visibleContext.brief.unit);
        const correction = provisionalSourceUnitCorrection(node.id, node.unit, quoteUnit, context.requirePlanOperands);
        return correction ? [{
          ...correction,
          toolName: "vdt.update_node",
          args: { nodeId, patch: { unit: correction.unit } }
        }] : [];
      });
      if (!sourceUnitRepairs.length) throw error;
      throw new AgentToolError(error.code, error.message, { ...details, sourceUnitRepairs });
    }
    return {
      nodeId: input.nodeId,
      revision: mutation.revision,
      validation: mutation.validation,
      mutationProposal: { id: mutation.proposal.id, status: mutation.proposal.status }
    };
  }
};

const validateTool: AgentTool = {
  name: "vdt.validate",
  description: "Validate the current draft graph and return detailed issues.",
  inputSchema: z.object({}),
  outputSchema: z.record(z.string(), z.unknown()),
  requiresDraftProject: true,
  phase: "validating_graph",
  run(context) {
    const project = requireBuilder(context.builder).getProject();
    const state = context.store.getState(context.runId);
    const requireDerivedRoot = requiresDerivedRootForRun(state.request);
    const readiness = evaluateModelReadiness(project, {
      purpose: "structural_model", requireDerivedRoot, requireHierarchy: context.requireDecompositionPlan
    });
    const evidence = requireDerivedRoot ? constructionFinishEvidence(project, state) : undefined;
    const sourceIssue = { severity: "error", type: "invalid_value" } as const;
    const issues = [
      ...(evidence?.unbound.length ? [{
        ...sourceIssue, code: "SOURCE_PROVENANCE_INCOMPLETE", id: "validation-construction-provenance",
        message: `Use each quoted measurement as an input leaf in the result's dependency tree. ${evidence.unbound.map(({ quote }) => quote).join(". ")}`
      }] : []),
      ...evidence?.issues.map(issue => ({
        ...sourceIssue, code: "SOURCE_GROUNDING_CONFLICT", id: `validation-construction-source-${issue.nodeId}`,
        nodeId: issue.nodeId, message: issue.detail
      })) ?? [],
      ...readiness.issues.filter(issue => issue.severity === "error")
    ];
    const { hierarchy } = readiness;
    const validation = summarizeValidation({ valid: issues.length === 0, errors: issues, warnings: readiness.validation.warnings });
    context.store.updateRun(context.runId, { validationState: validation });
    context.emit({
      type: "graph_validation",
      phase: "validating_graph",
      title: validation.valid ? "Graph validation passed" : "Graph validation found issues",
      message: validation.valid
        ? `Graph validation passed with ${validation.warnings.length} warning${validation.warnings.length === 1 ? "" : "s"}.`
        : `Graph validation found ${validation.errors.length} error${validation.errors.length === 1 ? "" : "s"}.`,
      metadata: { errors: validation.errors.length, warnings: validation.warnings.length }
    });
    return {
      ...validation,
      readinessIssues: issues.slice(0, 12),
      ...(hierarchy ? { hierarchy: { ...hierarchy, errors: hierarchy.errors.slice(0, 20), errorCount: hierarchy.errors.length } } : {})
    };
  }
};

const layoutTool: AgentTool = {
  name: "vdt.layout",
  description: "Layout the current draft graph.",
  inputSchema: z.object({}),
  outputSchema: z.record(z.string(), z.unknown()),
  mutatesProject: true,
  requiresDraftProject: true,
  phase: "applying_graph",
  run(context) {
    const result = requireBuilder(context.builder).layout();
    context.store.updateRun(context.runId, { draftProject: result.project });
    context.emit({
      type: "graph_patch",
      phase: "applying_graph",
      title: "Layout applied",
      message: result.event.message,
      metadata: { revision: result.revision }
    });
    return { revision: result.revision };
  }
};

const calculateTool: AgentTool = {
  name: "vdt.calculate",
  description: "Calculate deterministic graph values and return root/calculation details.",
  inputSchema: z.object({}),
  outputSchema: z.record(z.string(), z.unknown()),
  requiresDraftProject: true,
  phase: "validating_graph",
  run(context) {
    const calculation = summarizeCalculation(requireBuilder(context.builder).calculate().calculation);
    context.store.updateRun(context.runId, { calculationState: calculation });
    return calculation;
  }
};

function discoverDeterministicSubtree(
  project: VdtProject,
  sourceRootNodeId: string
): {
  orderedNodeIds: string[];
  incomingEdgeByNodeId: Map<string, VdtEdge>;
} {
  const nodesById = new Map(project.graph.nodes.map((node) => [node.id, node]));
  const outgoingBySource = new Map<string, VdtEdge[]>();
  const incomingByTarget = new Map<string, VdtEdge[]>();
  for (const edge of project.graph.edges) {
    if (!nodesById.has(edge.sourceNodeId) || !nodesById.has(edge.targetNodeId)) {
      throw new AgentToolError(
        "INVALID_SOURCE_GRAPH",
        `Edge "${edge.id}" references a missing node; the source subtree cannot be instantiated.`
      );
    }
    outgoingBySource.set(edge.sourceNodeId, [...(outgoingBySource.get(edge.sourceNodeId) ?? []), edge]);
    incomingByTarget.set(edge.targetNodeId, [...(incomingByTarget.get(edge.targetNodeId) ?? []), edge]);
  }
  for (const edges of outgoingBySource.values()) edges.sort(compareEdgesDeterministically);
  for (const edges of incomingByTarget.values()) edges.sort(compareEdgesDeterministically);

  const orderedNodeIds: string[] = [];
  const discovered = new Set<string>();
  const queue = [sourceRootNodeId];
  while (queue.length > 0) {
    const nodeId = queue.shift()!;
    if (discovered.has(nodeId)) continue;
    discovered.add(nodeId);
    orderedNodeIds.push(nodeId);
    if (orderedNodeIds.length > 200) {
      throw new AgentToolError("SUBTREE_TOO_LARGE", "A subtree instantiation is limited to 200 nodes.");
    }
    for (const edge of outgoingBySource.get(nodeId) ?? []) queue.push(edge.targetNodeId);
  }

  const incomingEdgeByNodeId = new Map<string, VdtEdge>();
  for (const nodeId of orderedNodeIds) {
    const incoming = incomingByTarget.get(nodeId) ?? [];
    const internal = incoming.filter((edge) => discovered.has(edge.sourceNodeId));
    const external = incoming.filter((edge) => !discovered.has(edge.sourceNodeId));
    if (nodeId === sourceRootNodeId) {
      if (internal.length > 0 || external.length !== 1) {
        throw ambiguousSubtreeError(sourceRootNodeId, nodeId, incoming);
      }
      incomingEdgeByNodeId.set(nodeId, external[0]!);
      continue;
    }
    if (internal.length !== 1 || external.length > 0) {
      throw ambiguousSubtreeError(sourceRootNodeId, nodeId, incoming);
    }
    incomingEdgeByNodeId.set(nodeId, internal[0]!);
  }

  return { orderedNodeIds, incomingEdgeByNodeId };
}

function compareEdgesDeterministically(left: VdtEdge, right: VdtEdge): number {
  if (left.targetNodeId !== right.targetNodeId) return left.targetNodeId < right.targetNodeId ? -1 : 1;
  if (left.sourceNodeId !== right.sourceNodeId) return left.sourceNodeId < right.sourceNodeId ? -1 : 1;
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

function ambiguousSubtreeError(sourceRootNodeId: string, nodeId: string, incoming: VdtEdge[]): AgentToolError {
  return new AgentToolError(
    "AMBIGUOUS_SUBTREE",
    `Source subtree "${sourceRootNodeId}" is not a strict tree at node "${nodeId}".`,
    {
      sourceRootNodeId,
      nodeId,
      incomingEdges: incoming.map((edge) => ({
        edgeId: edge.id,
        sourceNodeId: edge.sourceNodeId,
        relation: edge.relation
      }))
    }
  );
}

function allocateSubtreeNodeIds(
  orderedSourceNodeIds: string[],
  sourceNodesById: ReadonlyMap<string, VdtNode>,
  overrides: Record<string, InstantiateNodeOverride>,
  existingNodeIds: Set<string>,
  sourceRootNodeId: string
): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const sourceNodeId of orderedSourceNodeIds) {
    const sourceNode = sourceNodesById.get(sourceNodeId)!;
    const override = overrides[sourceNodeId];
    const explicitNodeId = override?.nodeId;
    let baseNodeId: string;
    if (explicitNodeId) {
      baseNodeId = explicitNodeId;
      if (existingNodeIds.has(baseNodeId)) {
        throw new AgentToolError("NODE_ID_EXISTS", `Cloned node id "${baseNodeId}" already exists.`);
      }
    } else if (override?.name) {
      baseNodeId = stableSnakeId(override.name, "driver");
    } else if (sourceNodeId === sourceRootNodeId) {
      baseNodeId = stableSnakeId(`${sourceNodeId}_copy`, "driver_copy");
    } else {
      const targetRootNodeId = mapping[sourceRootNodeId]!;
      const sourcePrefix = `${sourceRootNodeId}_`;
      const suffix = sourceNodeId.startsWith(sourcePrefix)
        ? sourceNodeId.slice(sourceRootNodeId.length)
        : `_${sourceNodeId}`;
      baseNodeId = stableSnakeId(`${targetRootNodeId}${suffix}`, "driver_copy");
    }
    const targetNodeId = explicitNodeId ? baseNodeId : uniqueId(baseNodeId, existingNodeIds);
    existingNodeIds.add(targetNodeId);
    mapping[sourceNode.id] = targetNodeId;
  }
  return mapping;
}

function remapSubtreeFormula(
  formula: string | undefined,
  sourceNodeId: string,
  sourceNodeIds: ReadonlySet<string>,
  sourceToTargetNodeIds: Readonly<Record<string, string>>
): string | undefined {
  if (!formula?.trim()) return undefined;
  let references: string[];
  try {
    references = extractFormulaReferences(formula);
  } catch (error) {
    throw new AgentToolError(
      "FORMULA_PARSE_ERROR",
      `Formula for source node "${sourceNodeId}" could not be parsed: ${error instanceof Error ? error.message : "invalid formula"}`
    );
  }
  const externalReferences = references.filter((reference) => !sourceNodeIds.has(reference));
  if (externalReferences.length > 0) {
    throw new AgentToolError(
      "EXTERNAL_SUBTREE_REFERENCE",
      `Formula for source node "${sourceNodeId}" references nodes outside the source subtree: ${externalReferences.join(", ")}.`,
      { sourceNodeId, externalReferences }
    );
  }
  const tokens = tokenizeFormula(formula);
  const remapped = tokens.map((token, index) => {
    if (token.type !== "identifier") return token;
    const next = tokens[index + 1];
    if ((token.value === "min" || token.value === "max") && next?.type === "left_paren") return token;
    const targetNodeId = sourceToTargetNodeIds[token.value];
    return targetNodeId ? { ...token, value: targetNodeId } : token;
  });
  return serializeFormulaTokens(remapped);
}

function subtreeAddition(input: {
  id: string;
  context: AgentToolContext;
  sourceNode: VdtNode;
  override: InstantiateNodeOverride | undefined;
  nodeId: string;
  parentNodeId: string;
  relation: VdtEdgeRelation;
  formula: string | undefined;
}): VdtNodeAddition {
  const { sourceNode, override } = input;
  const requestedStatus = override?.valueStatus ?? sourceNode.valueStatus;
  const requestedSource = override?.valueSource ?? sourceNode.valueSource;
  if (override?.valueStatus === "user_provided_value") {
    assertUserProvidedValueGrounded(input.context, input.nodeId);
  }
  const groundedUserValue = requestedStatus === "user_provided_value"
    && runHasUserAnswerForNode(input.context, input.nodeId);
  const valueStatus = requestedStatus === "user_provided_value" && !groundedUserValue
    ? "default_assumption"
    : requestedStatus;
  const valueSource = requestedStatus === "user_provided_value" && !groundedUserValue
    ? {
      ...requestedSource,
      acceptedByUserInDialog: false,
      note: requestedSource?.note
        ? `${requestedSource.note} Copied from source node "${sourceNode.id}"; not a user answer for this node.`
        : `Copied from source node "${sourceNode.id}"; not a user answer for this node.`
    }
    : requestedSource;
  return {
    id: input.id,
    nodeId: input.nodeId,
    parentNodeId: input.parentNodeId,
    relation: input.relation,
    name: override?.name ?? sourceNode.name,
    description: override?.description ?? sourceNode.description,
    type: override?.type ?? sourceNode.type,
    unit: override?.unit ?? sourceNode.unit,
    formula: input.formula,
    value: override?.value ?? sourceNode.value,
    baselineValue: override?.baselineValue ?? sourceNode.baselineValue,
    valueStatus,
    valueSource,
    aiConfidence: sourceNode.aiConfidence,
    aiRationale: override?.aiRationale ?? `Instantiated from source node "${sourceNode.id}".`,
    assumptions: override?.assumptions ?? sourceNode.assumptions?.filter(note => !isRelationshipNote(note)),
    tags: override?.tags ?? sourceNode.tags,
    owner: sourceNode.owner,
    controllability: override?.controllability ?? sourceNode.controllability,
    materiality: override?.materiality ?? sourceNode.materiality,
    fixedInScenario: sourceNode.fixedInScenario,
    dataMapping: sourceNode.dataMapping
  };
}

function protectedBriefFromRun(context: AgentToolContext): {
  rootKpi?: string | undefined;
  unit?: string | undefined;
  timePeriod?: string | undefined;
} {
  const input = context.getRun().request.input;
  const rootKpi = input.rootKpi?.trim();
  return {
    rootKpi: rootKpi && !isPlaceholderRootKpi(rootKpi) ? rootKpi : undefined,
    unit: input.unit?.trim() || undefined,
    timePeriod: input.timePeriod?.trim() || undefined
  };
}

function isPlaceholderRootKpi(value: string): boolean {
  return /^(new vdt|untitled vdt|value driver tree)$/i.test(value.trim());
}

function sameVisibleValue(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function assertFormulaReferencesIfPresent(project: ReturnType<VdtBuilderSession["getProject"]>, formula: string | undefined, nodeId: string): void {
  if (!formula?.trim()) return;
  let references: string[];
  try {
    references = extractFormulaReferences(formula);
  } catch (error) {
    throw new AgentToolError(
      "FORMULA_PARSE_ERROR",
      error instanceof Error ? error.message : "Formula could not be parsed."
    );
  }
  const availableNodeIds = project.graph.nodes.map((node) => node.id);
  const available = new Set(availableNodeIds);
  const missingReferences = references.filter((reference) => !available.has(reference));
  if (missingReferences.length === 0) return;
  throw new AgentToolError("MISSING_FORMULA_REFERENCES", `Formula for "${nodeId}" references missing node ids: ${missingReferences.join(", ")}.`, {
    missingReferences,
    availableNodeIds,
    similarNodeIds: Object.fromEntries(
      missingReferences.map((reference) => [reference, similarNodeIds(reference, availableNodeIds)])
    )
  });
}

function similarNodeIds(reference: string, availableNodeIds: string[]): string[] {
  return availableNodeIds
    .map((nodeId) => ({ nodeId, score: similarity(reference, nodeId) }))
    .filter((entry) => entry.score > 0.35)
    .sort((a, b) => b.score - a.score || a.nodeId.localeCompare(b.nodeId))
    .slice(0, 5)
    .map((entry) => entry.nodeId);
}

function similarity(left: string, right: string): number {
  if (left === right) return 1;
  const leftParts = new Set(left.toLowerCase().split(/[_\W]+/).filter(Boolean));
  const rightParts = new Set(right.toLowerCase().split(/[_\W]+/).filter(Boolean));
  const intersection = [...leftParts].filter((part) => rightParts.has(part)).length;
  const union = new Set([...leftParts, ...rightParts]).size || 1;
  const tokenScore = intersection / union;
  const prefixScore = right.startsWith(left) || left.startsWith(right) ? 0.5 : 0;
  return Math.max(tokenScore, prefixScore);
}
