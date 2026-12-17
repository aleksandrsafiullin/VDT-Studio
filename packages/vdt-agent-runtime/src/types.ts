import type {
  CalculationTraceItem,
  VdtBuilderSession,
  VdtChangeSet,
  VdtEdgeRelation,
  VdtNodeStatus,
  VdtNodeType,
  VdtProject,
  VdtWarning
} from "@vdt-studio/vdt-core";
import type { VdtAgentQuestion, VdtSkillRecipe } from "@vdt-studio/vdt-agent";
import type { ProjectRuntimeStateV1, RevisionCommitCommandV2, VdtRevisionHeadV2 } from "@vdt-studio/storage";
import type {
  AgentExecutionSummaryV2,
  AgentSupervisorPersistenceStateV2
} from "./agent-supervisor-persistence";
import type { AgentRunPerformanceTelemetry } from "./performance-telemetry";
import type { AgentDomainPolicySummary } from "./domain-policies";
import type { AgentStructuredFeedback } from "./feedback";
import type { ExecutionExpectation } from "./schemas/agent-run";

export {
  AGENT_RUN_PERFORMANCE_TELEMETRY_GRANT_FIELD_DENYLIST,
  emptyAgentRunPerformanceTelemetry,
  hydrateAgentRunPerformanceTelemetry,
  type AgentRunPerformanceTelemetry
} from "./performance-telemetry";

export type VdtAgentRunStatus =
  | "queued"
  | "running"
  | "needs_user_input"
  | "waiting_approval"
  | "recovery_required"
  | "succeeded"
  | "failed"
  | "cancelled";

export type VdtAgentRunPhase =
  | "classifying_request"
  | "retrieving_skills"
  | "reading_skills"
  | "asking_clarifying_questions"
  | "planning_decomposition"
  | "building_graph"
  | "previewing_mutation"
  | "validating_graph"
  | "repairing_graph"
  | "applying_graph"
  | "reporting";

export type ResearchMode = "auto" | "on" | "off";

export interface ResearchProviderStatus {
  providerConfigured: boolean;
  providerId: string;
}

export type VdtAgentEventType =
  | "run_started"
  | "classification"
  | "skill_search"
  | "skill_selected"
  | "skill_read"
  | "clarifying_questions"
  | "user_answer_received"
  | "user_instruction"
  | "node_decomposition_requested"
  | "assistant_message"
  | "plan_proposed"
  | "tool_call_started"
  | "tool_call_completed"
  | "mutation_proposed"
  | "mutation_applied"
  | "mutation_rejected"
  | "graph_patch"
  | "graph_validation"
  | "manual_change_observed"
  | "repair_started"
  | "final_report"
  | "run_completed"
  | "error";

export interface VdtAgentEvent {
  id: string;
  runId: string;
  seq: number;
  timestamp: string;
  phase: VdtAgentRunPhase;
  type: VdtAgentEventType;
  title: string;
  message: string;
  metadata?: Record<string, unknown> | undefined;
  patch?: VdtChangeSet | undefined;
  questions?: VdtAgentQuestion[] | undefined;
}

export interface VdtAgentSelectedSkill {
  id: string;
  path: string;
  title: string;
  score: number;
  reason: string;
  matchedTerms: string[];
  version?: number | undefined;
  contentHash?: string | undefined;
  source?: "auto" | "user" | "agent" | undefined;
}

export type PublicAgentStatusPhase =
  | "reading_request"
  | "asking_questions"
  | "planning_model"
  | "running_subagents"
  | "building_draft"
  | "checking_model"
  | "waiting_user"
  | "ready"
  | "retryable_error";

export interface PublicAgentStatus {
  phase: PublicAgentStatusPhase;
  message: string;
  updatedAt: string;
  progress?: {
    completed: number;
    total: number;
  } | undefined;
}

export interface AgentAnswerPayload {
  questionId: string;
  selectedOptionIds?: string[] | undefined;
  freeText?: string | undefined;
  fields?: Record<string, string | number> | undefined;
}

export type AgentChatMessageKind =
  | "instruction"
  | "answer"
  | "assistant_message"
  | "question"
  | "status"
  | "draft_ready"
  | "retryable_error"
  | "final_report";

export interface AgentChatMessage {
  id: string;
  runId: string;
  role: "user" | "assistant" | "system";
  kind: AgentChatMessageKind;
  text?: string | undefined;
  questions?: VdtAgentQuestion[] | undefined;
  answers?: AgentAnswerPayload[] | undefined;
  status?: PublicAgentStatus | undefined;
  createdAt: string;
}

