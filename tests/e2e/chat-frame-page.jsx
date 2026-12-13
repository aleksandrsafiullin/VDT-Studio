// Browser entry bundled only by chat-frame-benchmark.mjs. No production hooks or reporting.
import { createRoot } from "react-dom/client";
import { SetupRail } from "@/components/vdt/setup-rail";
import { VdtCanvas } from "@/components/vdt/vdt-canvas";
import { useVdtStudioStore as store } from "@/components/vdt/vdt-store";
import { workspaceDraftBase } from "@/lib/vdt-storage-client";
import { formatNumber } from "@/lib/format";
import shell from "@/components/vdt/workspace-shell.module.css";

const byTest = id => document.querySelector('[data-testid="' + id + '"]');
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const root = createRoot(document.querySelector("main"));
const base = store.getInitialState();
const visible = el => {
  if (!el?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const box = el.getBoundingClientRect();
  if (box.width < 1 || box.height < 1 || box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) return false;
  return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
};

function rootValue(value) {
  const row = document.querySelector('.react-flow__node[data-id="item_0"] [title="' + formatNumber(value) + ' units/month"]');
  return row?.textContent === formatNumber(value) && visible(row);
}

async function openFixture(size) {
  const { project, workspaceRevision: { head, runtime }, history, beforeValue } = await (await fetch("/seed/" + size)).json();
  const { projectId, vdtId } = head;
  const time = new Date().toISOString();
  const run = { runId: "prior", status: "succeeded", request: {
    providerId: "mock", workspace: { projectId, vdtId }, input: {}, conversationId: "history_" + size
  }, chatMessages: history, events: [], selectedSkills: [], createdAt: time, updatedAt: time };
  store.setState({
    ...base, project, selectedNodeId: undefined, agentRun: run,
    executionSettings: { ...base.executionSettings, executionMode: "byok", analyticalSourceChoice: "manual",
      model: "frame-fixture", apiKey: "synthetic-fixture", useMockProvider: false },
    generateActivity: { runId: run.runId, status: "ready", phase: "ready", startedAt: time, updatedAt: time, phaseStartedAt: time,
      providerId: "mock", providerLabel: "Fixture", appMode: "development_web", canCancel: false, cancelRequested: false,
      runtimeAgentRun: run, agentChatMessages: history },
    workspace: { ...base.workspace, activeProjectId: projectId, activeVdtId: vdtId,
      draftRevisionBase: workspaceDraftBase(head, { schemaVersion: "project_runtime_cas.v1", ...runtime }),
      projectSummaries: [{ project: { id: projectId }, vdts: [{ vdt: { id: vdtId, projectId }, head }], runtimeState: { writeState: "enabled", ...runtime } }] }
  }, true);
  root.render(<div className={shell.shell + " vdt-apple-workspace"}
    style={{ display: "grid", height: "100vh", gridTemplateColumns: "360px minmax(0,1fr)", gap: 10, padding: 12 }}>
    <div className="min-h-0"><SetupRail /></div>
    <section className={"flex min-h-0 flex-col overflow-hidden " + shell.canvasFrame}><VdtCanvas /></section>
  </div>);
  for (let i = 0; i < 120; i++) {
    await frame();
    if (rootValue(beforeValue) && document.querySelectorAll(".react-flow__node").length === size
      && document.querySelectorAll('[data-testid^="agent-chat-message-"]').length >= history.length) {
      await frame();
      return true;
    }
  }
  return false;
}

function arm({ trigger, generation, from, to, afterValue }) {
  // Keep the snapshot request observable even in long, alternating series.
  performance.clearResourceTimings();
  const result = {};
  let start;
  const input = byTest("agent-instruction-input");
  const send = byTest("agent-send-instruction");
  const clicked = trigger === "click";
  const target = clicked ? send : input;
  const event = clicked ? "click" : "keydown";
  const matches = () => {
    const card = byTest("agent-saved-changes");
    const leaf = card?.querySelector('[data-node-id="north_volume"]');
    const effect = byTest("agent-baseline-effect")?.querySelector("p");
    return card?.querySelector("h3")?.textContent === "Saved revision " + generation
      && leaf?.parentElement?.textContent.includes(from + " → " + to + " units/month")
      && effect?.textContent.includes(formatNumber(afterValue) + " units/month (+1)")
      && visible(card.querySelector("h3")) && visible(leaf) && visible(effect) && rootValue(afterValue);
  };
  const response = () => {
    const stop = byTest("agent-stop-response");
    const status = byTest("agent-start-status") ?? (store.getState().generateActivity?.status === "running" && byTest("agent-current-status"));
    return stop && !stop.disabled && visible(stop) && status?.textContent?.trim() && visible(status);
  };
  // The next callback brackets a paint opportunity. Do not count a node that
  // vanished, was overlapped, or belonged to a previous command.
  const candidates = {};
  const check = (name, predicate) => {
    if (result[name] !== undefined) return;
    if (!predicate()) { delete candidates[name]; return; }
    if (candidates[name] === undefined) candidates[name] = performance.now() - start;
    else {
      result[name + "Before"] = candidates[name];
      result[name] = performance.now() - start;
    }
  };
  function sample() {
    if (document.hidden) { result.error = "hidden"; return; }
    check("feedbackMs", response);
    if (store.getState().workspace.draftRevisionBase?.expectedHead.commitGeneration === generation) {
      check("savedFrameMs", matches);
      check("commentMs", () => {
        const messages = byTest("agent-activity-scroll")?.querySelectorAll('[data-testid="agent-chat-message-assistant"]');
        const last = messages?.[messages.length - 1];
        return last?.textContent.includes("Recorded " + to + " units/month.") && visible(last);
      });
    }
    if (result.savedFrameMs !== undefined && (result.commentMs !== undefined || performance.now() - start > result.savedFrameMs + 300)) {
      for (const step of ["submit", "admission-request", "admission-response", "start-post", "start-response", "first-saved-update"]) {
        const mark = performance.getEntriesByName("vdt.agent." + step, "mark").at(-1);
        if (mark && mark.startTime >= start) result[step] = mark.startTime - start;
      }
      const transfer = performance.getEntriesByType("resource").filter(entry => entry.startTime >= start
        && entry.name.endsWith("/api/agent/runs/" + store.getState().agentRun?.runId)).at(-1);
      if (transfer) {
        result.snapshotTransferMs = transfer.responseEnd - transfer.responseStart;
        result.snapshotReceivedMs = transfer.responseEnd - start;
      }
      result.done = true;
    } else if (performance.now() - start > 20_000) result.error = "timeout";
    else requestAnimationFrame(sample);
  }
  target.addEventListener(event, e => {
    if (!e.isTrusted || (!clicked && e.key !== "Enter")) { result.error = "trigger"; return; }
    start = e.timeStamp;
    result.dispatchMs = performance.now() - start;
    requestAnimationFrame(sample);
  }, { once: true, capture: true });
  window.frameProbe.result = result;
}
window.frameProbe = { openFixture, arm };
