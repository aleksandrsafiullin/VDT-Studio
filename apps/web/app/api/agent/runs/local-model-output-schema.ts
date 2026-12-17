import { agentOutcomeSchema, modelAgentStructuredTurnSchema } from "@vdt-studio/vdt-agent-runtime";
import { z } from "zod";
import { plannedFactorNodeTypes, type VdtDecompositionPlan } from "@vdt-studio/vdt-core";
import { LocalModelVerification, type LocalModelVerificationProgress } from "./local-model-verification";
import type { LocalSkillResolution } from "./local-model-knowledge";
import { MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH, PROPOSE_OUTCOME } from "./outcome-admission";
import { WORKSPACE_OPERATION_TOOL_NAMES } from "./workspace-operation-tools";

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => !!value && typeof value === "object" && !Array.isArray(value);
const outcomeProposalDraft = z.object({
  decision: z.literal("propose_outcome"),
  outcome: agentOutcomeSchema,
  evidenceId: z.string(),
  confirmSkillMethod: z.boolean(),
  artifact: z.object({
    kind: z.literal("excel_workbook"),
    scenarioName: z.string().trim().min(1).max(160).nullable(),
    versionName: z.string().trim().min(1).max(160).nullable().optional(),
    revisionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u).nullable().optional()
  }).strict().nullable()
}).strict();

const outcomeQuestionDraft = z.object({
  decision: z.literal("ask_user"),
  question: z.string().trim().min(1).max(500),
  reason: z.string().trim().min(1).max(600)
}).strict();

export type OllamaOutcomeDraft = z.infer<typeof outcomeProposalDraft> | z.infer<typeof outcomeQuestionDraft>;

export function ollamaOutcomeDraftSchema(evidenceIds: readonly string[], allowQuestion: boolean) {
  const proposal = outcomeProposalDraft.extend({ evidenceId: z.enum(evidenceIds) });
  if (evidenceIds.length && allowQuestion) return z.union([proposal, outcomeQuestionDraft]);
  if (evidenceIds.length) return proposal;
  if (allowQuestion) return outcomeQuestionDraft;
  throw new Error("No action is available for Ollama Automatic outcome admission.");
}

export function ollamaOutcomeQuestionAuditSchema(evidenceIds: readonly string[]) {
  const question = outcomeQuestionDraft.extend({
    firstAlternative: z.string().trim().min(2).max(120),
    secondAlternative: z.string().trim().min(2).max(120)
  });
  return evidenceIds.length ? z.union([outcomeProposalDraft.extend({ evidenceId: z.enum(evidenceIds) }), question]) : question;
}

export const ollamaOutcomeWorkbookAuditSchema = z.discriminatedUnion("delivery", [
  z.object({ delivery: z.literal("no_workbook") }).strict(),
  z.object({ delivery: z.literal("workbook_requested"),
    requestQuote: z.string().trim().min(4).max(MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH) }).strict()
]);

export function ollamaOutcomeWorkbookRepairSchema(evidenceIds: readonly string[], allowQuestion: boolean) {
  const candidate = z.object({
    decision: z.literal("repair_workbook"),
    artifact: outcomeProposalDraft.shape.artifact,
    evidenceId: z.enum(evidenceIds)
  }).strict();
  if (evidenceIds.length && allowQuestion) return z.union([candidate, outcomeQuestionDraft]);
  if (evidenceIds.length) return candidate;
  if (allowQuestion) return outcomeQuestionDraft;
  throw new Error("No current evidence is available for Ollama Automatic workbook scope repair.");
}

export function ollamaOutcomeQuoteRepairSchema(evidenceIds: readonly string[], allowQuestion: boolean) {
  const quote = z.object({ decision: z.literal("replace_quote"), evidenceId: z.enum(evidenceIds) }).strict();
  if (evidenceIds.length && allowQuestion) return z.union([quote, outcomeQuestionDraft]);
  if (evidenceIds.length) return quote;
  if (allowQuestion) return outcomeQuestionDraft;
  throw new Error("No replacement evidence is available for Ollama Automatic outcome admission.");
}

const outcomeSentences = new Intl.Segmenter("und", { granularity: "sentence" });

/** Offer exact, bounded excerpts without deciding what the wording means. */
export function ollamaOutcomeEvidence(sources: readonly string[]): Record<string, string> {
  const excerpts = new Set<string>();
  const options = sources.map(source => {
    if (source.length <= MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH) return [source];
    const sentences = [...outcomeSentences.segment(source)].map(({ segment }) => segment.trim());
    const bounded = sentences.flatMap(sentence => sentence.length <= MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH ? [sentence]
      : [sentence.slice(0, MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH), sentence.slice(-MAX_OUTCOME_EVIDENCE_QUOTE_LENGTH)]);
    return bounded.flatMap((_, index) => {
      const position = index % 2 ? bounded.length - 1 - Math.floor(index / 2) : index / 2;
      return [bounded[position]!];
    });
  });
  for (let index = 0; index < 8 && excerpts.size < 8; index++) {
    for (const source of options) {
      const excerpt = source[index]?.trim();
      if (excerpt) excerpts.add(excerpt);
      if (excerpts.size === 8) break;
    }
  }
  return Object.fromEntries([...excerpts].map((text, index) => [`q${index + 1}`, text]));
}

export function ollamaOutcomeTurn(exchangeId: string, draft: OllamaOutcomeDraft, evidence: Record<string, string>) {
  const evidenceQuote = draft.decision === "propose_outcome" && Object.hasOwn(evidence, draft.evidenceId)
    ? evidence[draft.evidenceId] : undefined;
  if (draft.decision === "propose_outcome" && !evidenceQuote) throw new Error("Unknown Ollama Automatic outcome evidence.");
  return modelAgentStructuredTurnSchema.parse({
    turnId: exchangeId,
    sessionState: draft.decision === "propose_outcome" ? `Proposed ${draft.outcome} for Gateway validation.` : "Awaiting deliverable clarification.",
    assistantMessage: null,
    action: draft.decision === "ask_user" ? {
      type: "question", messageId: `${exchangeId}:message`, questionSetId: `${exchangeId}:questions`,
      questions: [{ id: `${exchangeId}:scope`, question: draft.question, reason: draft.reason,
        required: true, expectedAnswerType: "text" }]
    } : {
      type: "action_batch", batch: { calls: [{ externalCallId: `${exchangeId}:call:1`, toolName: PROPOSE_OUTCOME,
        args: { outcome: draft.outcome, evidenceQuote, artifact: draft.artifact,
          confirmSkillMethod: draft.confirmSkillMethod } }] }
    }
  });
}