export interface AgentThreadContext {
  threadId: string;
  visibleTitle: string;
  brief: {
    rootKpi: string;
    unit?: string | undefined;
    period?: string | undefined;
    industry?: string | undefined;
    businessContext?: string | undefined;
  };
  project?: {
    id: string;
    name: string;
    rootNodeName: string;
    rootNodeUnit?: string | undefined;
  } | undefined;
  visibleMessages: AgentChatMessage[];
}

export interface RetryableAgentError {
  code:
    | "TIMEOUT"
    | "PROVIDER_UNAVAILABLE"
    | "SCHEMA_REPAIR_FAILED"
    | "STRUCTURED_OUTPUT_FAILED"
    | "SUBAGENT_FAILED"
    | "MAX_STEPS_EXCEEDED"
    | "RECOVERY_REQUIRED";
  message: string;
  failedStepId?: string | undefined;
  failedSubagentTaskId?: string | undefined;
  retryCount: number;
  createdAt: string;
}

export interface AgentArtifact {
  id: string;
  runId: string;
  type:
    | "brief_summary"
    | "decomposition_plan"
    | "formula_plan"
    | "unit_report"
    | "critic_report"
    | "draft_project"
    | "patch"
    | "memory_patch"
    | "excel_workbook"
    | "editor_handoff";
  summary: string;
  payload: unknown;
  createdAt: string;
}

export interface SubagentTask {
  id: string;
  runId: string;
  type:
    | "brief_alignment"
    | "level_decomposition"
    | "formula_builder"
    | "critic"
    | "memory_curator";
  status: "queued" | "running" | "succeeded" | "failed_retryable" | "failed";
  inputArtifactId: string;
  publicStatus?: string | undefined;
  startedAt?: string | undefined;
  heartbeatAt?: string | undefined;
  completedAt?: string | undefined;
  timeoutMs: number;
  retryCount: number;
}

export interface SubagentReport {
  taskId: string;
  status: "succeeded" | "needs_user_input" | "failed_retryable" | "failed";
  summaryForOrchestrator: string;
  userFacingSummary?: string | undefined;
  proposedQuestions?: VdtAgentQuestion[] | undefined;
  proposedMutationArtifactId?: string | undefined;
  proposedPatchArtifactId?: string | undefined;
  proposedProjectArtifactId?: string | undefined;
  assumptions?: string[] | undefined;
  risks?: string[] | undefined;
  confidence?: number | undefined;
}

export type VdtAgentMode = "generate_vdt" | "continue_project" | "deepen_node" | "review_project";

export type VdtAgentOutcome = "answer" | "structural_model" | "calculated_baseline";

export interface AgentFinishOutcome {
  outcome: VdtAgentOutcome;
  policyVersion: string;
  projectRevision: number;
  projectHash: string;
  missingInputs?: import("@vdt-studio/vdt-core").MissingModelInput[] | undefined;
  missingInputCount?: number | undefined;
  rootValue?: number | undefined;
}

export interface VdtAgentStartInput {
  activeScenarioId?: string | undefined;
  personalisation?: import("@vdt-studio/vdt-core").AiPersonalisation | undefined;
  prompt?: string | undefined;
  rootKpi?: string | undefined;
  industry?: string | undefined;
  businessContext?: string | undefined;
  unit?: string | undefined;
  timePeriod?: string | undefined;
  goal?: string | undefined;
  levelOfDetail?: "low" | "medium" | "high" | string | undefined;
  project?: VdtProject | undefined;
  selectedNodeId?: string | undefined;
  /** A request references one source already attached to the open tree. Ownership is checked by the host. */
  fileRequest?: { datasetId: string; intent: "ask" | "build"; targetNodeId?: string | undefined } | undefined;
  /** Host-resolved immutable content. Public start schema never accepts it. */
  skillSelection?: import("@vdt-studio/vdt-agent").SkillPin | undefined;
}

export type AgentWorkspaceRevisionBase = Pick<RevisionCommitCommandV2,
  "expectedActiveRevisionId" | "expectedActiveContentIdentity" | "expectedCommitGeneration" |
  "expectedRuntimeGeneration" | "expectedGenerationVersion">;

export interface AgentWorkspaceRevision {
  head: VdtRevisionHeadV2;
  runtime: Pick<ProjectRuntimeStateV1, "runtimeGeneration" | "generationVersion">;
}

