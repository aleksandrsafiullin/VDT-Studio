import { appendVerificationSheet, PARSER_RESOURCE_LIMITS, type DataTable } from "@vdt-studio/data-harness";
import { calculateGraph, excelFormulaForReferences, extractFormulaReferences, parseFormula, type VdtProject } from "@vdt-studio/vdt-core";
import { buildFileProof, parseProofTables, type FileProofKpi } from "./file-proof";
import type { StoredDatasetFile } from "./store";
import { sourceFormula, unsupported } from "./verification-formulas";

interface Revision {
  name: string;
  project: VdtProject;
  revisionId: string;
  revisionNo: number;
  createdAt: string;
}

function escapeXml(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

// Style tokens are resolved inside the parser against this specific workbook.
// Strings, including formula-like labels, are always inert inline strings.
function label(cell: string, style: number, text: string) {
  const safe = text.slice(0, 32000).replace(/_x([0-9a-f]{4})_/gi, "_x005f_x$1_");
  return `<c r="${cell}" s="vd${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(safe)}</t></is></c>`;
}

function numberCell(cell: string, style: number, value: number | null, formula?: string) {
  if (formula && formula.length > 8192) unsupported("A calculation exceeds Excel's formula length limit.");
  if (value !== null && !Number.isFinite(value)) unsupported("A non-finite number cannot be verified in Excel.");
  return `<c r="${cell}" s="vd${style}">${formula ? `<f>${escapeXml(formula)}</f>` : ""}${value === null ? "" : `<v>${value}</v>`}</c>`;
}

function row(index: number, cells: string[], height = 30) {
  return `<row r="${index}" ht="${height}" customHeight="1">${cells.join("")}</row>`;
}

function sourceLocation(proof: FileProofKpi, table?: DataTable) {
  if (!table) return "VDT";
  const numbers = proof.rowIndexes.slice(0, 10).map(i => table.sourceRows?.[i]);
  return `${table.name} · ${proof.rowIndexes.length}/${table.rows.length}\n${numbers.join(", ")}${proof.rowIndexes.length > numbers.length ? "…" : ""}`;
}

function worksheet(file: StoredDatasetFile, revision: Revision, tables: DataTable[], proofs: FileProofKpi[]) {
  const { project } = revision;
  const nodes = new Map(project.graph.nodes.map(n => [n.id, n]));
  const saved = calculateGraph(project).values;
  const firstRow = 5;
  const positions = new Map(proofs.map((p, index) => [p.nodeId, firstRow + index]));
  const additional: string[] = [];
  for (const p of proofs) {
    if (p.kind === "source" && p.issue) unsupported(p.issue);
    if (p.recipe) continue;
    const node = nodes.get(p.nodeId);
    if (p.kind === "subtotal" && node?.dataMapping && p.issue) unsupported(p.issue);
    if (!node?.formula) unsupported("The saved tree has an incomplete calculation.");
    for (const ref of extractFormulaReferences(node.formula)) {
      const input = nodes.get(ref);
      if (!input || input.goalSeek) unsupported("This calculation includes an unavailable or back-calculated input.");
      if (!positions.has(ref)) {
        positions.set(ref, firstRow + positions.size);
        additional.push(ref);
      }
    }
  }

  const headers = ["Показатель", "Единица", "Лист и строки", "По формуле", "В дереве", "Разница", "Условия и расчёт", "ID показателя"];
  const widths = [31, 15, 29, 19, 19, 18, 65, 30];
  const summary = [
    row(1, [label("A1", 0, `Сверка VDT   /   ${revision.name}   /   Версия ${revision.revisionNo}`)], 34),
    row(2, [label("A2", 5, `${file.metadata.fileName}   ·   ${file.metadata.contentHash}\n${revision.revisionId}   ·   ${revision.createdAt}`)], 37),
    row(3, [label("A3", 1, "Измените число в копии исходного листа. В D пересчитается результат, в F появится отклонение от сохранённого значения в E. Номера строк относятся к исходной версии.")], 35),
    row(4, headers.map((text, i) => label(String.fromCharCode(65 + i) + "4", 0, text)), 26)
  ];
  const helpers: string[] = [];
  let helperBytes = 0;
  const helper = (name: string, expression: string) => {
    const index = firstRow + positions.size + 1 + helpers.length;
    const address = `D${index}`;
    const item = row(index, [label("A" + index, 5, name), numberCell(address, 3, null, expression)]);
    helperBytes += Buffer.byteLength(item);
    if (helperBytes > PARSER_RESOURCE_LIMITS.resultBytes) unsupported("The verification calculation needs a smaller extract.");
    helpers.push(item);
    return address;
  };

  for (const proof of proofs) {
    const r = positions.get(proof.nodeId)!;
    const table = tables.find(t => t.tableId === proof.tableId);
    const { value, fixed } = proof.recipe && table
      ? sourceFormula(table, proof, helper)
      : { value: excelFormulaForReferences(parseFormula(nodes.get(proof.nodeId)!.formula!), id => `D${positions.get(id)!}`), fixed: false };
    const note = fixed ? " · Состав строк зафиксирован при импорте" : "";
    const description = (proof.issue ?? proof.calculation) + note;
    summary.push(row(r, [
      label("A" + r, proof.kind === "source" ? 5 : 1, proof.name), label("B" + r, 5, proof.unit),
      label("C" + r, 5, sourceLocation(proof, table)), numberCell("D" + r, 2, proof.calculatedValue, value),
      numberCell("E" + r, 3, proof.savedValue),
      numberCell("F" + r, 4, proof.difference, `IF(AND(ISNUMBER(D${r}),ISNUMBER(E${r})),IF(ABS(D${r}-E${r})<1E-12,0,D${r}-E${r}),NA())`),
      label("G" + r, 5, description), label("H" + r, 5, proof.nodeId)
    ], Math.min(180, Math.max(55, Math.ceil(description.length / 57) * 16))));
  }
  for (const id of additional) {
    const r = positions.get(id)!;
    const node = nodes.get(id)!;
    const value = saved[id] ?? null;
    const inactive = node.tags?.includes("file_inactive");
    summary.push(row(r, [
      label("A" + r, 5, node.name), label("B" + r, 5, node.unit ?? ""), label("C" + r, 5, "VDT"),
      numberCell("D" + r, 3, inactive ? 0 : value, inactive ? "0" : `IF(ISNUMBER(E${r}),E${r},NA())`), numberCell("E" + r, 3, value),
      label("G" + r, 5, inactive ? "Сохранённая ветка с нулевым вкладом" : value === null ? "Нет данных в дереве" : "Значение из другой части дерева на момент сохранения"),
      label("H" + r, 5, id)
    ]));
  }
  if (helpers.length) {
    const header = firstRow + positions.size;
    summary.push(row(header, [label("A" + header, 0, "Частичные расчёты"), label("D" + header, 0, "По формуле")]));
  }
  const last = summary.length + helpers.length;
  if (last > 1_048_576) unsupported("The verification sheet exceeds Excel's row limit.");
  const cols = widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:H${last}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"><pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="20"/><cols>${cols}</cols>
<sheetData>${summary.join("")}${helpers.join("")}</sheetData>
<mergeCells count="3"><mergeCell ref="A1:H1"/><mergeCell ref="A2:H2"/><mergeCell ref="A3:H3"/></mergeCells>
<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
}

export async function verificationWorkbook(file: StoredDatasetFile, revision: Revision, signal?: AbortSignal) {
  if (!/\.xlsx$/i.test(file.metadata.fileName)) unsupported("A verification copy requires an original .xlsx workbook.");
  const tables = await parseProofTables(file, signal);
  const proofs = buildFileProof(file, tables, revision.project);
  if (!proofs.some(p => p.recipe)) unsupported("The saved tree does not contain a verifiable calculation for this source.");
  const sheet = worksheet(file, revision, tables, proofs);
  return appendVerificationSheet({ file: file.metadata, bytes: file.bytes, signal }, sheet);
}