const workspaceTools = new Set<string>(WORKSPACE_OPERATION_TOOL_NAMES);
const structuralWrites = new Set([
  "vdt.create_draft", "vdt.add_driver", "vdt.add_drivers_batch", "vdt.set_formula", "vdt.set_decomposition_plan",
  "vdt.reparent_branch", "skill.seed_topology", "skill.seed_draft_from_recipe", "excavation.seed_topology"
]);
const ollamaRelationshipDiscoveryTools = new Set(["skill.list", "skill.search", "skill.read"]);
const ollamaFirstSelectedPlanTools = new Set(["vdt.set_decomposition_plan", "data.list_sources", "tools.describe"]);
export const LOCAL_MODEL_UPFRONT_TOOLS = new Set([
  ...workspaceTools, PROPOSE_OUTCOME, "project.get_current", "vdt.probe_factor", "vdt.read_decomposition_assumptions", "vdt.record_decomposition_assumption",
  "data.open_file_import", "data.apply_file_branch",
  "tools.describe", "data.list_sources", "data.inspect", "data.read_rows", "data.aggregate", "data.write_inputs", "run.request_finish", "vdt.create_draft", "vdt.update_node", "vdt.set_formula",
  "vdt.update_input_values_batch", "vdt.fill_input_values_batch", "vdt.add_driver", "vdt.add_drivers_batch", "vdt.validate", "vdt.calculate",
  "skill.open_review", "skill.list", "skill.search", "skill.read", "skill.select", "skill.report_gap", "skill.compile_recipe", "skill.seed_draft_from_recipe", "skill.seed_topology", "excavation.seed_topology"
  ,"vdt.set_decomposition_plan", "vdt.inspect_hierarchy", "vdt.reparent_branch"
]);
const singletonTools = new Set([
  "data.open_file_import", "data.apply_file_branch",
  "scenario.save", "scenario.edit", "version.edit", "vdt.record_decomposition_assumption", "vdt.update_input_values_batch",
  PROPOSE_OUTCOME, "run.request_finish", "user.ask", "user.request_approval", "approval.request",
  "tools.describe", "skill.search", "skill.list", "skill.read", "skill.select", "skill.report_gap", "skill.compile_recipe", "skill.seed_topology",
  "vdt.create_draft", "skill.seed_draft_from_recipe", "excavation.seed_topology", "vdt.fill_input_values_batch", "vdt.add_drivers_batch", "data.list_sources", "data.inspect", "data.read_rows", "data.aggregate", "data.write_inputs"
  ,"vdt.set_decomposition_plan", "vdt.reparent_branch"
]);

type PlannedDriverChoices = {
  additions: Array<{ parentNodeId: string; nodeIds: string[] }>;
  plannedKinds?: Record<string, VdtDecompositionPlan["nodes"][number]["kind"]>;
  calculatedIds?: string[];
};

type NativeSkillChoices = {
  resolution: LocalSkillResolution;
  readableIds: string[];
  selectableReads: LocalSkillResolution["readReceipts"];
};

function nativeSkillChoices(observation?: JsonObject): NativeSkillChoices | undefined {
  const candidate = observation?.skillResolution;
  if (!isObject(candidate) || !Array.isArray(candidate.readReceipts)) return;
  const resolution = candidate as LocalSkillResolution;
  const readIds = new Set(resolution.readReceipts.map((receipt) => receipt.skillId));
  const discoveredIds = Array.isArray(observation?.discoveredSkillIds)
    ? observation.discoveredSkillIds.filter((id): id is string => typeof id === "string") : [];
  const scopedIds = observation?.readinessPurpose === "structural_model" && !resolution.pinnedSkillId
    ? new Set(resolution.searchCandidateIds ?? []) : undefined;
  const unreadScopedIds = scopedIds && new Set(resolution.unreadScopedCandidateIds
    ?? [...scopedIds].filter(id => !readIds.has(id)));
  const readableIds = resolution.pinnedSkillId
    ? (resolution.selectedSkillId || resolution.pinAwaitingConfirmation ? [] : [resolution.pinnedSkillId])
    : scopedIds && resolution.unreadScopedCandidateIds
      ? resolution.unreadScopedCandidateIds.filter(id => scopedIds.has(id))
      : discoveredIds.filter(id => unreadScopedIds ? unreadScopedIds.has(id) : !readIds.has(id));
  const selectableReads = resolution.readReceipts
    .filter(({ skillId }) => skillId !== resolution.selectedSkillId && (!scopedIds || scopedIds.has(skillId) && !unreadScopedIds?.has(skillId))
      && (!resolution.pinnedSkillId || resolution.pinAwaitingConfirmation && resolution.pinnedSkillId === skillId));
  return { resolution, readableIds, selectableReads };
}

/** Native constrained decoding must know each tool's argument shape, not just
 * the outer turn envelope. Keep the immutable public catalog across turns;
 * introspection can refine its schemas but cannot add tools to the allowlist. */
export class LocalModelOutputSchema {
  private readonly tools = new Map<string, JsonObject>();
  private readonly admittedNames = new Set<string>();
  private readonly describedNames = new Set<string>();
  private lazy = false;
  private mode: unknown;
  private initialized = false;
  private finishReceiptId: string | undefined;
  private callableNames: string[] | undefined;
  private readonly mutatingNames = new Set<string>();
  private readonly datasets = new Map<string, Map<string,string[]>>();
  private sourcesListed = false;
  private fileIntent: unknown;
  private filePreview: string | undefined;
  private readonly verification = new LocalModelVerification();

  admits(name: string): boolean { return this.admittedNames.has(name); }
  availableToolNames(): string[] { return this.callableNames ?? [...this.tools.keys()]; }
  verificationProgress(): LocalModelVerificationProgress | undefined { return this.verification.progress(); }