export interface VdtAgentWorkspaceContext {
  projectId: string;
  projectName?: string | undefined;
  industry?: string | undefined;
  description?: string | undefined;
  vdtId?: string | undefined;
  expectedRevision?: AgentWorkspaceRevisionBase | undefined;
}

export interface VdtAgentStartRequestBase {
  conversationId?: string | undefined;
  priorConversationRunId?: string | undefined;
  mode: VdtAgentMode;
  outcome?: VdtAgentOutcome | undefined;
  outcomeSelection?: "automatic" | undefined;
  input: VdtAgentStartInput;
  workspace?: VdtAgentWorkspaceContext | undefined;
  options?: {
    autoApplyPatches?: boolean | undefined;
    reviewComplexChanges?: boolean | undefined;
    askBeforeFirstPatch?: boolean | undefined;
    maxSteps?: number | undefined;
    maxAutoDepth?: number | undefined;
    continueWithAssumptions?: boolean | undefined;
    researchMode?: ResearchMode | undefined;
  } | undefined;
}

/** Public target-profile request. All execution configuration is resolved by
 * the server from this opaque identifier. */
export interface VdtAgentExecutionBindingStartRequest extends VdtAgentStartRequestBase {
  executionBindingId: string;
  expectedExecution?: ExecutionExpectation | undefined;
  providerId?: never;
  providerConfig?: never;
}

/** Public compatibility request for the legacy per-decision provider loop. */
export interface VdtAgentLegacyProviderStartRequest extends VdtAgentStartRequestBase {
  providerId: string;
  providerConfig?: Record<string, unknown> | undefined;
  executionBindingId?: never;
  expectedExecution?: never;
}

export type VdtAgentPublicStartRequest =
  | VdtAgentExecutionBindingStartRequest
  | VdtAgentLegacyProviderStartRequest;

/**
 * Internal request consumed by the legacy runtime. A binding-based public
 * request is resolved to this shape on the server; `executionBindingId` keeps
 * subsequent turns bound to the same immutable server definition.
 */
export interface VdtAgentStartRequest extends VdtAgentStartRequestBase {
  providerId: string;
  providerConfig?: Record<string, unknown> | undefined;
  executionBindingId?: string | undefined;
  /** Host-bound interpretation of a requested artifact for Automatic admission. */
  artifactIntent?: {
    kind: "excel_workbook";
    scenarioName?: string;
    scenarioId?: string;
    revisionId?: string;
    /** Bind the requested new version to the admitting user instruction and existing workspace CAS. */
    successorVersion?: { name: string; instructionId: string };
  } | undefined;
  /** Host-derived, scoped carryover. Public start requests cannot supply it. */
  conversationContext?: {
    scope?: { projectId: string; vdtId: string; conversationId: string };
    policy: string;
    decisions: Array<{
      topic: string;
      value: string;
      source: { messageId: string; runId: string };
      supersedes?: { messageId: string; runId: string } | undefined;
    }>;
    unresolvedQuestions: Array<{ id: string; text: string; source: { messageId: string; runId: string } }>;
    /** Untrusted text from a single prior answer, for resolving ordinal references only. */
    unconfirmedAssistantOptions?: {
      source: { messageId: string; runId: string };
      options: Array<{ number: number; text: string }>;
      policy: string;
    };
  } | undefined;
  /** Server-owned skill resolution for a new tree, with its initial Context revision. */
  skillResolution?: {
    selectionRevision: number;
    outcome?: "selected" | "no_applicable_skill";
    confirmationRequired?: boolean;
    pendingMethod?: {
      questionId: string;
      skillId: string;
      version: number;
      contentHash: string;
      readReceiptId: string;
      reason: string;
    };
  };
}

export interface VdtBuildPlan {
  title: string;
  steps: string[];
  selectedSkillIds: string[];
  firstLevelDriverIds: string[];
}

export interface ManualProjectChange {
  kind:
    | "node_updated"
    | "node_deleted"
    | "node_position_updated"
    | "edge_updated"
    | "project_replaced"
    | "change_set_applied";
  nodeId?: string | undefined;
  edgeId?: string | undefined;
  patch?: Record<string, unknown> | undefined;
  summary?: string | undefined;
}

