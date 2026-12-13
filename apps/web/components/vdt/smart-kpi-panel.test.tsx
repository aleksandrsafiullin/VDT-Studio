import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createSmartKpiMeasuredFixture } from "../../../../packages/vdt-core/src/suggestions/fixtures";
import { SmartKpiPanel, SmartKpiPreparationNotice } from "./smart-kpi-panel";
import type { SmartKpiController } from "./use-smart-kpi";

vi.mock("./smart-kpi-canvas-preview", () => ({
  SmartKpiCanvasPreview: ({ children }: { children: ReactNode }) => children
}));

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