  forPrompt(schema: unknown, prompt: string, workingContext?: unknown,
    stage?: "plan_correction" | "skill_discovery" | "first_selected_plan"): unknown {
    let input: unknown;
    try { input = JSON.parse(prompt); } catch { /* Ordinary provider calls have no tool catalog. */ }
    if (isObject(input) && isObject(input.delta)) this.observe(input.delta);
    const observation = isObject(workingContext) ? workingContext : undefined;
    const skills = nativeSkillChoices(observation);
    const constructionPlan = observation?.constructionPlan;
    const planned = observation?.readinessPurpose === "structural_model" && isObject(constructionPlan)
      && Array.isArray(constructionPlan.additions) ? constructionPlan as PlannedDriverChoices : undefined;
    const buildingStructure = observation?.constructingTree === true && observation.needsStructure === true;
    const existingWorkspace = observation?.constructingTree === false && this.mode !== "deepen_node";
    const focus = existingWorkspace && isObject(observation?.focusedBaselineEdit)
      && observation.readinessPurpose !== "answer" ? observation.focusedBaselineEdit : undefined;
    const nextDeliveryTool = existingWorkspace && isObject(observation?.namedWorkbookDelivery)
      ? observation.namedWorkbookDelivery.nextTool : undefined;
    const delta = isObject(input) && isObject(input.delta) ? input.delta : undefined;
    const currentResults = Array.isArray(delta?.results) ? delta.results : [];
    const deliveryTool = typeof nextDeliveryTool === "string" && this.tools.has(nextDeliveryTool)
      && !currentResults.some(result => isObject(result) && result.toolName === nextDeliveryTool && result.status === "failed")
      ? nextDeliveryTool : undefined;
    const awaitingSkillResolution = skills
      ? !skills.resolution.selectedSkillId && !skills.resolution.gapReported
      : buildingStructure && observation.hasReadSkill === false;
    const structuralDiscovery = observation?.readinessPurpose === "structural_model" && awaitingSkillResolution
      && skills && !skills.resolution.pinnedSkillId ? skills : undefined;
    const completeCatalog = structuralDiscovery?.resolution.catalogBrowsed === true
      && structuralDiscovery.resolution.nextCatalogOffset === undefined;
    const searched = structuralDiscovery?.resolution.searchCandidateIds !== undefined;
    const structuralGapAvailable = completeCatalog && searched && !observation?.pendingSkillMethod
      && structuralDiscovery.resolution.gapAvailable
      && (structuralDiscovery.resolution.unreadScopedCandidateIds
        ?? structuralDiscovery.resolution.searchCandidateIds?.filter(id =>
          !structuralDiscovery.selectableReads.some(receipt => receipt.skillId === id)))?.length === 0;
    const emptyScopedSearch = structuralGapAvailable && structuralDiscovery.resolution.searchCandidateIds?.length === 0;
    const scopedReadResults = delta?.type === "checkpoint_inputs" && isObject(delta.checkpointDelta)
      && Array.isArray(delta.checkpointDelta.results) ? delta.checkpointDelta.results : currentResults;
    const pendingScopedRead = completeCatalog && searched && structuralDiscovery.readableIds.length > 0 && this.tools.has("skill.read");
    const attemptedScopedRead = scopedReadResults.some(result => isObject(result) && result.toolName === "skill.read");
    const topologies = Array.isArray(observation?.readTopologyDefinitions)
      ? observation.readTopologyDefinitions.filter((entry) =>
        !skills || Boolean(skills.resolution.selectedSkillId) && isObject(entry) && entry.skillId === skills.resolution.selectedSkillId)
      : [];
    this.verification.observe(isObject(input) ? input.delta : undefined, observation?.revision, this.admittedNames, observation?.readinessPurpose);
    const verification = observation?.constructingTree === true && observation.projectReadyForFinish === true
      ? this.verification.progress() : undefined;
    const eligible = [...this.tools].filter(([name]) => {
      if (this.finishReceiptId) return false;
      if (observation?.outcomeAdmissionPending === true) return name === PROPOSE_OUTCOME;
      if (name === PROPOSE_OUTCOME) return false;
      if (name === "skill.open_review") return observation?.readinessPurpose === "answer";
      if (observation?.readinessPurpose === "answer"
        && (this.mutatingNames.has(name) || ["approval.request", "user.request_approval"].includes(name))) return false;
      if (name === "vdt.update_input_values_batch") return observation?.groupedBaselineEdit === "pending";
      if (observation?.groupedBaselineEdit === "pending" && this.mutatingNames.has(name)) return false;
      if (deliveryTool) return name === deliveryTool;
      if (focus && !currentResults.some(result => isObject(result) && result.status === "failed")) {
        // Keep the independent question branch. A valid graph alone cannot finish an edit.
        if (focus.current !== focus.requested && this.tools.has("vdt.update_node")) return name === "vdt.update_node";
        if (focus.current === focus.requested && observation?.projectReadyForFinish === true
          && this.tools.has("run.request_finish")) return name === "run.request_finish";
      }
      if (completeCatalog && !searched) return name === "skill.search";
      if (pendingScopedRead) return name === "skill.read" || (attemptedScopedRead && name === "skill.search");
      if (emptyScopedSearch) return name === "skill.report_gap";
      if (structuralGapAvailable && structuralDiscovery.selectableReads.length > 0
        && this.tools.has("skill.select") && this.tools.has("skill.report_gap")) {
        return name === "skill.select" || name === "skill.report_gap";
      }
      if (observation?.readinessPurpose === "structural_model" && skills?.resolution.gapReported && name.startsWith("skill.")) return false;
      if (this.lazy && !this.describedNames.has(name)) {
        if (existingWorkspace && structuralWrites.has(name)) return false;
        if (existingWorkspace && name === "scenario.edit" && this.admittedNames.has("scenario.save")) return false;
        if ((observation?.constructingTree === true || this.mode === "deepen_node") && workspaceTools.has(name)) return false;
      }
      if (verification?.completed.some((tool) => tool === name)) return false;
      if (name === "run.request_finish" && verification?.pending.length) return false;
      if (planned && name === "vdt.add_driver" && !planned.additions.length) return false;
      if (planned && name === "vdt.add_drivers_batch" && !planned.additions.some(layer => layer.nodeIds.length > 1)) return false;
      if (planned && name === "vdt.set_formula" && !planned.calculatedIds?.length) return false;
      if(observation?.hierarchyRequired===true&&observation.hasDecompositionPlan===false&&["vdt.add_driver","vdt.add_drivers_batch","skill.seed_topology","skill.seed_draft_from_recipe","excavation.seed_topology","vdt.instantiate_subtree"].includes(name))return false;
      if (this.fileIntent && name === "data.write_inputs") return false;
      if (name === "data.open_file_import" && this.fileIntent === "ask") return false;
      if (name === "data.apply_file_branch" && (this.fileIntent !== "build" || !this.filePreview)) return false;
      if (this.fileIntent && this.mutatingNames.has(name) && observation?.constructingTree === false && name !== "data.apply_file_branch") return false;
      if(name==="data.list_sources"&&this.sourcesListed)return false;
      if(name==="data.inspect"&&this.datasets.size&&[...this.datasets.values()].every(t=>t.size))return false;
      if(name.startsWith("data.")&&name!=="data.list_sources"&&!this.datasets.size)return false;
      if(["data.read_rows","data.aggregate","data.write_inputs","data.open_file_import"].includes(name)&&![...this.datasets.values()].some(t=>t.size))return false;
      if(name==="data.write_inputs"&&observation?.unfilledInputCount===0)return false;
      if (name === "skill.seed_topology" && !topologies.length) return false;
      if (name === "skill.report_gap" && !skills) return false;
      if (skills) {
        const { catalogBrowsed, nextCatalogOffset, gapAvailable, pinnedSkillId, selectedSkillId } = skills.resolution;
        if (awaitingSkillResolution) {
          if (pinnedSkillId) return skills.resolution.pinAwaitingConfirmation ? name === "skill.select" : name === "skill.read";
          if (!catalogBrowsed) return name === "skill.list";
          return (name === "skill.list" && nextCatalogOffset !== undefined)
            || (name === "skill.report_gap" && (structuralDiscovery ? structuralGapAvailable : gapAvailable)) || name === "skill.search"
            || (name === "skill.read" && skills.readableIds.length > 0)
            || (name === "skill.select" && skills.selectableReads.length > 0);
        }
        if (name === "skill.report_gap" || (buildingStructure && ["skill.list", "skill.search"].includes(name))) return false;
        if (name === "skill.read" && !skills.readableIds.length) return false;
        if (name === "skill.select" && !skills.selectableReads.length) return false;
        if (["skill.compile_recipe", "skill.seed_draft_from_recipe"].includes(name) && !selectedSkillId) return false;
        if (name === "excavation.seed_topology" && selectedSkillId !== "mining.excavation") return false;
      }
      if (!skills && awaitingSkillResolution) {
        const foundSkills = Array.isArray(observation?.discoveredSkillIds) && observation.discoveredSkillIds.length > 0;
        return foundSkills ? name === "skill.read" : ["skill.list", "skill.search"].includes(name);
      }
      if (!skills && buildingStructure && observation.hasReadSkill === true) {
        if (["skill.list", "skill.search"].includes(name)) return false;
        if (name === "skill.read" && (!Array.isArray(observation.readSkillIds) || !Array.isArray(observation.discoveredSkillIds)
          || observation.discoveredSkillIds.every((id) => (observation.readSkillIds as unknown[]).includes(id)))) return false;
      }
      if (observation?.needsStructure === true && ["vdt.update_node", "vdt.set_formula", "vdt.fill_input_values_batch", "excavation.write_input_value", "vdt.validate", "vdt.calculate", "project.get_current", "project.read_current"].includes(name)) return false;
      if (observation?.constructingTree === true && observation.projectReadyForFinish === false && ["vdt.validate", "vdt.calculate"].includes(name)) return false;
      if (name === "run.request_finish" && observation?.projectReadyForFinish === false) return false;
      if (observation?.constructingTree === true && observation.needsStructure === false && ["vdt.create_draft", "skill.seed_draft_from_recipe", "skill.seed_topology", "excavation.seed_topology"].includes(name)) return false;
      if (name === "vdt.fill_input_values_batch" && observation?.unfilledInputCount === 0) return false;
      return observation?.writableInputCount !== 0 || !["vdt.fill_input_values_batch", "excavation.write_input_value"].includes(name);
    });
    const offered = stage === "plan_correction" ? eligible.filter(([name]) => name === "vdt.set_decomposition_plan")
      : stage === "skill_discovery" ? eligible.filter(([name]) => ollamaRelationshipDiscoveryTools.has(name))
      : stage === "first_selected_plan" ? eligible.filter(([name]) => ollamaFirstSelectedPlanTools.has(name)) : eligible;
    this.callableNames = offered.map(([name]) => name);
    const copy = structuredClone(schema);
    if (!isObject(copy) || !isObject(copy.properties)) return copy;
    const exchangeId = isObject(input) && typeof input.exchangeId === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(input.exchangeId)
      ? input.exchangeId : undefined;
    if (exchangeId && isObject(copy.properties.turnId)) copy.properties.turnId.const = exchangeId;
    if (isObject(copy.properties.sessionState)) copy.properties.sessionState.maxLength = 512;
    const message = copy.properties.assistantMessage;
    if (isObject(message) && Array.isArray(message.anyOf)) {
      let options = message.anyOf;
      if (isObject(input) && isObject(input.delta) && input.delta.type === "initial_context") {
        // The canonical engine requires a visible first response. Enforce the
        // opening message in native decoding instead of failing after a silent
        // but otherwise valid first tool batch from a small model.
        options = options.filter((option) => !isObject(option) || option.type !== "null");
        message.anyOf = options;
      }
      for (const option of options) {
        if (isObject(option) && isObject(option.properties) && isObject(option.properties.text)) option.properties.text.maxLength = 500;
        if (exchangeId && isObject(option) && isObject(option.properties) && isObject(option.properties.messageId)) option.properties.messageId.const = `${exchangeId}:opening`;
      }
    }
    if (observation?.outcomeAdmissionPending === true || existingWorkspace || (isObject(input) && isObject(input.delta) && input.delta.type !== "initial_context")) {
      copy.properties.assistantMessage = { type: "null" };
    }
    const action = copy.properties.action;
    if (!isObject(action) || !Array.isArray(action.anyOf)) return copy;
    action.anyOf = action.anyOf.flatMap((alternative) => {
      if (!isObject(alternative) || !isObject(alternative.properties)) return [alternative];
      const kind = isObject(alternative.properties.type) ? alternative.properties.type.const : undefined;
      if (stage === "skill_discovery" && kind !== "action_batch") return [];
      if ((stage === "plan_correction" || stage === "first_selected_plan") && kind !== "action_batch" && kind !== "question") return [];
      if (this.initialized && kind === "final" && !this.finishReceiptId) return [];
      if (this.finishReceiptId && kind !== "final") return [];
      if (this.finishReceiptId && isObject(alternative.properties.finishReceiptId)) alternative.properties.finishReceiptId.const = this.finishReceiptId;
      // Run the already authorized read-only checks before deciding whether
      // business clarification is needed. Once checked, real questions remain
      // available; calculability alone does not establish business completeness.
      if (kind === "question" && (deliveryTool || verification?.pending.length)) return [];
      if (exchangeId && isObject(alternative.properties.messageId)) alternative.properties.messageId.const = `${exchangeId}:message`;
      if (exchangeId && isObject(alternative.properties.questionSetId)) alternative.properties.questionSetId.const = `${exchangeId}:questions`;
      if (isObject(alternative.properties.text)) alternative.properties.text.maxLength = 1_000;
      const batch = alternative.properties.batch;
      if (!isObject(batch) || !isObject(batch.properties)) return [alternative];
      const calls = batch.properties.calls;
      if (!isObject(calls) || !isObject(calls.items) || !isObject(calls.items.properties)) return [alternative];
      calls.maxItems = 3;
      if (this.tools.size === 0) return [alternative];
      const call = calls.items;
      const properties = call.properties as JsonObject;
      const variants: JsonObject[] = [];
      for (const singleton of [false, true]) {
        const selected = offered.filter(([name]) => singletonTools.has(name) === singleton);
        if (!selected.length) continue;
        const option = structuredClone(alternative);
        const optionBatch = (option.properties as JsonObject).batch as JsonObject;
        if (exchangeId && isObject((optionBatch.properties as JsonObject).batchId)) ((optionBatch.properties as JsonObject).batchId as JsonObject).const = `${exchangeId}:batch`;
        const choices = selected.map(([name, args]) => {
          const grounded = name === "vdt.set_formula" && planned?.calculatedIds?.length
            ? groundNodeIds(name, args, planned.calculatedIds, [], [])
            : groundNativeSkillArguments(name, args, skills)
            ?? groundExistingIds(name, args, name === "skill.seed_topology" ? { ...observation, readTopologyDefinitions: topologies } : observation);
          const bounded = planned && ["vdt.add_driver", "vdt.add_drivers_batch"].includes(name)
            ? plannedDriverArguments(name, args, planned, observation) ?? grounded
            : boundConstructionArguments(name, grounded, observation);
          const literal = groundLiteralValues(name, bounded, observation);
          const projected = name === "vdt.set_decomposition_plan" && buildingStructure && observation?.readinessPurpose === "structural_model"
            && observation?.hasDecompositionPlan === false && observation.nodeCount === 1
            ? constructionPlanArguments(literal, observation.rootNodeId, true, true)
            : projectNativeInputBatchSchema(name, literal, observation);
          return {
            ...call, properties: { ...properties, toolName: { type: "string", const: name }, args: this.groundDataArguments(name, projected) }
          };
        });
        // Tuple positions give every call a stable unique ID in this exchange.
        // Only transport identifiers are host-namespaced; the model still
        // chooses every tool, argument, node, formula and value.
        const items = exchangeId
          ? Array.from({ length: singleton || focus ? 1 : 3 }, (_, index) => ({ anyOf: choices.map((choice) => ({
            ...choice, properties: { ...choice.properties, externalCallId: { ...(properties.externalCallId as JsonObject), const: `${exchangeId}:call:${index + 1}` } }
          })) }))
          : { anyOf: choices };
        (optionBatch.properties as JsonObject).calls = {
          ...calls, maxItems: singleton || focus ? 1 : 3,
          items, ...(exchangeId ? { additionalItems: false } : {})
        };
        variants.push(option);
      }
      return variants;
    });
    return copy;
  }

