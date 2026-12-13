import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createSmartKpiMeasuredFixture } from "../../../../packages/vdt-core/src/suggestions/fixtures";
import { SmartKpiPanel, SmartKpiPreparationNotice, SmartKpiUndoNotice } from "./smart-kpi-panel";
import type { SmartKpiController } from "./use-smart-kpi";

vi.mock("./smart-kpi-canvas-preview", () => ({
  SmartKpiCanvasPreview: ({ children }: { children: ReactNode }) => children
}));

function undoNotice(undoRecovery: SmartKpiController["undoRecovery"], replaying = false, panelOpen = false) {
  const controller = {
    active: panelOpen ? { targetNodeId: "another-input" } : null, ownerKey: "canvas", undoRecovery,
    mutation: { status: undoRecovery ?? "reconciling", canUndo: false }, replaying, reconcile: vi.fn(), undo: vi.fn()
  } as unknown as SmartKpiController;
  const html = renderToStaticMarkup(<SmartKpiUndoNotice controller={controller} />);
  expect(controller.reconcile).not.toHaveBeenCalled();
  expect(controller.undo).not.toHaveBeenCalled();
  return html;
}

it("keeps an unconfirmed Undo recoverable without a target or open panel", () => {
  const html = undoNotice("reconciling");
  expect(html).toContain('role="status"');
  expect(html).toContain("Undo is unconfirmed");
  expect(html).toMatch(/<button(?![^>]*\sdisabled=)[^>]*>Reconcile undo<\/button>/);
  expect(html).not.toMatch(/KPIs added|Dismiss KPI addition|data-testid="smart-kpi-undo"/);
  expect(undoNotice("reconciling", true)).toMatch(/<button[^>]*disabled=[^>]*>Reconciling…<\/button>/);
});

it("does not replay a conflicted Undo or duplicate the open panel's recovery action", () => {
  const conflict = undoNotice("conflict");
  expect(conflict).toContain("Check Versions");
  expect(conflict).not.toContain("<button");
  expect(undoNotice("reconciling", false, true)).toBe("");
  expect(undoNotice(undefined)).toBe("");
});

it("offers Prepare and names the independently selected API model on an idle cache miss", () => {
  const project = createSmartKpiMeasuredFixture(), targetNodeId = project.rootNodeId;
  const controller = {
    active: { targetNodeId, mode: "smart", trigger: { dataset: { nodeName: "Input" } } },
    project, ownerKey: "test", snapshot: { targetNodeId, state: { status: "idle" } },
    admission: { status: "ready", selection: { execution: { mode: "api", modelId: "chosen-model" } } },
    retry: vi.fn()
  } as unknown as SmartKpiController;
  vi.stubGlobal("document", {});
  try {
    const html = renderToStaticMarkup(<SmartKpiPanel controller={controller} viewportRevision={0} />);
    expect(html).toContain("chosen-model");
    expect(html).toContain("Usage charges");
    expect(html).toMatch(/<button(?![^>]*\sdisabled=)[^>]*>Prepare<\/button>/);
    expect(controller.retry).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

it("keeps the specific empty explanation escaped and places its limits in Details", () => {
  const html = renderToStaticMarkup(<SmartKpiPreparationNotice reason={'No supported split: <script>alert("reason")</script>'}
    limitations={['Only measured speed is available.', '<img src=x onerror="alert(1)">']} />);
  expect(html).toContain('role="status"'); expect(html).toContain("No supported split:"); expect(html).toContain("Only measured speed is available.");
  expect(html).toContain("<details"); expect(html).toContain(">Details</summary>");
  expect(html).toContain("&lt;script&gt;"); expect(html).toContain("&lt;img"); expect(html).not.toContain("<script>"); expect(html).not.toContain("<img");
});