export interface NodeSummary {
  id: string;
  name: string;
  type: VdtNodeType;
  unit?: string | undefined;
  formula?: string | undefined;
  baselineValue?: number | undefined;
  value?: number | undefined;
  status: VdtNodeStatus;
  childIds: string[];
}

export interface ProjectSummary {
  decompositionPlan?: VdtProject["graph"]["nodes"][number]["decompositionPlan"];
  id: string;
  name: string;
  rootNodeId: string;
  nodeCount: number;
  edgeCount: number;
  nodes: NodeSummary[];
  edges: Array<{
    id: string;
    sourceNodeId: string;
    targetNodeId: string;
    relation: VdtEdgeRelation;
  }>;
  truncated: boolean;
}

export interface ValidationIssueSummary {
  type: VdtWarning["type"];
  severity: VdtWarning["severity"];
  message: string;
  nodeId?: string | undefined;
  edgeId?: string | undefined;
  repairHints?: string[] | undefined;
}

export interface ValidationStateSummary {
  valid: boolean;
  errors: ValidationIssueSummary[];
  warnings: ValidationIssueSummary[];
}

export interface CalculationStateSummary {
  rootNodeId: string;
  rootValue?: number | undefined;
  valueCount: number;
  errors: ValidationIssueSummary[];
  warnings: ValidationIssueSummary[];
  tracePreview: CalculationTraceItem[];
}

export type MutationProposalSource = "agent" | "user" | "repair" | "import";

export type MutationProposalStatus = "proposed" | "approved" | "rejected" | "applied" | "failed";

export interface MutationPolicy {
  autoApply: boolean;
  /** A restored or partially selected proposal still needs its host fence. */
  requiresPreviewCheck?: true;
  /** The original host requested independent review, even if a subset looks simpler. */
  semanticReviewRequired?: true;
  /** At most three original KPIs touched since the last explicit approval. */
  unconfirmedKpiIds?: string[];
  askBeforeFirstPatch: boolean;
  requireApprovalForGraphStructure: boolean;
  requireApprovalForFormulaChanges: boolean;
  requireApprovalForDelete: boolean;
}

export interface ProgressiveMutationScope {
  targetNodeId: string;
  maxDepthDelta: 1;
  maxNodesPerLayer: number;
  allowGrandchildrenInSingleMutation: false;
}

export interface ProgressiveBuildState {
  rootNodeId: string;
  currentDepth: number;
  maxAutoDepth: number;
  completedLayerNodeIds: string[];
  frontierNodeIds: string[];
  blockedNodeIds: Array<{
    nodeId: string;
    reason: "missing_data" | "ambiguous_logic" | "needs_user_choice" | "low_confidence" | "validation_blocked";
    questionIds: string[];
  }>;
}

export type ProgressiveBuildSummary = Omit<ProgressiveBuildState, "maxAutoDepth">;

export type AgentContinuationDecision =
  | {
      type: "continue_auto";
      targetNodeId: string;
      reason: string;
    }
  | {
      type: "ask_user";
      questions: VdtAgentQuestion[];
    }
  | {
      type: "finish_current_depth";
      summary: string;
      nextSuggestedTargets: string[];
    };

export interface MutationProposal {
  id: string;
  runId: string;
  projectId: string;
  vdtId: string;
  baseRevisionId: string;
  baseRevision: number;
  source: MutationProposalSource;
  title: string;
  summary: string;
  changeSet: VdtChangeSet;
  selectedChangeIds: string[];
  previewProject: VdtProject;
  validation: ValidationStateSummary;
  calculation?: CalculationStateSummary | undefined;
  status: MutationProposalStatus;
  policy: MutationPolicy;
  progressiveScope?: ProgressiveMutationScope | undefined;
  createdAt: string;
  appliedAt?: string | undefined;
  rejectedAt?: string | undefined;
  failureReason?: string | undefined;
}

export interface ManualChangeSummary {
  observedAt: string;
  projectRevision?: number | undefined;
  kind: ManualProjectChange["kind"];
  nodeId?: string | undefined;
  edgeId?: string | undefined;
  summary?: string | undefined;
}

export interface AgentEventSummary {
  id: string;
  seq: number;
  type: VdtAgentEventType;
  phase: VdtAgentRunPhase;
  title: string;
  message: string;
  metadata?: Record<string, unknown> | undefined;
}

export interface FormulaBacklogItem {
  nodeId: string;
  name: string;
  depth: number;
  childIds: string[];
}

