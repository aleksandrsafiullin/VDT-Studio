import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { productionVolumeProject } from "@vdt-studio/vdt-core";
import { clearComposerSource, currentComposerSource } from "@/lib/composer-source";
import { fileSourcesForNode, sourceEndpoint, type SourceInspection } from "@/lib/file-inspection";
import type { ProjectFileSource } from "@/lib/project-files-client";
import { SourceActivity, SourceRows, SourceSummary } from "./file-inspection-details";
import { attachSourceToNewTree, openFileKpi } from "./file-navigation";

const projectId = "project_view";
const vdtId = "tree_view";
const tree = { vdtId, revisionId: "rev1", revisionNo: 2, name: "Operations", createdAt: "2026-12-17T00:00:00.000Z" };
const source = { datasetId: "source_1", hash: "sha256:" + "a".repeat(64), name: "Журнал.xlsx" };
const data: SourceInspection = {
  file: { ...source, uploadedAt: tree.createdAt, download: "/api/data/files/source_1" },
  tree, trees: [{ vdtId, name: tree.name, attached: true }],
  kpis: [{ nodeId: "ppr", name: "ППР", tableId: "sheet_1", kind: "source", unit: "h/day", savedValue: 2, calculatedValue: 1,
    difference: -1, calculation: "Sum minutes / 60 / 2", steps: ["Тип = Плановые", "2026-12-01 – 2026-12-02"], included: 2, total: 6 }],
  tables: [{ tableId: "sheet_1", name: "Журнал", rowCount: 6 }],
  page: { nodeId: "ppr", tableId: "sheet_1", columns: ["event_id", "Причина"], offset: 0, total: 2, scope: "included",
    rows: [{ number: 2, cells: ["E1", "ППР"], status: "included" }, { number: 5, cells: ["E4", "<script>example</script>"], status: "included" }] }
};

const navigation = { data, openKpi: vi.fn(), openLabel: "Show KPI", busy: false };
const store = vi.hoisted(() => ({ getState: vi.fn(), setState: vi.fn() }));
vi.mock("./vdt-store", () => ({ useVdtStudioStore: store }));