  private observe(delta: JsonObject): void {
    if (delta.type === "initial_context" && isObject(delta.context) && Array.isArray(delta.context.tools)) {
      if (this.initialized) return; // A logical provider cannot replace its pinned catalog.
      this.initialized = true;
      this.lazy = delta.context.tools.some((tool) => isObject(tool) && tool.name === "tools.describe");
      this.mode = isObject(delta.context.brief) ? delta.context.brief.mode : undefined;
      if (isObject(delta.context.brief) && isObject(delta.context.brief.fileRequest)) this.fileIntent = delta.context.brief.fileRequest.intent;
      for (const tool of delta.context.tools) {
        if (isObject(tool) && typeof tool.name === "string" && isObject(tool.inputJsonSchema)) {
          if (tool.name === "vdt.create_draft" && isObject(delta.context.brief) && delta.context.brief.mode !== "generate_vdt") continue;
          this.admittedNames.add(tool.name);
          if (tool.mutatesProject === true) this.mutatingNames.add(tool.name);
          if (!this.lazy || LOCAL_MODEL_UPFRONT_TOOLS.has(tool.name)) {
            this.tools.set(tool.name, structuredClone(tool.inputJsonSchema));
          }
        }
      }
    } else if (delta.type === "checkpoint_inputs" && isObject(delta.checkpointDelta)) {
      this.observe(delta.checkpointDelta);
      if (Array.isArray(delta.inputs) && delta.inputs.some((input) => isObject(input) && ["user_answer", "user_instruction"].includes(String(input.type)))) { this.finishReceiptId = undefined; this.sourcesListed=false; this.datasets.clear(); }
    } else if (delta.type === "human_inputs") {
      this.finishReceiptId = undefined;
      this.sourcesListed=false; this.datasets.clear();
    } else if ((delta.type === "tool_results" || delta.type === "manual_reconciliation") && Array.isArray(delta.results)) {
      for (const result of delta.results) {
        if(isObject(result)&&this.admittedNames.has(String(result.toolName))&&["succeeded","replayed"].includes(String(result.status))&&isObject(result.payload)&&isObject(result.payload.output)){
          const output=result.payload.output;
          if (result.toolName === "data.open_file_import") {
            this.filePreview = output.status === "file_preview_ready" && typeof output.controlId === "string" ? output.controlId : undefined;
          }
          if (result.payload.projectChanged === true) this.filePreview = undefined;
          if(result.toolName==="data.list_sources"&&Array.isArray(output.sources)){
            this.sourcesListed=true;
            for(const source of output.sources.slice(0,20))if(isObject(source)&&typeof source.datasetId==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(source.datasetId)&&!this.datasets.has(source.datasetId))this.datasets.set(source.datasetId,new Map());
          }
          if(result.toolName==="data.inspect"&&typeof output.datasetId==="string"&&this.datasets.has(output.datasetId)&&Array.isArray(output.tables)){
            const tables=this.datasets.get(output.datasetId)!;
            for(const table of output.tables.slice(0,25))if(isObject(table)&&typeof table.tableId==="string"&&Array.isArray(table.columns))tables.set(table.tableId,table.columns.filter((c):c is string=>typeof c==="string").slice(0,80));
          }
        }
        if (isObject(result) && result.resultCode === "STALE_REVISION") this.finishReceiptId = undefined;
        if (isObject(result) && ["succeeded", "replayed"].includes(String(result.status)) && isObject(result.payload)) {
          if (result.payload.projectChanged === true) this.finishReceiptId = undefined;
          if (result.toolName === "run.request_finish" && this.admittedNames.has("run.request_finish")
            && typeof result.payload.receiptId === "string" && result.payload.receiptId.length > 0
            && typeof result.payload.receiptHash === "string" && /^sha256:[a-f0-9]{64}$/.test(result.payload.receiptHash)) this.finishReceiptId = result.payload.receiptId;
        }
        if (!isObject(result) || result.toolName !== "tools.describe" || !["succeeded", "replayed"].includes(String(result.status)) || !isObject(result.payload)
          || !isObject(result.payload.output) || !Array.isArray(result.payload.output.tools)) continue;
        for (const tool of result.payload.output.tools) {
          if (isObject(tool) && typeof tool.name === "string" && this.admittedNames.has(tool.name) && isObject(tool.inputJsonSchema)) {
            this.describedNames.add(tool.name);
            this.tools.set(tool.name, structuredClone(tool.inputJsonSchema));
          }
        }
      }
    }
  }

