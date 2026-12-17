import { afterEach, describe, expect, it, vi } from "vitest";
import { FileImportHandoffButton } from "./file-import-handoff-button";
import { FILE_IMPORT_REQUEST_EVENT } from "./import-context";

const { state } = vi.hoisted(() => ({
  state: {
    selectedNodeId: "selected" as string | undefined,
    project: {
      rootNodeId: "root",
      graph: { nodes: [{ id: "root", name: "Root" }, { id: "selected", name: "Selection" }, { id: "pinned", name: "Pinned" }] }
    }
  }
}));
vi.mock("@/components/vdt/vdt-store", () => ({
  useVdtStudioStore: (select: (value: typeof state) => unknown) => select(state)
}));

afterEach(() => {
  vi.unstubAllGlobals();
  state.selectedNodeId = "selected";
});

describe("chat file import handoff", () => {
  it.each([
    ["pinned", "selected", "pinned"],
    [undefined, "selected", "selected"],
    [undefined, undefined, "root"]
  ])("opens the shared wizard for target %s with selection %s only after a click", (nodeId, selection, expectedTarget) => {
    state.selectedNodeId = selection;
    const events = new EventTarget();
    const listener = vi.fn();
    vi.stubGlobal("window", events);
    events.addEventListener(FILE_IMPORT_REQUEST_EVENT, listener);

    const button = FileImportHandoffButton(nodeId === undefined ? {} : { nodeId });
    expect(listener).not.toHaveBeenCalled();
    button.props.onClick();
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: { targetNodeId: expectedTarget, source: "agent_composer_attachment" }
    }));
  });

  it("carries the exact filter and source to comparison without confirming or applying a mapping", () => {
    const events = new EventTarget();
    const listener = vi.fn();
    vi.stubGlobal("window", events);
    events.addEventListener(FILE_IMPORT_REQUEST_EVENT, listener);
    const rowFilter = { column: "Тип", value: "Внеплановые" };
    const button = FileImportHandoffButton({ nodeId: "pinned", suggestion: {
      existing: true, contentHash: "source-hash", mapping: {
        datasetId: "journal", nodeId: "pinned", categoryColumns: ["Причина"], tableId: "table_1",
        valueColumn: "Минуты", unit: "minutes", rowFilter, basis: "period_total", explanation: "Только внеплановые"
      }
    } });
    expect(listener).not.toHaveBeenCalled();
    button.props.onClick();
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      detail: expect.objectContaining({ targetNodeId: "pinned", suggestion: {
        datasetId: "journal", explanation: "Только внеплановые", proposedOptions: {
          rowFilter, categoryColumns: ["Причина"], tableId: "table_1", confirmed: false,
          duration: { mode: "column", column: "Минуты", unit: "minutes" }, normalization: { mode: "period_total" }
        }
      } })
    }));
  });

  it("shows the host calculation without another import action for a fresh preview", () => {
    const view = FileImportHandoffButton({ nodeId: "root", suggestion: {
      existing: false, contentHash: "source-hash", mapping: { nodeId: "root", datasetId: "ledger" },
      preview: { revision: 2, digest: "1".repeat(64), summary: "4/6 · 230 ₸" }
    } });
    expect(view.props.children).toBe("4/6 · 230 ₸");
    expect(view.props.onClick).toBeUndefined();
  });

  it("does not fall back to the selection if an explicitly targeted KPI has disappeared", () => {
    const unavailable = FileImportHandoffButton({ nodeId: "removed" });
    expect(unavailable.props.children).toBe("The target KPI is no longer available.");
    expect(unavailable.props.onClick).toBeUndefined();
  });
});
