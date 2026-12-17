import { describe, expect, it } from "vitest";
import { fileOperationMetadata } from "./file-operation-metadata";

const datasetId = "source_1";
const contentHash = "sha256:" + "a".repeat(64);
const source = { datasetId, contentHash };

describe("agent file activity projection", () => {
  it("ties completed aggregates to the exact source without retaining rows or filter literals", () => {
    const query = {
      datasetId, tableId: "sheet_1", groupBy: ["Сегмент"], filters: [{ column: "Статья", equals: "PRIVATE" }],
      metrics: [{ name: "Revenue", column: "Сумма", operation: "sum" }]
    };
    const metadata = fileOperationMetadata("data.aggregate", query, {
      ...source, rows: [{ reason: "PRIVATE" }], matchedRows: 4, totalRows: 6
    });
    expect(metadata).toEqual({ fileOperation: { ...source, steps: [
      "Table · sheet_1", "Grouped by Сегмент", "Filtered by Статья", "sum(Сумма)", "4 of 6 rows matched"
    ] } });
    expect(fileOperationMetadata("data.write_inputs", { ...query, bindings: [{ nodeId: "sales" }] },
      { contentHash, mutationProposal: { status: "applied" } })).toMatchObject({
        fileOperation: { ...source, steps: expect.arrayContaining(["1 input binding · applied"]) }
      });
  });

  it("separates mapping previews, classifications and applied branches", () => {
    const activity = fileOperationMetadata("data.open_file_import", {
      datasetId, valueColumn: "Минуты", unit: "minutes", categoryColumns: ["Тип", "Причина"],
      rowFilter: { column: "Машина", value: "PRIVATE" },
      classification: { column: "Код", entries: [{ value: "PRIVATE", group: "PRIVATE" }] }
    }, { ...source, status: "file_preview_ready", preview: "PRIVATE" });
    expect(activity).toEqual({ fileOperation: { ...source, steps: [
      "Categories · Тип → Причина", "Sum Минуты · minutes", "Filtered by Машина", "Classified Код · 1 mapping", "Prepared a preview"
    ] } });
    expect(fileOperationMetadata("data.apply_file_branch", {}, { ...source, applied: true })).toEqual({
      fileOperation: { ...source, steps: ["Applied to working tree"] }
    });
  });

  it("does not associate unrelated tools, mismatched source identities or unverified sources", () => {
    expect(fileOperationMetadata("vdt.read", {}, source)).toEqual({});
    expect(fileOperationMetadata("data.inspect", { datasetId: "different" }, source)).toEqual({});
    expect(fileOperationMetadata("data.aggregate", { datasetId }, { contentHash: "missing" })).toEqual({});
    expect(fileOperationMetadata("data.read_rows", { datasetId }, { ...source, rows: [{ value: "PRIVATE" }], offset: 25 }))
      .toEqual({ fileOperation: { ...source, steps: ["Read 1 row, offset 25"] } });
  });
});