  /** Constrain only identities/columns actually returned by this run's Gateway.
   * Selecting a source/table/metric remains the actor's choice; ownership and
   * complete-data validation remain canonical tool checks. */
  private groundDataArguments(name:string,schema:JsonObject):JsonObject {
    if (name === "data.apply_file_branch") return this.filePreview
      ? { ...schema, properties: { controlId: { type: "string", const: this.filePreview } } } : schema;
    if(!name.startsWith("data.")||name==="data.list_sources"||!this.datasets.size)return schema;
    const variants:JsonObject[]=[];
    for(const [datasetId,tables]of this.datasets){
      for(const [tableId,columns]of name==="data.inspect"?[[undefined,[]]as const]:tables){
        const copy=structuredClone(schema);if(!isObject(copy.properties))continue;
        copy.properties.datasetId={type:"string",const:datasetId};
        if(tableId!==undefined)copy.properties.tableId={type:"string",const:tableId};
        const restrict=(p:unknown,key:string)=>{if(isObject(p)&&isObject(p[key]))p[key]={...p[key]as JsonObject,enum:columns};};
        if (name === "data.open_file_import") {
          for (const key of ["valueColumn", "eventIdColumn", "dateColumn"]) restrict(copy.properties, key);
          const categories = copy.properties.categoryColumns;
          if (isObject(categories) && isObject(categories.items)) categories.items = { ...categories.items, enum: columns };
          for (const key of ["rowFilter", "classification"]) {
            const scope = copy.properties[key];
            if (isObject(scope)) restrict(scope.properties, "column");
          }
        }
        const metrics=copy.properties.metrics;
        if(isObject(metrics)&&isObject(metrics.items)&&isObject(metrics.items.properties)){restrict(metrics.items.properties,"column");restrict(metrics.items.properties,"denominatorColumn");}
        const groups=copy.properties.groupBy;if(isObject(groups)&&isObject(groups.items))groups.items={...groups.items,enum:columns};
        const filters=copy.properties.filters;if(isObject(filters)&&isObject(filters.items)&&isObject(filters.items.properties))restrict(filters.items.properties,"column");
        variants.push(copy);
      }
    }
    return variants.length===1?variants[0]!:variants.length?{anyOf:variants}:schema;
  }
}

