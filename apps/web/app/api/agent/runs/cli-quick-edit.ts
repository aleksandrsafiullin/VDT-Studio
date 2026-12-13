import { randomUUID } from "node:crypto";
import {
  parseCheckpointTurn, VDT_CHECKPOINT_TURN_PROTOCOL_VERSION, type CheckpointProposalPlan, type CheckpointTurn
} from "@vdt-studio/model-bridge/node";
import { loadDefaultSkillLibrary } from "@vdt-studio/vdt-agent";
import type { VdtAgentRunState, VdtGatewayToolResult } from "@vdt-studio/vdt-agent-runtime";
import { localModelWorkingContext } from "./local-model-context";
import { QuickEditPlan, UPDATE_INPUTS } from "./ollama-quick-edit";
import { awaitingOutcome, PROPOSE_OUTCOME } from "./outcome-admission";
import { canGroupInputs, readQuickEditScope } from "./quick-edit-scope";

// This name exists only on the model wire. Never forward it to the Gateway.
const proposalName = "vdt.propose_input_values";
const protocolVersion = VDT_CHECKPOINT_TURN_PROTOCOL_VERSION;
const finish = "run.request_finish";

function compactScope(state: VdtAgentRunState) {
  const { request } = state;
  const { project, skillSelection, businessContext, goal, prompt } = request.input;
  if (state.status !== "running" || !canGroupInputs(request) || request.options?.researchMode === "on"
    || state.pendingQuestions?.length || state.pendingPlan || state.artifacts?.length || project?.dataSources.length
    || request.skillResolution || request.conversationContext?.decisions.length
    || (skillSelection && skillSelection.source !== "auto")
    || (businessContext && businessContext !== project?.businessContext && businessContext !== prompt)
    || (goal && goal !== project?.description && goal !== prompt)) return;
  return readQuickEditScope(state);
}

function proposalPrompt({ systemPrompt, userPrompt, schema }: Parameters<Parameters<QuickEditPlan["next"]>[0]["infer"]>[0]) {
  return JSON.stringify({
    instruction: "Reply with only protocolVersion, assistantMessage and action as one JSON object. No native tools or search. "
      + "Send exactly one proposal. Replace args with the object matching argsSchema. If the output schema requires argsJson, encode that object as a JSON string instead. "
      + systemPrompt,
    protocolVersion,
    assistantMessage: "Required. One brief sentence in the user's language describing your plan. Do not claim success.",
    action: { type: "action_batch", batch: { calls: [{ externalCallId: "proposal-1", toolName: proposalName, args: {} }] } },
    argsSchema: { anyOf: schema.anyOf },
    ...JSON.parse(userPrompt)
  });
}

/** The CLI supplies the opening message and a single candidate. Only the
 * shared plan can project it into a real operation after each observation. */
export function createCliQuickEdit(readState: () => VdtAgentRunState): CheckpointProposalPlan | undefined {
  const initial = readState();
  const scope = compactScope(initial);
  if (!scope || initial.pendingChangeSet) return;
  const pin = initial.request.input.skillSelection;
  const write = "edits" in scope ? UPDATE_INPUTS : "vdt.update_node";
  const plan = new QuickEditPlan();
  const read = () => {
    const live = readState();
    if (live.runId !== initial.runId || live.request.input.skillSelection?.contentHash !== pin?.contentHash) return;
    // The mutation pipeline retains the applied change set for the editor.
    if (live.pendingChangeSet && live.builder?.getRevision() === scope.revision) return;
    return compactScope(live);
  };

  async function advance(results?: readonly VdtGatewayToolResult[], infer?: Parameters<CheckpointProposalPlan["open"]>[0]) {
    const { builder, request, abortController } = readState();
    const pendingAdmission = awaitingOutcome(request);
    const allowedToolNames = pendingAdmission ? [PROPOSE_OUTCOME] : [write, finish];
    const project = builder?.getProject();
    const hierarchy = !!project?.graph.nodes.find(node => node.id === project.rootNodeId)?.decompositionPlan;
    const ready = !!builder && !!project && !project.dataSources.length
      && localModelWorkingContext(project, builder.getRevision(), false, hierarchy, request.outcome).projectReadyForFinish;
    let assistantMessage: CheckpointTurn["assistantMessage"] = null;
    const turn = await plan.next({
      prompt: JSON.stringify({ exchangeId: randomUUID(), delta: results
        ? { type: "tool_results", results } : { type: "initial_context" } }),
      read, ready, pendingAdmission, signal: abortController.signal,
      schema: {
        admits: name => name === write || name === finish || (pendingAdmission && name === PROPOSE_OUTCOME),
        availableToolNames: () => allowedToolNames
      },
      infer: async input => {
        if (!infer) return;
        const reply = await infer(proposalPrompt(input), proposalName);
        const { action } = reply;
        if (reply.protocolVersion !== protocolVersion || !reply.assistantMessage?.text.trim()
          || reply.assistantMessage.text.length > 512 || action.type !== "action_batch"
          || action.batch.calls.length !== 1 || action.batch.calls[0]?.toolName !== proposalName) return;
        assistantMessage = reply.assistantMessage;
        return action.batch.calls[0].args;
      }
    });
    if (turn?.action.type !== "action_batch") return;
    return parseCheckpointTurn(JSON.stringify({ protocolVersion, assistantMessage, action: turn.action }), {
      protocolVersion, allowedToolNames, errorPrefix: "CLI_QUICK_EDIT"
    });
  }

  return {
    async open(infer) {
      // Saved models also receive an automatic pin. Only unchanged bundled
      // guidance can be omitted from this literal input exchange.
      if (pin && (await loadDefaultSkillLibrary()).byId.get(pin.id)?.raw !== pin.raw) return;
      return advance(undefined, infer);
    },
    next: results => advance(results)
  };
}