describe("file details and KPI links", () => {
  it("shows both values and the difference, the saved mapping and a bidirectional KPI link", () => {
    const summary = renderToStaticMarkup(<SourceSummary {...navigation} rows={vi.fn()} />);
    for (const expected of ["KPI reconciliation", "Saved", "Recalculated", "Difference", ">-1<", "2 of 6", "ППР", "Тип = Плановые", "View source rows for ППР", "Show KPI · ППР"]) {
      expect(summary).toContain(expected);
    }
    const raw = renderToStaticMarkup(<SourceRows {...navigation} navigate={vi.fn()} />);
    for (const expected of ["Журнал", "E1", "E4", "Row filter", "Show KPI", "Excluded (4)", "Trace a KPI", "&lt;script&gt;"]) {
      expect(raw).toContain(expected);
    }
    expect(raw).not.toContain("<script>");
    const log = renderToStaticMarkup(<SourceActivity data={data} history={{ truncated: true,
      actions: [{ actor: "Agent", at: tree.createdAt, title: "Calculated an aggregate", detail: "data.aggregate", steps: ["Grouped by cause"] }] }} />);
    for (const expected of ["Uploaded Журнал.xlsx", "Saved calculations", "Agent · Calculated an aggregate", "Grouped by cause", "recent operations only"]) {
      expect(log).toContain(expected);
    }
  });

  it("can trace a stored agent query through a formula without trusting URLs, unlinked edges or circular references", () => {
    const project = structuredClone(productionVolumeProject);
    const [root, input] = project.graph.nodes;
    Object.assign(root!, { id: "root", formula: "amount + root" });
    Object.assign(input!, { id: "amount", formula: undefined, dataMapping: undefined, valueSource: {
      sourceTier: "uploaded_data", catalogRef: source.datasetId + ":sha256:digest",
      note: JSON.stringify({ fileName: source.name, query: { datasetId: source.datasetId }, contentHash: source.hash })
    } });
    project.graph = { nodes: [root!, input!], edges: [] };
    expect(fileSourcesForNode(project, "root")).toEqual([source]);
    input!.tags = ["file_inactive"];
    expect(fileSourcesForNode(project, "root")).toEqual([]);
    input!.tags = [];
    input!.valueSource!.catalogRef = "https://example.invalid/path";
    expect(fileSourcesForNode(project, "amount")).toEqual([]);
    const url = sourceEndpoint(source.datasetId, "inspect", { projectId, hash: source.hash, vdtId, nodeId: "A&B", revisionId: tree.revisionId });
    expect(url).toContain("nodeId=A%26B");
    expect(url).toContain("revisionId=rev1");
  });

  it("selects the exact saved KPI, restores its inspector, and refuses stale and cross-project navigation", async () => {
    const workspace = { activeProjectId: projectId, activeVdtId: vdtId, activePanel: "vdt",
      draftRevisionBase: { expectedHead: { activeRevisionId: tree.revisionId } } };
    const selectNode = vi.fn();
    const state = { workspace, project: { graph: { nodes: [{ id: "ppr" }] } }, ui: { rightPanelCollapsed: true }, selectNode };
    store.getState.mockReturnValue(state);
    await openFileKpi(projectId, tree, "ppr");
    expect(selectNode).toHaveBeenCalledWith("ppr");
    expect(store.setState).toHaveBeenCalledWith({ selectedPanelTab: "properties", ui: { rightPanelCollapsed: false } });
    await expect(openFileKpi(projectId, { ...tree, revisionId: "stale" }, "ppr")).rejects.toThrow(/changed/);
    await expect(openFileKpi("other_project", tree, "ppr")).rejects.toThrow(/operation/);
    expect(selectNode).toHaveBeenCalledTimes(1);
    const selectWorkspaceVdt = vi.fn(async () => {
      store.getState.mockReturnValue(state);
      return true;
    });
    store.getState.mockReturnValue({ workspace: { activeProjectId: projectId, activePanel: "project" }, selectWorkspaceVdt });
    await openFileKpi(projectId, tree, "ppr");
    expect(selectWorkspaceVdt).toHaveBeenCalledWith(vdtId, { expectedProjectId: projectId });
    expect(selectNode).toHaveBeenCalledTimes(2);
  });
});

describe("new tree from a project file", () => {
  const file: ProjectFileSource = { datasetId: source.datasetId, displayName: source.name, vdtIds: [], archived: false,
    sourceUrl: data.file.download, file: { fileName: source.name, storageRef: source.datasetId, contentHash: source.hash,
      uploadedAt: tree.createdAt, sizeBytes: 10, mimeType: "application/octet-stream" } };
  beforeEach(() => {
    store.getState.mockReturnValue({ workspace: { activePanel: "vdt", activeProjectId: projectId, activeVdtId: vdtId } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    const active = currentComposerSource(projectId, vdtId);
    if (active) clearComposerSource(active);
  });

  it("only attaches the file and selects it for the next turn", async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    await attachSourceToNewTree(projectId, file);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(data.file.download + "?projectId=" + projectId,
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ action: "attach", vdtId }) }));
    expect(currentComposerSource(projectId, vdtId)).toMatchObject({ intent: "build", datasetId: source.datasetId });
  });

  it("does not carry a late attachment into another tree", async () => {
    vi.stubGlobal("fetch", async () => {
      store.getState.mockReturnValue({ workspace: { activePanel: "vdt", activeProjectId: projectId, activeVdtId: "other" } });
      return Response.json({ ok: true });
    });
    await attachSourceToNewTree(projectId, file);
    expect(currentComposerSource(projectId, vdtId)).toBeUndefined();
    expect(currentComposerSource(projectId, "other")).toBeUndefined();
  });
});
