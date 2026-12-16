import { crc32 } from "node:zlib";
import { zipSync } from "fflate";
import * as XLSX from "xlsx";
import { PARSER_RESOURCE_LIMITS } from "./parser-limits";
import { preflightWorkbookArchive } from "./workbook-preflight";

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const sheetPath = "xl/worksheets/vdt-verification.xml";
const workbookPath = "xl/workbook.xml";
const relsPath = "xl/_rels/workbook.xml.rels";
const contentPath = "[Content_Types].xml";
const stylesPath = "xl/styles.xml";

function requireLayout(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsupported or unsafe workbook layout");
}

function insertBeforeEnd(xml: string, tag: string, extra: string): string {
  const end = `</${tag}>`;
  const index = xml.indexOf(end);
  requireLayout(index >= 0 && index === xml.lastIndexOf(end));
  return xml.slice(0, index) + extra + xml.slice(index);
}

// Extend only the tail of each collection. Existing style IDs remain absolute.
function addStyles(xml: string) {
  const extend = (tag: string, items: string[]) => {
    const start = new RegExp(`<${tag}\\b[^>]*?\\bcount=(["'])(\\d+)\\1[^>]*>`).exec(xml);
    requireLayout(start && Number(start[2]) < 65_000);
    const first = Number(start[2]);
    xml = insertBeforeEnd(xml, tag, items.join("")).replace(start[0], start[0].replace(/count=(["'])\d+\1/, `count="${first + items.length}"`));
    return first;
  };
  const font = extend("fonts", ["FFFFFFFF", "FF153E47", "FF0B6253", "FF526A7C"].map((color, i) =>
    `<font>${i < 3 ? "<b/>" : ""}<sz val="${i === 0 ? 12 : 11}"/><color rgb="${color}"/><name val="Calibri"/></font>`));
  const fill = extend("fills", ["FF184751", "FFE5F4F1", "FFF0F4F7", "FFFFF3DB"].map(color =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${color}"/><bgColor indexed="64"/></patternFill></fill>`));
  const xf = (fontOffset: number, fillOffset: number, numeric = false) =>
    `<xf numFmtId="0" fontId="${font + fontOffset}" fillId="${fill + fillOffset}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" horizontal="${numeric ? "right" : "left"}" wrapText="${numeric ? 0 : 1}"/></xf>`;
  const base = extend("cellXfs", [xf(0, 0), xf(1, 1), xf(2, 1, true), xf(3, 2, true), xf(1, 3, true), xf(3, 2)]);
  return { xml, base };
}

/** Worker-only operation. Preserve all original worksheet, formula, shared-string,
 * drawing, chart and table parts verbatim instead of reserializing a decoder's model. */
export function verificationCopy(source: Uint8Array, sheet: string): Uint8Array {
  const parts: Record<string, Uint8Array> = Object.create(null);
  const names = new Set<string>();
  let expanded = 0;
  preflightWorkbookArchive(source, (name, payload, crc) => {
    const key = name.toLowerCase();
    requireLayout(!names.has(key) && !name.includes("\ufffd") && !name.includes("__proto__") && !name.includes("\\") &&
      !/^(?:_xmlsignatures\/|xl\/(?:vbaproject|macrosheets\/|externallinks\/|activex\/))/i.test(name) && crc32(payload) === crc);
    names.add(key);
    parts[name] = payload;
    expanded += payload.byteLength;
  });
  requireLayout(names.size > 0 && names.size < PARSER_RESOURCE_LIMITS.archiveEntries);
  function read(path: string) {
    const data = parts[path];
    requireLayout(data && data.byteLength <= 4 * 1024 * 1024);
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
    requireLayout(!/<!(?:DOCTYPE|ENTITY|\[CDATA\[|--)|\0/i.test(text));
    return text;
  }
  function write(path: string, value: string) {
    const bytes = Buffer.from(value);
    expanded += bytes.byteLength - (parts[path]?.byteLength ?? 0);
    requireLayout(expanded <= PARSER_RESOURCE_LIMITS.archiveBytes);
    parts[path] = bytes;
  }

  let book = read(workbookPath);
  const types = read(contentPath);
  const relationships = read(relsPath);
  requireLayout(book.includes(main) && !/<workbookProtection\b/.test(book) &&
    types.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml") &&
    !/vbaProject|macroEnabled\.main\+xml|digital-signature/i.test(types) &&
    !/<Relationship\b[^>]*\bTargetMode=["']External["']/i.test(relationships));
  const usedSheetIds = [...book.matchAll(/<sheet\b[^>]*\bsheetId=["'](\d+)["']/g)].map(m => Number(m[1]));
  requireLayout(usedSheetIds.length > 0 && usedSheetIds.length < 1000);
  const sheetId = Math.max(...usedSheetIds) + 1;
  requireLayout(sheetId < 65_535);
  const sheetNames = XLSX.read(source, { type: "array", bookSheets: true }).SheetNames.map(n => n.toLowerCase());
  requireLayout(sheetNames.length === usedSheetIds.length);
  let number = 1;
  let label: string, path: string, id: string;
  do {
    const suffix = number === 1 ? "" : String(number);
    label = "Сверка VDT" + (suffix ? " " + suffix : "");
    path = sheetPath.replace(".xml", suffix + ".xml");
    id = "rIdVDTProof" + suffix;
    requireLayout(++number < 2048);
  } while (sheetNames.includes(label.toLowerCase()) || names.has(path) || new RegExp(`\\bId=["']${id}["']`).test(relationships));
  book = insertBeforeEnd(book, "sheets", `<sheet xmlns:r="${rel}" name="${label}" sheetId="${sheetId}" r:id="${id}"/>`);
  book = book.replace(/<calcPr\b([^>]*?)(\/?)>/, (_, attrs: string, slash: string) =>
    `<calcPr${attrs.replace(/\s+(?:calcMode|fullCalcOnLoad|forceFullCalc)=["'][^"']*["']/g, "")} calcMode="auto" fullCalcOnLoad="1" forceFullCalc="1"${slash}>`);
  write(workbookPath, book);
  write(relsPath, insertBeforeEnd(relationships, "Relationships", `<Relationship Id="${id}" Type="${rel}/worksheet" Target="${path.slice(3)}"/>`));
  write(contentPath, insertBeforeEnd(types, "Types", `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`));

  let base: number | undefined;
  if (parts[stylesPath] && relationships.includes(`${rel}/styles`) && /Target=["'](?:\/xl\/)?styles\.xml["']/.test(relationships)) {
    const original = read(stylesPath);
    if (["fonts", "fills", "cellXfs"].every(tag => original.includes(`</${tag}>`))) {
      const styles = addStyles(original);
      base = styles.base;
      write(stylesPath, styles.xml);
    }
  }
  write(path, sheet.replace(/ s="vd([0-5])"/g, (_, offset: string) => base === undefined ? "" : ` s="${base + Number(offset)}"`));
  return zipSync(parts, { level: 3, mtime: new Date(1980, 0, 1) });
}
