import { z } from "zod";
import {plannedAdditionErrors,type VdtBuilderSession} from "@vdt-studio/vdt-core";
import { persistFailureFields } from "./persist-failure-log";
import { assertRunSkillSelectionCurrent } from "./tools/run-skill-library";
import { schemaIssueSummary } from "./schema-issue-summary";
import { fileOperationMetadata } from "./file-operation-metadata";
import type { AgentRunStore } from "./run-store";
import type { MutationPreviewCheck, MutationPreviewDecision } from "./mutation-preview";
import type {
  AgentEventInput,
  AgentToolResultEnvelope,
  AgentToolSpec,
  ResearchProviderStatus,
  VdtAgentRunPhase,
  VdtAgentRunSnapshot,
  VdtAgentRunState
} from "./types";

export type { AgentToolResultEnvelope, AgentToolSpec } from "./types";

/** Server-resolved instruction, checked again against the builder at dispatch. */
export interface ResolvedInputEdits {
  readonly revision: number;
  readonly values: readonly {
    readonly nodeId: string;
    readonly expectedValue: number;
    readonly value: number;
    readonly unit?: string | undefined;
    readonly note: string;
  }[];
}

export interface AgentToolContext {
  runId: string;
  store: AgentRunStore;
  emit: (event: AgentEventInput) => void;
  getRun: () => VdtAgentRunSnapshot;
  updateRun: (patch: Partial<Omit<VdtAgentRunState, "runId" | "events" | "createdAt" | "seq" | "abortController">>) => void;
  builder?: VdtBuilderSession | undefined;
  /** Trusted Supervisor policy; never accepted from browser tool arguments. */
  requireDecompositionPlan?: boolean | undefined;
  /** Direct new-tree construction requires declared operands for subtotals. */
  requirePlanOperands?: boolean | undefined;
  /** Trusted legacy decision policy for a run that must construct a tree. */
  requireDerivedRoot?: boolean | undefined;
  /** Trusted host fence for Skill selection after asynchronous catalog access. */
  assertSkillSelectionScope?: (() => void) | undefined;
  /** Trusted host authority for a complete batch. Never populated by tool arguments. */
  resolveInputEdits?: (() => ResolvedInputEdits | undefined) | undefined;
  /** Host-owned gate, repeated synchronously against the exact apply selection. */
  checkMutationPreview?: ((preview: MutationPreviewCheck) => MutationPreviewDecision) | undefined;
  /** Identity of the admitted Gateway operation, assigned from the durable reservation. */
  invocation?: { operationId: string; reservedAt: string } | undefined;
  signal: AbortSignal;
}

export interface AgentTool<I = any, O = any> {
  name: string;
  description: string;
  inputSchema: z.ZodType<I>;
  outputSchema: z.ZodType<O>;
  inputJsonSchema?: unknown | undefined;
  mutatesProject?: boolean | undefined;
  requiresDraftProject?: boolean | undefined;
  phase?: VdtAgentRunPhase | undefined;
  run(context: AgentToolContext, input: I): Promise<O> | O;
}

export interface ToolRegistryMetadata {
  researchProviderStatus?: ResearchProviderStatus | undefined;
}

export class AgentToolError extends Error {
  readonly code: string;
  readonly details?: unknown | undefined;

