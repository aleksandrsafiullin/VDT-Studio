import { evaluateModelReadiness, readNodeBaselineValue, type VdtNode, type VdtProject } from "@vdt-studio/vdt-core";
import type { PublicAgentStatus, VdtAgentRunSnapshot } from "@/lib/agent-client";
import { formatNumber } from "@/lib/format";
import type { GenerateActivityState } from "./vdt-store";

// A tool start is useful only until the next event or a newer delivery status.
// The compact client projection calls tool starts "model_call_started".
export function activeAgentStage(activity: GenerateActivityState, status?: PublicAgentStatus) {
  const run = activity.runtimeAgentRun;
  if (activity.status !== "running" || activity.cancelRequested || !run || run.runId !== activity.runId
    || (run.status !== "running" && run.status !== "queued")) return;
  const events = activity.agentEvents ?? (activity.agentRun?.runId === run.runId ? activity.agentRun.events : []);
  const event = events.at(-1);
  const summary = run.executionSummary;
  const latest = Math.max(Date.parse(status?.updatedAt ?? "") || 0, Date.parse(event?.timestamp ?? "") || 0);
  if (summary && Date.parse(summary.updatedAt) >= latest) {
    if (summary.pendingOperation === "final_message" || summary.sessionStatus === "finishing") return "Preparing the response";
    if (summary.pendingOperation === "engine_exchange") return "Waiting for the model";
    if (summary.sessionStatus === "bound") return "Connecting to the model";
  }
  if (event && Date.parse(event.timestamp) >= latest) {
    if (event.type === "model_call_started") {
      switch (event.metadata?.toolName) {
        case "vdt.calculate": return "Recalculating the tree";
        case "vdt.validate": return "Checking the tree";
        case "vdt.update_input_values_batch":
        case "vdt.fill_input_values_batch": return "Checking input values";
        case "vdt.update_node": return "Checking the KPI";
        case "run.request_finish": return "Checking the result";
      }
    }
    if (event.type === "mutation_proposed" && event.metadata?.validationValid === true) {
      const ids = event.metadata.selectedChangeIds;
      const start = events.at(-2);
      const tool = start?.type === "model_call_started" && start.metadata?.toolName;
      if (Array.isArray(ids) && ids.length > 1 &&
        (tool === "vdt.update_input_values_batch" || tool === "vdt.fill_input_values_batch")) {
        return `Checked ${ids.length} input values`;
      }
      return "Checked the proposed change";
    }
    if (event.type === "mutation_rejected") return "Change rejected";
    if (event.type === "graph_validation") {
      switch (event.metadata?.review) {
        case "started": return "Checking the draft against your request";
        case "revise": return "The draft needs a correction";
        case "clarify": return "The draft needs clarification";
        case "unavailable": return "Could not verify the draft";
        case "pass": return "Draft verified";
      }
    }
    if (event.type === "graph_validation" && event.metadata?.errors === 0) return "Tree checked";
  }
}

type SavedKpi = { id: string; name: string; detail: string; removed?: boolean };

// Match the canvas baseline. A scenario overlay and an assistant's explanation
// are not evidence of changes to a saved input.
function inputValue(node: VdtNode) {
  return node.formula?.trim() || node.goalSeek || node.type === "calculated" ? undefined : readNodeBaselineValue(node);
}

function display(value: number | undefined) {
  return value === undefined ? "Not set" : formatNumber(value, { maximumSignificantDigits: 15 });
}

