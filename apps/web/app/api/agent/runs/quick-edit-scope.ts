import type { ResolvedInputEdits, VdtAgentRunState, VdtAgentStartRequest } from "@vdt-studio/vdt-agent-runtime";
import { z } from "zod";
import { baselineEditQuote } from "./workspace-completion";
import { awaitingOutcome } from "./outcome-admission";
import type { QuickEditPlanScope } from "./ollama-quick-edit";
import { quickEditCandidate } from "./quick-edit-candidate";
import { quickEditGroup } from "./quick-edit-group";

function eligibleRequest(request: VdtAgentStartRequest) {
  return request.mode === "continue_project" && !!request.workspace?.expectedRevision && !!request.workspace.vdtId
    && !request.artifactIntent && request.outcome !== "answer"
    && !request.input.personalisation?.userInstructions?.trim()
    && !request.conversationContext?.unconfirmedAssistantOptions && !request.conversationContext?.unresolvedQuestions.length
    && !request.skillResolution?.confirmationRequired && !request.skillResolution?.pendingMethod;
}

export function canGroupInputs(request: VdtAgentStartRequest) {
  return eligibleRequest(request) && request.options?.autoApplyPatches === true && !request.options.askBeforeFirstPatch;
}

const literalPatch = z.object({
  nodeId: z.string(),
  patch: z.object({
    baselineValue: z.number(),
    valueSource: z.object({ sourceTier: z.literal("user_input"), note: z.string() }).strict()
  }).strict()
}).strict();

/** Deferring to the general model must not widen the user's write scope. */
export function matchesQuickEditWrite(scope: QuickEditPlanScope, name: string, args: unknown): boolean {
  if ("edits" in scope || name !== "vdt.update_node" || scope.current === scope.requested) return false;
  const parsed = literalPatch.safeParse(args);
  return parsed.success && parsed.data.nodeId === scope.nodeId && parsed.data.patch.baselineValue === scope.requested
    && parsed.data.patch.valueSource.note === baselineEditQuote(scope.text, scope.requested);
}

/** Read a fresh request and builder together, including after async admission or a model call. */
export function readQuickEditScope(state: VdtAgentRunState): QuickEditPlanScope | undefined {
  const { builder, request, runId } = state;
  const { project, prompt, activeScenarioId } = request.input;
  if (!builder || !project || !prompt || !eligibleRequest(request)
    || (!request.outcome && !awaitingOutcome(request)) || state.pendingMutationProposal
    || state.manualChanges.length || Object.keys(state.answers).length || state.abortController.signal.aborted) return;
  const instructions = state.chatMessages.filter(message => message.runId === runId
    && message.role === "user" && message.kind === "instruction");
  if (instructions.length !== 1 || instructions[0]?.text !== prompt) return;
  const current = builder.getProject();
  const edit = quickEditCandidate(prompt, project, current, activeScenarioId)
    ?? (canGroupInputs(request) ? quickEditGroup(prompt, project, current, activeScenarioId) : undefined);
  if (!edit || request.outcome === "answer") return;
  return { ...edit, text: prompt, instructionId: instructions[0].id, revision: builder.getRevision(), outcome: request.outcome };
}

export function resolveInputEdits(state: VdtAgentRunState): ResolvedInputEdits | undefined {
  const scope = readQuickEditScope(state);
  if (!scope || !("edits" in scope) || !scope.outcome || (scope.needsCalculation && scope.outcome !== "calculated_baseline")
    || scope.edits.some(edit => edit.current === edit.requested)) return;
  return { revision: scope.revision, values: scope.edits.map(edit => ({
    nodeId: edit.nodeId, expectedValue: edit.current, value: edit.requested, note: edit.quote, unit: edit.unit
  })) };
}