function groundNativeSkillArguments(name: string, schema: JsonObject, choices?: NativeSkillChoices): JsonObject | undefined {
  if (!choices || !isObject(schema.properties)) return;
  const properties = schema.properties;
  if (name === "skill.list" && isObject(properties.offset)) {
    const offset = choices.resolution.nextCatalogOffset;
    return {
      ...schema,
      properties: { ...properties, offset: { ...properties.offset, const: offset ?? 0 } },
      ...(offset !== undefined ? { required: [...new Set([...(Array.isArray(schema.required) ? schema.required : []), "offset"])] } : {})
    };
  }
  const skillIdSchema = properties.skillId;
  if (!isObject(skillIdSchema)) return;
  if (name === "skill.select" && isObject(properties.readReceiptId)) {
    const readReceiptSchema = properties.readReceiptId;
    const variants = choices.selectableReads.map(({ skillId, readReceiptId }) => ({
      ...schema,
      properties: {
        ...properties,
        skillId: { ...skillIdSchema, const: skillId },
        readReceiptId: { ...readReceiptSchema, const: readReceiptId }
      },
      required: [...new Set([...(Array.isArray(schema.required) ? schema.required : []), "readReceiptId"])]
    }));
    return variants.length === 1 ? variants[0] : { anyOf: variants };
  }
  if (name === "skill.read") {
    return { ...schema, properties: { ...properties, skillId: { ...skillIdSchema, enum: choices.readableIds } } };
  }
  if (["skill.compile_recipe", "skill.seed_draft_from_recipe"].includes(name) && choices.resolution.selectedSkillId) {
    return { ...schema, properties: { ...properties, skillId: { ...skillIdSchema, const: choices.resolution.selectedSkillId } } };
  }
}

/** Keep native construction steps small and make new IDs usable in formulas.
 * The model authors the IDs and all business fields; canonical tools retain
 * their full schemas and validate every call normally. */
