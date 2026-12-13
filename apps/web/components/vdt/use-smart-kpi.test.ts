import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createSmartKpiMeasuredFixture } from "../../../../packages/vdt-core/src/suggestions/fixtures";
import { smartKpiAgentIsActive, useSmartKpi, type SmartKpiController } from "./use-smart-kpi";
import { useVdtStudioStore } from "./vdt-store";

const idle = { isGenerating: false, smartKpiFencedRunIds: [], agentConnectionStatus: "idle" };
describe("Smart canvas execution gate", () => {
  it("syncs chat selection on a bulb click, including after hover and keyboard focus", () => {
    const project = createSmartKpiMeasuredFixture(), root = project.graph.nodes[0]!;
    project.graph.nodes.push({ ...root, type: "input", id: "other" });
    const selectNode = vi.fn(), store = useVdtStudioStore.getState();
    const get = vi.spyOn(useVdtStudioStore, "getState").mockReturnValue({ ...store, project, selectedNodeId: root.id, selectNode });
    let controller!: SmartKpiController;
    function Probe() { controller = useSmartKpi(); return null; }
    try {
      renderToStaticMarkup(createElement(Probe));
      const rail = {} as HTMLElement, trigger = {} as HTMLButtonElement;
      controller.activate("other", rail, trigger, "pointer");
      controller.activate("other", rail, trigger, "focus");
      expect(selectNode).not.toHaveBeenCalled();
      controller.activate("other", rail, trigger, "click");
      expect(selectNode).toHaveBeenCalledExactlyOnceWith("other");
      controller.activate("missing", rail, trigger, "click");
      expect(selectNode).toHaveBeenCalledOnce();
    } finally { get.mockRestore(); }
  });
  it("keeps paused historical fenced runs inspectable without pausing new preparation", () => {
    const history = { ...idle, agentRun: { runId: "previous", status: "needs_user_input" }, smartKpiFencedRunIds: ["previous"], agentPendingQuestions: [{}] };
    expect(smartKpiAgentIsActive(history)).toBe(false);
    expect(smartKpiAgentIsActive({ ...history, isGenerating: true })).toBe(true);
    expect(smartKpiAgentIsActive({ ...history, agentRun: { runId: "fresh", status: "running" } })).toBe(true);
  });
  it("pauses live connection, questions and legacy generation, and releases completed runs", () => {
    expect(smartKpiAgentIsActive(idle)).toBe(false);
    expect(smartKpiAgentIsActive({ ...idle, agentConnectionStatus: "connecting" })).toBe(true);
    expect(smartKpiAgentIsActive({ ...idle, agentPendingQuestions: [{}] })).toBe(true);
    expect(smartKpiAgentIsActive({ ...idle, generateActivity: { runId: "legacy", status: "running" } })).toBe(true);
    expect(smartKpiAgentIsActive({ ...idle, generateActivity: { runId: "legacy", status: "needs_user_input" }, smartKpiFencedRunIds: ["legacy"] })).toBe(false);
    expect(smartKpiAgentIsActive({ ...idle, agentRun: { runId: "finished", status: "completed" } })).toBe(false);
  });
});
