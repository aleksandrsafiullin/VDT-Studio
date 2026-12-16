import { describe, expect, it } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import * as XLSX from "xlsx";
import { appendVerificationSheet, parseRetainedDataset } from "./index";
import { verificationCopy } from "./verification-archive";

const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" s="vd2"><f>SUM('Raw'!D5,'Raw'!D7)</f><v>80</v></c></row></sheetData>
</worksheet>`;

function workbook() {
  const book = XLSX.utils.book_new();
  const data = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(data, [["Type", "Amount"], ["  A  ", 100], [], ["B", { t: "n", f: "-2*10", v: -20 }]], { origin: "C4" });
  data["!ref"] = "C4:D7";
  XLSX.utils.book_append_sheet(book, data, "Raw");
  return new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
}

function input(bytes: Uint8Array) {
  return { datasetId: "test_workbook", bytes, entryContext: { purpose: "incoming_kpis" as const }, file: {
    fileName: "input.xlsx", contentHash: "sha256:fixture", storageRef: "test_workbook", sizeBytes: bytes.byteLength,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", uploadedAt: "2026-12-17T00:00:00.000Z"
  } };
}

describe("bounded workbook verification worker", () => {
  it("keeps physical row and column numbers, input sheet formulas and every unrelated member", async () => {
    const parts = unzipSync(workbook());
    parts["customXml/item1.xml"] = strToU8("<item>Preserve this</item>");
    parts["xl/workbook.xml"] = strToU8(strFromU8(parts["xl/workbook.xml"]!).replace("</sheets>", '</sheets><calcPr calcMode="manual" fullCalcOnLoad="0"/>'));
    const original = zipSync(parts);
    const { tables } = await parseRetainedDataset(input(original));
    expect(tables[0]).toMatchObject({ sourceRows: [5, 7], sourceColumns: [3, 4], literalTextColumns: ["Type"],
      rows: [{ Type: "A", Amount: "100" }, { Type: "B", Amount: "-20" }] });
    const result = await appendVerificationSheet(input(original), sheet);
    const copy = unzipSync(result);
    for (const path of Object.keys(parts)) {
      if (!["[Content_Types].xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml"].includes(path)) {
        expect(Buffer.compare(parts[path]!, copy[path]!)).toBe(0);
      }
    }
    expect(strFromU8(copy["xl/workbook.xml"]!)).toContain('calcMode="auto" fullCalcOnLoad="1"');
    const reopened = XLSX.read(result, { type: "array" });
    expect(reopened.Sheets.Raw!.D7!.f).toEqual("-2*10");
    expect(reopened.Sheets["Сверка VDT"]!.A1).toMatchObject({ f: "SUM('Raw'!D5,'Raw'!D7)", v: 80 });
  });

  it("rejects unsafe archives and a damaged central directory checksum", async () => {
    const original = workbook();
    const bad = original.slice();
    const offset = Buffer.from(bad).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bad[offset + 16] = bad[offset + 16]! ^ 1;
    expect(() => verificationCopy(bad, sheet)).toThrow();
    for (const path of ["xl/vbaProject.bin", "_xmlsignatures/sig1.xml", "xl/externalLinks/externalLink1.xml", "xl/WORKBOOK.XML"]) {
      const unsafe = zipSync({ ...unzipSync(original), [path]: strToU8("invalid") });
      expect(() => verificationCopy(unsafe, sheet)).toThrow();
    }
    await expect(appendVerificationSheet(input(bad), sheet)).rejects.toMatchObject({
      code: "DATA_PARSER_FAILED", message: expect.stringContaining("cannot be preserved")
    });
    await expect(appendVerificationSheet({ ...input(original), signal: AbortSignal.abort() }, sheet))
      .rejects.toMatchObject({ code: "DATA_PARSER_CANCELLED" });
  });
});
