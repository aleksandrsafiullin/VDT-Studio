import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { runRawDataDiscovery, validateDiscoveryApply, type DataDiscoveryRunSnapshot, type IncomingKpiOptions } from "@vdt-studio/data-harness";
import { applyChangeSet, calculateGraph, EXCEL_MIME_TYPE, productionVolumeProject, type VdtProject } from "@vdt-studio/vdt-core";
import { cell, workbookParts } from "../agent/runs/workbook-test-helpers";
import { describeBranch, detachedBranch, reconcileFileBranch } from "./file-branch-plan";
import { buildFileProof, parseProofTables } from "./file-proof";
import { verificationWorkbook } from "./verification-sheet";
import type { StoredDatasetFile } from "./store";

const datasetId = "nested_journal";
const createdAt = "2026-12-17T00:00:00.000Z";
const requireHarness = createRequire(createRequire(import.meta.url).resolve("@vdt-studio/data-harness"));
const XLSX = requireHarness("xlsx") as {
  utils: { book_new(): unknown; aoa_to_sheet(rows: unknown[][]): unknown; book_append_sheet(book: unknown, sheet: unknown, name: string): void };
  write(book: unknown, options: object): ArrayBuffer;
};
const book = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
  ["ID", "Type", "Cause", "Area", "Minutes", "Other", "Keep"],
  ["E1", "Planned", "Maintenance", "A", 180, 5, "No"],
  ["E2", "Unplanned", "Hydraulic", "A", 60, 5, "Yes"],
  ["E3", "Unplanned", "Hydraulic", "B", 30, 5, "No"],
  ["E4", "Unplanned", "Electrical", "B", 30, 5, "No"]
]), "Journal");
const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
const file: StoredDatasetFile = {
  datasetId, bytes, textPreview: "", metadata: {
    fileName: "journal.xlsx", mimeType: EXCEL_MIME_TYPE, sizeBytes: bytes.byteLength, storageRef: datasetId, uploadedAt: createdAt,
    contentHash: "sha256:" + createHash("sha256").update(bytes).digest("hex")
  }
};
const base = {
  projectId: "project", vdtId: "tree",
  expectedHead: { schemaVersion: "vdt_revision_cas.v1", activeRevisionId: "head", activeContentIdentity: null, commitGeneration: 1 },
  expectedRuntime: { schemaVersion: "project_runtime_cas.v1", runtimeGeneration: "v2", generationVersion: 1 }
} as const;

function analyze(project: VdtProject, targetNodeId: string, options: IncomingKpiOptions) {
  return runRawDataDiscovery({
    datasetId, file: file.metadata, bytes, project,
    entryContext: { purpose: "incoming_kpis", targetNodeId },
    incomingKpiOptions: {
      tableId: "sheet_1", categoryColumns: ["Cause"], eventIdColumn: "ID",
      duration: { mode: "column", column: "Minutes", unit: "minutes" }, normalization: { mode: "period_total" },
      confirmed: true, ...options
    }
  });
}

function apply(project: VdtProject, snapshot: DataDiscoveryRunSnapshot) {
  expect(validateDiscoveryApply(snapshot).filter(item => item.status === "error")).toEqual([]);
  const change = snapshot.changeSetPreview!;
  const ids = new Set([...change.additions, ...change.updates, ...(change.dataSourceChanges ?? [])].map(item => item.id));
  const result = applyChangeSet(project, change, ids);
  expect(result.success).toBe(true);
  return result.project;
}

async function initial(categoryColumns: string[]) {
  const project = structuredClone(productionVolumeProject);
  project.rootNodeId = "downtime";
  project.graph = { nodes: [{ id: "downtime", name: "Downtime", type: "root_kpi", unit: "hour",
    status: "accepted", aiGenerated: false, createdAt, updatedAt: createdAt }], edges: [] };
  project.scenarios = [];
  project.dataSources = [];
  project.versions = [];
  const result = apply(project, await analyze(project, project.rootNodeId, { categoryColumns }));
  expect(calculateGraph(result).rootValue).toBe(5);
  return result;
}

function node(project: VdtProject, name: string) {
  return project.graph.nodes.find(n => n.name === name)!;
}