export interface AgentRunPerformanceSummary {
  providerId: string;
  model?: string | undefined;
  wallClockMs: number;
  llmDecisionCount: number;
  toolCallCount: number;
  decisionLatencyP50Ms?: number | undefined;
  decisionLatencyP95Ms?: number | undefined;
  outputBytes: number;
  repairCount: number;
}


export interface AgentToolSpec {
  name: string;
  description: string;
  inputJsonSchema: unknown;
  mutatesProject: boolean;
  requiresDraftProject: boolean;
  phase: VdtAgentRunPhase;
}

export interface AgentToolResultEnvelope {
  toolName: string;
  ok: boolean;
  output?: unknown | undefined;
  error?: {
    code: string;
    message: string;
    details?: unknown | undefined;
  } | undefined;
  projectChanged: boolean;
  validation?: ValidationStateSummary | undefined;
  mutationProposal?: Pick<MutationProposal, "id" | "status" | "title" | "summary" | "selectedChangeIds"> | undefined;
  emittedEventIds: string[];
}

export interface AgentDecisionContext {
  runId: string;
  mode: VdtAgentMode;
  step: number;
  userRequest: VdtAgentStartInput;
  conversationContext?: VdtAgentStartRequest["conversationContext"];
  researchPolicy: {
    mode: ResearchMode;
    providerConfigured?: boolean | undefined;
    guidance: string;
  };
  briefReadiness: {
    rootKpiIsPlaceholder: boolean;
    directionStatus: "ready" | "needs_agent_judgment";
    guidance: string;
  };
  continuationPolicy: {
    continueWithAssumptions: boolean;
    maxNodesPerLayer: number;
    askOnlyWhen: Array<
      | "missing_data"
      | "business_choice"
      | "scope_conflict"
      | "ambiguous_logic"
      | "low_confidence"
      | "formula_ambiguity"
    >;
    guidance?: string | undefined;
  };
  currentProject?: ProjectSummary | undefined;
  hierarchyForFinish?: { valid: boolean; errors: string[]; errorCount: number } | undefined;
  literalUserQuantities?: import("./value-provenance-contract").LiteralUserQuantity[] | undefined;
  literalUserQuantitiesComplete?: boolean | undefined;
  rootConstruction?: {
    rootNodeId?: string | undefined;
    needs: "draft" | "plan" | "drivers" | "referenced_formula";
    guidance: string;
  } | undefined;
  formulaBacklog: FormulaBacklogItem[];
  visibleContext: AgentThreadContext;
  selectedNode?: NodeSummary | undefined;
  selectedSkills: VdtAgentSelectedSkill[];
  domainPolicies: AgentDomainPolicySummary[];
  availableTools: AgentToolSpec[];
  recentEvents: AgentEventSummary[];
  userAnswers: Record<string, string | number | string[]>;
  manualChanges: ManualChangeSummary[];
  subagentReports: Array<Pick<SubagentReport, "taskId" | "status" | "summaryForOrchestrator" | "confidence">>;
  lastToolResult?: AgentToolResultEnvelope | undefined;
  lastFeedback?: AgentStructuredFeedback | undefined;
  recentFeedback?: AgentStructuredFeedback[] | undefined;
  pendingMutationProposal?: MutationProposal | undefined;
  progressiveBuild?: ProgressiveBuildSummary | undefined;
  validationState?: ValidationStateSummary | undefined;
  calculationState?: CalculationStateSummary | undefined;
  constraints: {
    maxOneToolCallPerDecision: boolean;
    maxToolCallsPerDecision: number;
    mustUseToolsForGraphChanges: true;
    cannotReturnFullGraph: true;
    cannotExposeHiddenReasoning: true;
    mustUseFeedbackBeforeRetry: true;
    singleLayerDecompositionOnly: boolean;
  };
}

export type AgentUserMessage =
  | {
      type: "user_answer";
      researchMode?: "off" | undefined;
      expectedQuestion?: import("./schemas/agent-message").AgentQuestionExpectation | undefined;
      answers?: Record<string, string | number | string[]> | undefined;
      structuredAnswers?: AgentAnswerPayload[] | undefined;
    }
  | {
      type: "manual_project_change";
      projectRevision?: number | undefined;
      change: ManualProjectChange;
    }
  | {
      type: "user_instruction";
      text: string;
      personalisation?: import("@vdt-studio/vdt-core").AiPersonalisation | undefined;
      selectedNodeId?: string | null | undefined;
      activeScenarioId?: string | null | undefined;
      researchMode?: ResearchMode | undefined;
    }
  | {
      type: "deepen_node";
      selectedNodeId: string;
    }
  | {
      type: "continue_run";
    }
  | {
      type: "approval";
      researchMode?: "off" | undefined;
      expectedProposal?: import("./schemas/agent-message").AgentProposalExpectation | undefined;
      approved: boolean;
      proposalId?: string | undefined;
      selectedChangeIds?: string[] | undefined;
    };

