import { z } from "zod";
import { validAiPersonalisation, type AiPersonalisation } from "@vdt-studio/vdt-core";

export const aiPersonalisationSchema = z.custom<AiPersonalisation>(validAiPersonalisation, "Invalid personalisation instructions.");

const boundedString = (max: number) => z.string().trim().min(1).max(max);
const optionalBoundedString = (max: number) =>
  z.preprocess(
    (value) => typeof value === "string" && value.trim().length === 0 ? undefined : value,
    boundedString(max).optional()
  );
const safeId = (max = 128) => boundedString(max).regex(
  /^[A-Za-z0-9][A-Za-z0-9_-]*$/,
  "Must use only letters, numbers, underscores, or hyphens."
);

export const agentOutcomeSchema = z.enum(["answer", "structural_model", "calculated_baseline"]);

export const researchModeSchema = z.enum(["auto", "on", "off"]);

const agentStartRequestCommonShape = {
  conversationId: safeId().optional(),
  priorConversationRunId: safeId().optional(),
  mode: z.enum(["generate_vdt", "continue_project", "deepen_node", "review_project"]),
  outcome: agentOutcomeSchema.optional(),
  outcomeSelection: z.literal("automatic").optional(),
  input: z.object({
    activeScenarioId: safeId().optional(),
    personalisation: aiPersonalisationSchema.optional(),
    prompt: optionalBoundedString(2_000),
    rootKpi: optionalBoundedString(160),
    industry: optionalBoundedString(160),
    businessContext: optionalBoundedString(2_000),
    unit: optionalBoundedString(80),
    timePeriod: optionalBoundedString(80),
    goal: optionalBoundedString(1_000),
    levelOfDetail: z.preprocess(
      (value) => typeof value === "string" && value.trim().length === 0 ? undefined : value,
      z.union([z.enum(["low", "medium", "high"]), boundedString(40)]).optional()
    ),
    project: z.unknown().optional(),
    fileRequest: z.object({
      datasetId: safeId(), intent: z.enum(["ask", "build"]), targetNodeId: optionalBoundedString(160)
    }).strict().optional(),
    selectedNodeId: optionalBoundedString(160)
  }),
  workspace: z.object({
    projectId: safeId(),
    projectName: optionalBoundedString(160),
    industry: optionalBoundedString(160),
    description: optionalBoundedString(1_000),
    vdtId: safeId().optional(),
    expectedRevision: z.object({
      expectedActiveRevisionId: safeId().nullable(),
      expectedActiveContentIdentity: z.object({
        scheme: z.enum(["legacy_graph_sha256", "vdt_revision_payload_hash.v1"]),
        hash: z.string().regex(/^sha256:[a-f0-9]{64}$/)
      }).strict().nullable(),
      expectedCommitGeneration: z.number().int().nonnegative(),
      expectedRuntimeGeneration: z.enum(["v1", "v2"]),
      expectedGenerationVersion: z.number().int().nonnegative()
    }).strict().optional()
  }).refine((workspace) => !workspace.expectedRevision || Boolean(workspace.vdtId), {
    path: ["expectedRevision"],
    message: "A revision base requires a stored VDT ID."
  }).optional(),
  options: z.object({
    autoApplyPatches: z.boolean().optional(),
    reviewComplexChanges: z.boolean().optional(),
    askBeforeFirstPatch: z.boolean().optional(),
    maxSteps: z.number().int().min(1).max(60).optional(),
    maxAutoDepth: z.number().int().min(1).max(8).optional(),
    continueWithAssumptions: z.boolean().optional(),
    researchMode: researchModeSchema.optional()
  }).optional()
} as const;

export const executionModeSchema = z.enum(["local", "cli_subscription", "api_keys", "legacy"]);
export const executionExpectationSchema = z.object({
  mode: executionModeSchema,
  profileVersion: z.literal(1),
  providerId: boundedString(120),
  modelId: boundedString(160),
  modelRevision: boundedString(160).nullable()
}).strict();
export type ExecutionExpectation = z.infer<typeof executionExpectationSchema>;

/**
 * New execution-profile starts cross the public boundary with one opaque,
 * server-managed binding ID. The strict object deliberately rejects client
 * attempts to choose an adapter, executable, model, or security policy.
 */
const executionBindingStartRequestSchema = z.object({
  ...agentStartRequestCommonShape,
  executionBindingId: safeId(160),
  expectedExecution: executionExpectationSchema.optional()
}).strict();

/**
 * Temporary compatibility shape for the existing micro-CLI/provider loop.
 * It remains intentionally separate so a request cannot combine a binding ID
 * with caller-managed provider configuration.
 */
const legacyProviderStartRequestSchema = z.object({
  ...agentStartRequestCommonShape,
  providerId: boundedString(120),
  providerConfig: z.record(z.string(), z.unknown()).optional()
}).strict().superRefine((value, ctx) => {
  for (const forbidden of [
    "command",
    "executable",
    "args",
    "argsText",
    "cwd",
    "env",
    "schema",
    "systemPrompt",
    "userPrompt",
    "executionProfile",
    "engineAdapterId",
    "securityConfig"
  ]) {
    if (value.providerConfig && forbidden in value.providerConfig) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["providerConfig", forbidden],
        message: `providerConfig must not include ${forbidden}.`
      });
    }
  }
});

export const agentStartRequestSchema = z.union([
  executionBindingStartRequestSchema,
  legacyProviderStartRequestSchema
]).refine((request) => !request.outcomeSelection || (!request.outcome && Boolean(request.input.prompt)), {
  path: ["outcomeSelection"],
  message: "Automatic requires an original user prompt and no explicit outcome."
}).refine((request) => !(request.conversationId || request.priorConversationRunId) || Boolean(request.workspace?.vdtId), {
  path: ["workspace", "vdtId"],
  message: "A conversation requires a stored VDT ID."
}).refine((request) => !(request.conversationId && request.priorConversationRunId), {
  path: ["priorConversationRunId"],
  message: "Select a conversation ID or an earlier run."
});