describe("nested source partitions", () => {
  it("blocks a repeated measure in an active sibling before either initial or replacement staging", async () => {
    for (const categories of [["Type"], ["Type", "Cause"]]) {
      const original = await initial(categories);
      const target = node(original, "Unplanned").id;
      const project = categories.length > 1 ? detachedBranch(original, target) : original;
      const conflict = await analyze(project, target, { rowFilter: null });
      expect(conflict.incomingKpi?.blockingReasons.join(" ")).toMatch(/rows 2 .*already contribute.*counting them twice/);
      expect(conflict.changeSetPreview?.additions ?? []).toEqual([]);
      expect(validateDiscoveryApply(conflict).some(item => item.status === "error")).toBe(true);
      expect(calculateGraph(original).rootValue).toBe(5);
      const fixed = await analyze(project, target, { rowFilter: { column: "Type", value: "Unplanned" } });
      expect(fixed.incomingKpi?.summary?.total).toBe(2);
      if (categories.length === 1) {
        expect(calculateGraph(apply(project, fixed)).rootValue).toBe(5);
      } else {
        const review = { id: "review", base, ...describeBranch(original, fixed) };
        for (const decision of ["zero", "replace"] as const) {
          expect(calculateGraph(reconcileFileBranch(original, fixed, review, decision, {})).rootValue).toBe(5);
        }
      }
    }
  });

  it("permits a separate measure, independent calculations and other trees", async () => {
    const project = await initial(["Type"]);
    const target = node(project, "Unplanned").id;
    const other = await analyze(project, target, { duration: { mode: "column", column: "Other", unit: "minutes" } });
    expect(other.incomingKpi?.blockingReasons).toEqual([]);
    node(project, "Downtime").formula = node(project, "Planned").id + " / " + target;
    const ratio = await analyze(project, target, {});
    expect(ratio.incomingKpi?.blockingReasons).toEqual([]);
    const independent = await initial(["Cause"]);
    expect(calculateGraph(independent).rootValue).toBe(5);
  });

  it("invalidates the old subtotal, preserves sibling rows and links Excel to the new inputs even on older revisions", async () => {
    const project = await initial(["Type", "Cause", "Area"]);
    const target = node(project, "Hydraulic").id;
    const oldSubtotal = node(project, "Unplanned");
    const snapshot = await analyze(detachedBranch(project, target), target,
      { categoryColumns: ["Area"], rowFilter: { column: "Keep", value: "Yes" } });
    const review = { id: "review", base, ...describeBranch(project, snapshot) };
    const next = reconcileFileBranch(project, snapshot, review, "replace", {});
    expect(node(next, "Unplanned").dataMapping).toBeUndefined();
    expect(node(next, "Electrical").dataMapping).toEqual(node(project, "Electrical").dataMapping);
    expect(calculateGraph(next).rootValue).toBe(4.5);

    // A revision from before ancestor invalidation still carries the old two-hour recipe.
    node(next, "Unplanned").dataMapping = oldSubtotal.dataMapping;
    const proofs = buildFileProof(file, await parseProofTables(file), next);
    const subtotal = proofs.findIndex(proof => proof.nodeId === oldSubtotal.id);
    expect(proofs[subtotal]).toMatchObject({ savedValue: 1.5, calculatedValue: 1.5, rowIndexes: [1, 3], difference: 0 });
    expect(proofs[subtotal]!.recipe).toBeUndefined();
    expect(proofs[0]).toMatchObject({ savedValue: 4.5, calculatedValue: 4.5, rowIndexes: [0, 1, 3], difference: 0 });
    const output = await verificationWorkbook(file, { project: next, name: "VDT", revisionNo: 2, revisionId: "revision", createdAt });
    const worksheet = workbookParts(output)["xl/worksheets/vdt-verification.xml"]!;
    const row = cell(worksheet, "D" + (5 + subtotal));
    expect(row.value).toBe(1.5);
    for (const id of [target, node(next, "Electrical").id]) {
      expect(row.formula).toContain("D" + (5 + proofs.findIndex(p => p.nodeId === id)));
    }
  });
});