export interface VdtAgentRunSnapshot {
  runId: string;
  status: VdtAgentRunStatus;
  phase: VdtAgentRunPhase;
  request: VdtAgentStartRequest;
  project?: VdtProject | undefined;
  draftProject?: VdtProject | undefined;
  /** Local storage attests the committed base of this graph and any layout-only draft. */
  workspaceRevision?: AgentWorkspaceRevision | undefined;
  selectedSkills: VdtAgentSelectedSkill[];
  events: VdtAgentEvent[];
  chatMessages: AgentChatMessage[];
  publicStatus: PublicAgentStatus;
  visibleContext: AgentThreadContext;
  pendingQuestions?: VdtAgentQuestion[] | undefined;
  pendingPlan?: VdtBuildPlan | undefined;
  pendingChangeSet?: VdtChangeSet | undefined;
  pendingMutationProposal?: MutationProposal | undefined;
  finalReport?: string | undefined;
  finishOutcome?: (AgentFinishOutcome & { state: "final_persisted" }) | undefined;
  /** Compact read-only execution projection. Durable bindings, checkpoints,
   * external session IDs, and receipts stay in internal run state. */
  executionSummary?: AgentExecutionSummaryV2 | undefined;
  performanceSummary?: AgentRunPerformanceSummary | undefined;
  /** Untrusted measurement sibling. Never a qualification grant. */
  performanceTelemetry?: AgentRunPerformanceTelemetry | undefined;
  error?: { code: string; message: string } | undefined;
  retryableError?: RetryableAgentError | undefined;
  feedbackHistory?: AgentStructuredFeedback[] | undefined;
  lastFeedback?: AgentStructuredFeedback | undefined;
  repairAttemptCount?: number | undefined;
  artifacts?: AgentArtifact[] | undefined;
  mutationProposals?: MutationProposal[] | undefined;
  progressiveBuild?: ProgressiveBuildState | undefined;
  subagentTasks?: SubagentTask[] | undefined;
  subagentReports?: SubagentReport[] | undefined;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | undefined;
}

export interface AgentEventInput {
  phase?: VdtAgentRunPhase | undefined;
  type: VdtAgentEventType;
  title: string;
  message: string;
  metadata?: Record<string, unknown> | undefined;
  patch?: VdtChangeSet | undefined;
  questions?: VdtAgentQuestion[] | undefined;
}

export interface VdtAgentRunState extends VdtAgentRunSnapshot {
  /** Internal request proof for reconciling a lost start response. */
  startRequestHash?: string | undefined;
  /** Internal only. The editor must not adopt intermediate construction steps. */
  treeReview?: { status: "staged" } | { status: "accepted"; projectHash: string } | undefined;
  seq: number;
  chatSeq: number;
  firstResponseCompleted: boolean;
  abortController: AbortController;
  builder?: VdtBuilderSession | undefined;
  answers: Record<string, string | number | string[]>;
  manualChanges: Array<{ projectRevision?: number | undefined; change: ManualProjectChange; observedAt: string }>;
  recipes: VdtSkillRecipe[];
  lastToolResult?: AgentToolResultEnvelope | undefined;
  feedbackHistory?: AgentStructuredFeedback[] | undefined;
  lastFeedback?: AgentStructuredFeedback | undefined;
  repairAttemptCount?: number | undefined;
  mutationProposals?: MutationProposal[] | undefined;
  pendingMutationProposal?: MutationProposal | undefined;
  progressiveBuild?: ProgressiveBuildState | undefined;
  validationState?: ValidationStateSummary | undefined;
  calculationState?: CalculationStateSummary | undefined;
  memoryNotes: Array<{ note: string; tags: string[]; createdAt: string }>;
  decisionGuidance?: string | undefined;
  performanceTelemetry: AgentRunPerformanceTelemetry;
  /** Additive Sequence 4 runtime state persisted inside existing internal JSON. */
  supervisorPersistenceV2?: AgentSupervisorPersistenceStateV2 | undefined;
}
