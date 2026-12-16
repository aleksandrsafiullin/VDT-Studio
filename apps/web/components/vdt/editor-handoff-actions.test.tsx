import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { VdtAgentRunSnapshot } from "@/lib/agent-client";
import { EditorHandoffActions } from "./editor-handoff-actions";

const { state } = vi.hoisted(() => ({
  state: {
    workspace: { activeProjectId: "mine", activeVdtId: "tree", projectSummaries: [] },
    project: { rootNodeId: "time", graph: { nodes: [{ id: "time", name: "Time" }] } }
  }
}));
vi.mock("./vdt-store", () => ({
  useVdtStudioStore: (select: (value: typeof state) => unknown) => select(state)
}));

describe("current file offer in chat", () => {
  it("keeps the latest comparison and independent controls, dropping old instructions and other trees", () => {
    const scope = { projectId: "mine", vdtId: "tree", revisionId: "saved" };
    const runId = "run";
    const time = (n: number) => new Date(1_700_000_000_000 + n).toISOString();
    function comparison(id: string, n: number, vdtId = "tree") {
      return {
        id, runId, createdAt: time(n), type: "editor_handoff", summary: id,
        payload: { ...scope, vdtId, action: "file_import", nodeId: "time", suggestion: {
          mapping: { nodeId: "time", datasetId: "events", explanation: id },
          contentHash: "sha256:" + "0".repeat(64), existing: true
        } }
      };
    }
    const run = {
      runId,
      chatMessages: [{ id: "message", runId, role: "user", kind: "instruction", text: "Compare", createdAt: time(1) }],
      artifacts: [
        comparison("first", 2), comparison("latest", 3),
        { id: "export", runId, type: "editor_handoff", summary: "Export", createdAt: time(4),
          payload: { ...scope, action: "vdt_export" } },
        comparison("off_tree", 5, "other"),
        comparison("obsolete", 0)
      ]
    } as VdtAgentRunSnapshot;
    const markup = renderToStaticMarkup(<EditorHandoffActions run={run} />);
    expect(markup.match(/Compare branches for/g)).toHaveLength(1);
    expect(markup).toContain("latest");
    expect(markup).not.toMatch(/obsolete|off_tree|first/);
    expect(markup).toContain("Open VDT export formats");
  });
});