export function boundConstructionArguments(name: string, schema: JsonObject, observation?: JsonObject): JsonObject {
  if (observation?.constructingTree === true && name === "skill.search" && isObject(schema.properties)) {
    const copy = structuredClone(schema); const properties = copy.properties as JsonObject;
    properties.maxSkills = { type: "integer", minimum: 3, maximum: 6 };
    copy.required = [...new Set([...(Array.isArray(copy.required) ? copy.required : []), "maxSkills"])];
    for (const [field, maxLength] of [["businessContext", 600], ["goal", 300]] as const)
      if (isObject(properties[field])) properties[field] = { ...properties[field], maxLength };
    return copy;
  }
  if (observation?.constructingTree !== true || !["vdt.add_driver", "vdt.add_drivers_batch"].includes(name)) return schema;
  const copy = structuredClone(schema);
  if (!isObject(copy.properties)) return schema;
  let driver = copy;
  if (name === "vdt.add_drivers_batch") {
    const drivers = copy.properties.drivers;
    if (!isObject(drivers) || !isObject(drivers.items)) return schema;
    drivers.maxItems = Math.min(typeof drivers.maxItems === "number" ? drivers.maxItems : 4, 4);
    driver = drivers.items;
    delete copy.properties.parentFormula;
  }
  if (!isObject(driver.properties)) return copy;
  // Structural creation cannot use symbolic placeholders as if they were
  // existing values. The next observation exposes IDs for separate model-
  // authored input fills and formula assignments.
  delete driver.properties.formula;
  delete driver.properties.baselineValue;
  if (isObject(driver.properties.nodeId)) {
    driver.properties.nodeId = { ...driver.properties.nodeId, minLength: 1, maxLength: 80, pattern: "^[a-z][a-z0-9_]*$" };
    driver.required = [...new Set([...(Array.isArray(driver.required) ? driver.required : []), "nodeId"])];
  }
  for (const field of ["description", "aiRationale"]) {
    if (isObject(driver.properties[field])) driver.properties[field] = { ...driver.properties[field], maxLength: 160 };
  }
  const assumptions = driver.properties.assumptions;
  if (isObject(assumptions)) {
    assumptions.maxItems = 2;
    if (isObject(assumptions.items)) assumptions.items.maxLength = 160;
  }
  const parent = driver.properties.parentNodeId;
  if (name === "vdt.add_drivers_batch" && isObject(parent) && Array.isArray(parent.enum) && parent.enum.length) {
    // A canonical batch contains siblings. Each alternative leaves the model
    // free to choose a current parent, then fixes it for every batch item.
    const alternatives = parent.enum.map((id) => {
      const option = structuredClone(copy);
      const items = ((option.properties as JsonObject).drivers as JsonObject).items as JsonObject;
      (items.properties as JsonObject).parentNodeId = { ...parent, const: id, enum: [id] };
      return option;
    });
    return alternatives.length === 1 ? alternatives[0]! : { anyOf: alternatives };
  }
  return copy;
}

export function plannedDriverArguments(
  name: string, schema: JsonObject, plan: PlannedDriverChoices, observation: JsonObject | undefined
): JsonObject | undefined {
  const batch = name === "vdt.add_drivers_batch";
  const variants = plan.additions.flatMap(({ parentNodeId: parent, nodeIds: ids }) => {
    if (batch && ids.length < 2) return [];
    const option = boundConstructionArguments(name, groundNodeIds(name, schema, [parent], [], []), observation);
    if (!isObject(option.properties)) return [];
    const drivers = option.properties.drivers;
    const driver = batch && isObject(drivers) ? drivers.items : option;
    if (!isObject(driver) || !isObject(driver.properties)) return [];
    const byKind = new Map<VdtDecompositionPlan["nodes"][number]["kind"] | undefined, string[]>();
    for (const id of ids) {
      const kind = plan.plannedKinds?.[id];
      const group = byKind.get(kind) ?? [];
      group.push(id);
      byKind.set(kind, group);
    }
    const typedDrivers = [...byKind].map(([kind, nodeIds]) => {
      const args = structuredClone(driver);
      const fields = args.properties as JsonObject;
      fields.parentNodeId = { type: "string", const: parent };
      fields.nodeId = { type: "string", enum: nodeIds };
      const types = kind && plannedFactorNodeTypes(kind);
      if (types) {
        fields.type = types.length === 1 ? { type: "string", const: types[0] } : { type: "string", enum: types };
        args.required = [...new Set([...(Array.isArray(args.required) ? args.required : []), "type"])];
      }
      return args;
    });
    if (!batch || !isObject(drivers)) return typedDrivers;
    drivers.items = typedDrivers.length > 1 ? { anyOf: typedDrivers } : typedDrivers[0];
    if (typeof drivers.maxItems === "number") drivers.maxItems = Math.min(ids.length, drivers.maxItems);
    return [option];
  });
  return variants.length > 1 ? { anyOf: variants } : variants[0];
}

/** Literal constraints do not interpret a number or assign it to a metric.
 * The model chooses the target, value and provenance. A user-provided claim
 * must choose an actual number and exact quote; estimates remain unrestricted. */
export function groundLiteralValues(name: string, schema: JsonObject, observation?: JsonObject, allowAssumptions = true): JsonObject {
  if (name !== "vdt.fill_input_values_batch" || observation?.constructingTree !== true || !Array.isArray(observation.literalUserQuantities)) return schema;
  const copy = structuredClone(schema);
  if (!isObject(copy.properties) || !isObject(copy.properties.values) || !isObject(copy.properties.values.items)) return schema;
  const item = copy.properties.values.items;
  if (!isObject(item.properties)) return schema;
  const properties = item.properties;
  const groups = new Map<number, string[]>();
  for (const fact of observation.literalUserQuantities) {
    if (!isObject(fact) || typeof fact.value !== "number" || !Number.isFinite(fact.value) || typeof fact.quote !== "string") continue;
    groups.set(fact.value, [...new Set([...(groups.get(fact.value) ?? []), fact.quote])]);
  }
  if (!groups.size && !allowAssumptions) return schema;
  copy.properties.values.items = { anyOf: [
    ...(allowAssumptions ? [{ ...item, properties: { ...properties, provenance: { type: "string", const: "default_assumption" } } }] : []),
    ...[...groups].map(([value, quotes]) => ({ ...item, properties: {
      ...properties, value: { type: "number", const: value }, provenance: { type: "string", const: "user_provided_value" },
      note: { ...(isObject(properties.note) ? properties.note : {}), enum: quotes }
    } }))
  ] };
  return copy;
}

/** Ground only existing-target fields. New node IDs remain agent-authored.
 * An incomplete graph projection must never become an exhaustive allowlist. */