function changedNodes(before: VdtProject, after: VdtProject) {
  const originals = new Map(before.graph.nodes.map(node => [node.id, node]));
  const changes: SavedKpi[] = [];
  for (const node of after.graph.nodes) {
    const { id, name } = node;
    const original = originals.get(id);
    if (!original) {
      changes.push({ id, name, detail: "Added" });
      continue;
    }
    originals.delete(id);
    const left = inputValue(original);
    const right = inputValue(node);
    const details = [];
    if (original.name !== name) details.push(`Renamed from ${original.name}`);
    if (original.formula?.trim() !== node.formula?.trim()) details.push("Formula changed");
    if (left !== right || original.unit !== node.unit) {
      const previousUnit = original.unit && original.unit !== node.unit ? ` ${original.unit}` : "";
      const unit = node.unit ? ` ${node.unit}` : "";
      if (left !== undefined || right !== undefined) details.push(`${display(left)}${previousUnit} → ${display(right)}${unit}`);
      else details.push("Unit changed");
    }
    if (details.length) changes.push({ id, name, detail: details.join(" · ") });
  }
  for (const { id, name } of originals.values()) changes.push({ id, name, detail: "Removed", removed: true });
  return changes;
}

function baseline(project: VdtProject) {
  const result = evaluateModelReadiness(project, { purpose: "calculated_baseline" });
  return result.accepted ? result.calculation?.rootValue : undefined;
}

function rootEffect(before: VdtProject, after: VdtProject, reportedValue: number | undefined): SavedKpi | undefined {
  const root = after.graph.nodes.find(node => node.id === after.rootNodeId);
  const original = before.graph.nodes.find(node => node.id === before.rootNodeId);
  if (!root || !original || original.id !== root.id || original.name !== root.name || original.unit !== root.unit
    || original.formula !== root.formula) return;
  const now = baseline(after);
  if (now === undefined || (reportedValue !== undefined && reportedValue !== now)) return;
  const previous = baseline(before);
  const delta = previous === undefined ? undefined : now - previous;
  const change = delta === undefined || !Number.isFinite(delta) ? "" : delta === 0 ? " (unchanged)"
    : ` (${delta > 0 ? "+" : ""}${display(delta)})`;
  return { id: root.id, name: root.name, detail: `${display(now)}${root.unit ? ` ${root.unit}` : ""}${change}` };
}

/** Only workspaceRevision attests the saved snapshot. Proposed/applied events,
 * final text and successful runs alone do not prove a new workspace revision. */
export function agentRevisionResult(run: VdtAgentRunSnapshot) {
  const scope = run.request?.workspace;
  const expected = scope?.expectedRevision;
  if (!scope?.vdtId || !expected || (run.finishOutcome?.outcome ?? run.request.outcome) === "answer") return;
  const { head, runtime } = run.workspaceRevision ?? {};
  const project = run.project ?? run.draftProject;
  if (head?.schemaVersion !== "vdt_revision_head.v2" || !runtime || !project
    || head.projectId !== scope.projectId || head.vdtId !== scope.vdtId
    || !head.activeRevisionId || !head.activeContentIdentity || head.pendingRevisionId !== null
    || runtime.runtimeGeneration !== expected.expectedRuntimeGeneration
    || runtime.generationVersion !== expected.expectedGenerationVersion) return { kind: "unconfirmed" as const };
  if (head.activeRevisionId === expected.expectedActiveRevisionId) {
    return head.commitGeneration === expected.expectedCommitGeneration
      && head.activeContentIdentity.hash === expected.expectedActiveContentIdentity?.hash
      && head.activeContentIdentity.scheme === expected.expectedActiveContentIdentity?.scheme
      ? { kind: "unchanged" as const } : { kind: "unconfirmed" as const };
  }
  if (head.activeContentIdentity.scheme !== "vdt_revision_payload_hash.v1"
    || !(head.commitGeneration > expected.expectedCommitGeneration)) return { kind: "unconfirmed" as const };
  const before = run.request.input.project;
  const comparable = before && before.id === project.id && before.rootNodeId === project.rootNodeId;
  const changes = comparable ? changedNodes(before, project) : [];
  return {
    kind: "saved" as const, head, runtime,
    changes,
    effect: comparable && changes.length ? rootEffect(before, project, run.finishOutcome?.rootValue) : undefined
  };
}
