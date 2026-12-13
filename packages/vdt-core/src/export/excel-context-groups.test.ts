import { strFromU8, unzipSync } from "fflate";
import { expect, it } from "vitest";
import { productionVolumeProject } from "../examples/production-volume";
import type { VdtNode, VdtProject } from "../types";
import { exportProjectExcel, getExcelWorkbookCells } from "./excel";

function referenceProject(): VdtProject {
  const model = structuredClone(productionVolumeProject);
  const timestamp = "2026-01-01T00:00:00.000Z";
  const item = (id: string, fields: Partial<VdtNode> = {}): VdtNode => ({
    id, name: id, type: "external_factor", status: "accepted", aiGenerated: false,
    createdAt: timestamp, updatedAt: timestamp, ...fields
  });
  model.rootNodeId = "root";
  model.scenarios = [];
  model.graph = {
    nodes: [
      item("root", {
        type: "root_kpi", formula: "net", decompositionPlan: {
          version: 1, goal: "Report net amount", nodes: [
            { nodeId: "net", parentNodeId: "root", kind: "input" },
            { nodeId: "group", parentNodeId: "root", kind: "context", rationale: "For reconciliation" },
            { nodeId: "info", parentNodeId: "group", kind: "context", rationale: "Already included" }
          ]
        }
      }),
      item("net", { type: "input", baselineValue: 21 }), item("group"), item("info")
    ],
    edges: []
  };
  return model;
}

function inspect(model: VdtProject) {
  const parts = unzipSync(exportProjectExcel(model));
  const map = getExcelWorkbookCells(model);
  const get = (sheet: number, cell: string) => {
    const xml = strFromU8(parts[`xl/worksheets/sheet${sheet}.xml`]!);
    const start = xml.indexOf(`<c r="${cell}" `);
    expect(start).toBeGreaterThan(-1);
    return xml.slice(start, xml.indexOf("</c>", start));
  };
  return { map, get };
}

it("exports a planned reference heading as linked text but keeps missing leaf values unavailable", () => {
  const { map, get } = inspect(referenceProject());
  const base = get(1, map.tree.group!.baselineCell);
  expect(base).toContain("ISBLANK(INDEX(SourceInputs[Value]");
  expect(base).toContain("ISNUMBER(");
  for (const cell of [base, get(1, map.tree.group!.potentialCell),
    ...["B", "C"].map(col => get(5, col + map.scenario.calculation.nodeRows.group))]) {
    expect(cell).toContain('t="str"');
    expect(cell).toContain("<v>Reference group</v>");
  }
  expect(get(1, map.tree.info!.baselineCell)).toContain("<v>#N/A</v>");
  expect(get(1, map.tree.root!.potentialCell)).toContain("<v>21</v>");
});

it("retains actual zeroes and rejected nodes in a declared reference branch", () => {
  const model = referenceProject();
  const group = model.graph.nodes.find(n => n.id === "group")!;
  group.baselineValue = 0;
  const measured = inspect(model);
  expect(measured.get(1, measured.map.tree.group!.baselineCell)).toContain("<v>0</v>");
  delete group.baselineValue;
  group.status = "rejected";
  const rejected = inspect(model);
  expect(rejected.get(1, rejected.map.tree.group!.baselineCell)).toContain("<v>#N/A</v>");
});