  constructor(code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AgentToolError";
    this.code = code;
    this.details = details;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function isAgentToolError(error: unknown): error is AgentToolError {
  if (error instanceof AgentToolError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown; details?: unknown };
  return candidate.name === "AgentToolError"
    && typeof candidate.code === "string"
    && typeof candidate.message === "string";
}

export function isVdtStorageError(error: unknown): error is Error & { code: string } {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; code?: unknown; message?: unknown };
  return candidate.name === "VdtStorageError"
    && typeof candidate.code === "string"
    && candidate.code.length > 0
    && typeof candidate.message === "string";
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool<unknown, unknown>>();
  private persistFailureCountValue = 0;

  constructor(private readonly metadata: ToolRegistryMetadata = {}) {}

  persistFailureCount(): number {
    return this.persistFailureCountValue;
  }

  getMetadata(): ToolRegistryMetadata {
    return this.metadata;
  }

  register<I, O>(tool: AgentTool<I, O>): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool "${tool.name}" is already registered.`);
    }
    this.tools.set(tool.name, tool as AgentTool<unknown, unknown>);
  }

  list(): AgentTool<unknown, unknown>[] {
    return [...this.tools.values()];
  }

  private spec(tool: AgentTool<unknown, unknown>): AgentToolSpec {
    return {
      name: tool.name,
      description: tool.description,
      inputJsonSchema: tool.inputJsonSchema ?? zodSchemaSummary(tool.inputSchema),
      mutatesProject: tool.mutatesProject === true,
      requiresDraftProject: tool.requiresDraftProject === true,
      phase: tool.phase ?? "planning_decomposition"
    };
  }

  listSpecs(): AgentToolSpec[] {
    return this.list().map(tool => this.spec(tool));
  }

  getSpec(name: string): AgentToolSpec | undefined {
    const tool = this.tools.get(name);
    return tool && this.spec(tool);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  async run(name: string, args: unknown, context: AgentToolContext): Promise<AgentToolResultEnvelope> {
    const tool = this.tools.get(name);
    const beforeEvents = context.store.getState(context.runId).events.map((event) => event.id);
    const beforeRevision = context.builder?.getRevision();
    if (!tool) {
      context.emit({
        type: "tool_call_completed",
        title: "Tool rejected",
        message: `Unknown tool "${name}" was rejected.`,
        metadata: { toolName: name, ok: false }
      });
      return this.storeEnvelope(context, {
        toolName: name,
        ok: false,
        error: { code: "UNKNOWN_TOOL", message: `Unknown agent tool: ${name}` },
        projectChanged: false,
        emittedEventIds: emittedSince(context, beforeEvents)
      });
    }

    context.emit({
      type: "tool_call_started",
      title: "Tool call started",
      message: `Running ${name}.`,
      metadata: { toolName: name }
    });

    try {
      const skillResolution = context.store.getState(context.runId).request.skillResolution;
      if (tool.mutatesProject && skillResolution && !skillResolution.outcome) {
        throw new AgentToolError("SKILL_RESOLUTION_REQUIRED", "Resolve the skill first: browse, read and select a matching skill, or report a gap after browsing.");
      }
      if (tool.mutatesProject && skillResolution) assertRunSkillSelectionCurrent(context);
      if (tool.requiresDraftProject && !context.builder?.getProject().graph.nodes.length) {
        throw new AgentToolError("NO_DRAFT_PROJECT", "This tool requires an existing draft. Create the draft and use the root ID returned by the tool.");
      }
      const input = tool.inputSchema.parse(args);
      if(context.requireDecompositionPlan&&["skill.seed_topology","skill.seed_draft_from_recipe","excavation.seed_topology","vdt.instantiate_subtree"].includes(name)){
        const errors=context.builder?plannedAdditionErrors(context.builder.getProject(),[]):["No working project."];
        if(errors.length)throw new AgentToolError("DECOMPOSITION_PLAN_REQUIRED",errors.slice(0,8).join(" "));
      }
      const output = await tool.run(context, input);
      const parsedOutput = tool.outputSchema.parse(output);
      const afterRevision = context.builder?.getRevision();
      const projectChanged = tool.mutatesProject === true && beforeRevision !== afterRevision;
      context.emit({
        type: "tool_call_completed",
        title: "Tool call completed",
        message: `${name} completed.`,
        metadata: { toolName: name, ok: true, ...fileOperationMetadata(name, input, parsedOutput) }
      });
      return this.storeEnvelope(context, {
        toolName: name,
        ok: true,
        output: parsedOutput,
        projectChanged,
        validation: currentValidation(context),
        mutationProposal: latestMutationProposal(context),
        emittedEventIds: emittedSince(context, beforeEvents)
      });
    } catch (error) {
      const toolError = normalizeToolError(error);
      try {
        context.emit({
          type: "tool_call_completed",
          title: "Tool call failed",
          message: toolError.message,
          metadata: { toolName: name, ok: false, code: toolError.code }
        });
      } catch {
        // A failed envelope must still return to the gateway so a deterministic
        // rejection cannot be misclassified as an ambiguous mutation.
      }
      return this.storeEnvelope(context, {
        toolName: name,
        ok: false,
        error: toolError,
        projectChanged: false,
        validation: currentValidation(context),
        mutationProposal: latestMutationProposal(context),
        emittedEventIds: emittedSince(context, beforeEvents)
      });
    }
  }

  private storeEnvelope(context: AgentToolContext, envelope: AgentToolResultEnvelope): AgentToolResultEnvelope {
    try {
      context.updateRun({ lastToolResult: envelope });
    } catch (error) {
      // The caller still receives the exact tool outcome. Persistence of
      // lastToolResult must not convert a known failure into a thrown
      // ambiguous tool call. Count/log so a SQLite lock is diagnosable.
      this.persistFailureCountValue += 1;
      console.warn("[vdt-tool-registry] lastToolResult persist failed", {
        count: this.persistFailureCountValue,
        runId: context.runId,
        toolName: envelope.toolName,
        ok: envelope.ok,
        toolCode: envelope.error?.code,
        ...persistFailureFields(error)
      });
    }
    return envelope;
  }
}

function normalizeToolError(error: unknown): NonNullable<AgentToolResultEnvelope["error"]> {
  if (isAgentToolError(error)) {
    return {
      code: error.code,
      message: error.message,
      details: error.details
    };
  }
  if (isVdtStorageError(error)) {
    return {
      code: error.code,
      message: error.message
    };
  }
  if (error instanceof z.ZodError) {
    return {
      code: "INVALID_TOOL_ARGS",
      message: schemaIssueSummary(error.issues) || "Tool arguments did not match the schema.",
      details: error.issues
    };
  }
  return {
    code: "TOOL_FAILED",
    message: error instanceof Error ? error.message : "Tool failed."
  };
}

function emittedSince(context: AgentToolContext, beforeIds: string[]): string[] {
  const before = new Set(beforeIds);
  return context.store.getState(context.runId).events
    .map((event) => event.id)
    .filter((id) => !before.has(id));
}

function currentValidation(context: AgentToolContext): AgentToolResultEnvelope["validation"] {
  return context.store.getState(context.runId).validationState;
}

function latestMutationProposal(context: AgentToolContext): AgentToolResultEnvelope["mutationProposal"] {
  const proposal = context.store.getState(context.runId).mutationProposals?.at(-1);
  if (!proposal) return undefined;
  return {
    id: proposal.id,
    status: proposal.status,
    title: proposal.title,
    summary: proposal.summary,
    selectedChangeIds: proposal.selectedChangeIds
  };
}

const inputSchemas = new WeakMap<z.ZodType<unknown>, unknown>();
function zodSchemaSummary(schema: z.ZodType<unknown>): unknown {
  let result = inputSchemas.get(schema);
  if (!result) {
    // The model must see the types, required fields, enums and bounds that
    // run() enforces. Input mode preserves optional/defaulted input semantics.
    const { $schema: _dialect, ...input } = z.toJSONSchema(schema, { io: "input", target: "draft-07" });
    result = input; inputSchemas.set(schema, result);
  }
  return result;
}