export function groundExistingIds(name: string, schema: JsonObject, observation?: JsonObject): JsonObject {
  const focus = observation?.focusedBaselineEdit;
  if (name === "vdt.update_node" && isObject(focus) && typeof focus.nodeId === "string"
    && typeof focus.quote === "string" && focus.quote && focus.current !== focus.requested && isObject(schema.properties) && isObject(schema.properties.patch)) {
    return { type: "object", additionalProperties: false, required: ["nodeId", "patch"], properties: {
      nodeId: { type: "string", const: focus.nodeId },
      patch: { type: "object", additionalProperties: false, required: ["baselineValue", "valueSource"],
        properties: {
          baselineValue: { type: "number" },
          valueSource: { type: "object", additionalProperties: false, required: ["sourceTier", "note"], properties: {
            sourceTier: { type: "string", const: "user_input" }, note: { type: "string", const: focus.quote }
          } }
        } }
    } };
  }
  if (name === "scenario.compare" && observation?.scenariosTruncated === false && Array.isArray(observation.scenarios)
    && observation.scenarios.length && isObject(schema.properties) && isObject(schema.properties.scenarioId)) {
    const ids = observation.scenarios.map(scenario => isObject(scenario) ? scenario.id : undefined);
    if (ids.every(id => typeof id === "string" && id.length > 0)) {
      return { ...schema, properties: {
        ...schema.properties, scenarioId: { ...schema.properties.scenarioId, enum: ids }
      } };
    }
  }
  const restoreVersionId = observation?.requestedRestoreVersionId;
  const namedDelivery = observation?.namedWorkbookDelivery;
  const requestedName = isObject(namedDelivery) ? namedDelivery.versionName : undefined;
  if (name === "version.edit" && Array.isArray(schema.anyOf)) {
    const kind = typeof restoreVersionId === "string" ? "restore" : typeof requestedName === "string" ? "save" : undefined;
    const field = kind === "restore" ? "versionId" : "name";
    const value = kind === "restore" ? restoreVersionId : requestedName;
    const command = kind && schema.anyOf.find(choice => isObject(choice) && isObject(choice.properties)
      && isObject(choice.properties.kind) && choice.properties.kind.const === kind);
    if (isObject(command) && isObject(command.properties) && isObject(command.properties[field])) {
      return { ...command, properties: { ...command.properties, [field]: { ...command.properties[field], const: value } } };
    }
  }
  const workbookScenario = observation?.requestedWorkbookScenario;
  if (name === "export.excel" && isObject(workbookScenario) && typeof workbookScenario.id === "string"
    && typeof workbookScenario.name === "string" && isObject(schema.properties)) {
    return { ...schema, properties: {
      ...schema.properties,
      ...(isObject(schema.properties.scenarioId) ? { scenarioId: { ...schema.properties.scenarioId, const: workbookScenario.id } } : {}),
      ...(isObject(schema.properties.scenarioName) ? { scenarioName: { ...schema.properties.scenarioName, const: workbookScenario.name } } : {})
    } };
  }
  if (name === "skill.seed_topology" && Array.isArray(observation?.readTopologyDefinitions) && isObject(schema.properties)) {
    const options = observation.readTopologyDefinitions.filter((entry) => isObject(entry) && typeof entry.skillId === "string"
      && Array.isArray(entry.defaultInputIds) && entry.defaultInputIds.every((id) => typeof id === "string"));
    return { anyOf: options.map((entry) => {
      const copy = structuredClone(schema); const properties = copy.properties as JsonObject;
      properties.skillId = { type: "string", const: (entry as JsonObject).skillId };
      properties.defaults = { type: "object", properties: Object.fromEntries(((entry as JsonObject).defaultInputIds as string[]).map((id) => [id, { type: "boolean", const: true }])), additionalProperties: false, maxProperties: 24 };
      return copy;
    }) };
  }
  if (["skill.read", "skill.compile_recipe", "skill.seed_draft_from_recipe"].includes(name) && Array.isArray(observation?.discoveredSkillIds)
    && observation.discoveredSkillIds.length && isObject(schema.properties) && isObject(schema.properties.skillId)) {
    const copy = structuredClone(schema);
    const choices = name === "skill.read" && observation.constructingTree === true && observation.needsStructure === true
      && Array.isArray(observation.readSkillIds) ? observation.discoveredSkillIds.filter((id) => !(observation.readSkillIds as unknown[]).includes(id)) : observation.discoveredSkillIds;
    (copy.properties as JsonObject).skillId = { ...schema.properties.skillId, enum: choices };
    return copy;
  }
  if (!observation || observation.truncated !== false || !Array.isArray(observation.nodeColumns) || !Array.isArray(observation.nodes)) return schema;
  const index = observation.nodeColumns.indexOf("id");
  if (index < 0) return schema;
  const ids = observation.nodes.flatMap((row) => Array.isArray(row) && typeof row[index] === "string" ? [row[index] as string] : []);
  if (!ids.length) return schema;
  const leaves = Array.isArray(observation.inputLeafIds) ? observation.inputLeafIds.filter((id): id is string => typeof id === "string") : ids;
  const unfilled = Array.isArray(observation.unfilledInputLeafIds) ? observation.unfilledInputLeafIds.filter((id): id is string => typeof id === "string") : leaves;
  return groundNodeIds(name, schema, ids, leaves, unfilled);
}

export function groundNodeIds(name: string, schema: JsonObject, ids: string[], leaves: string[], unfilled: string[]): JsonObject {
  const copy = structuredClone(schema);
  const properties = copy.properties;
  if (!isObject(properties)) return copy;
  const restrict = (fields: JsonObject, field: string, choices: string[]) => {
    if (choices.length && isObject(fields[field])) fields[field] = { ...fields[field], enum: choices };
  };
  if (["vdt.update_node", "vdt.set_formula", "vdt.delete_node", "project.get_node", "data.open_file_import"].includes(name)) restrict(properties, "nodeId", ids);
  if(name==="vdt.reparent_branch")for(const field of ["nodeId","parentNodeId","fromParentNodeId"])restrict(properties,field,ids);
  if (name === "vdt.add_driver") restrict(properties, "parentNodeId", ids);
  if (name === "project.get_subtree") restrict(properties, "rootNodeId", ids);
  if (name === "excavation.write_input_value") restrict(properties, "nodeId", leaves);
  const array = properties[name === "vdt.fill_input_values_batch" ? "values" : "drivers"];
  if (["vdt.fill_input_values_batch", "vdt.add_drivers_batch"].includes(name)
    && isObject(array) && isObject(array.items) && isObject(array.items.properties)) {
    restrict(array.items.properties, name === "vdt.fill_input_values_batch" ? "nodeId" : "parentNodeId", name === "vdt.fill_input_values_batch" ? unfilled : ids);
  }
  const bindings=properties.bindings;
  if(name==="data.write_inputs"&&isObject(bindings)&&isObject(bindings.items)&&isObject(bindings.items.properties))restrict(bindings.items.properties,"nodeId",unfilled);
  return copy;
}
import { constructionPlanArguments, projectNativeInputBatchSchema } from "./local-model-output-projection";
