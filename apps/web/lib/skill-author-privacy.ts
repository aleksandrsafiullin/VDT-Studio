import type { VdtNode, VdtProject } from "@vdt-studio/vdt-core";

// Filenames may be a relative basename in prose, a quoted path with spaces,
// or a path written by a mapping tool. Never feed report rows to Skill Author.
const sourceReference = /(?:file:\/\/|\/(?:Users|Volumes|private|tmp|home|var)\/|[A-Za-z]:[\\/])[^\r\n<>"“”«»;]*?\.(?:xlsx?|xlsm|csv|tsv|parquet|ndjson|jsonl?|pdf|ods|txt)\b|(?:file:\/\/|\/(?:Users|Volumes|private|tmp|home|var)\/|[A-Za-z]:[\\/])[^\s<>]+|(?:["“«'][^"“”«»'\r\n]{1,240}|(?<![^\s<>"“”«»';,])[^\s<>"“”«»';,]+)\.(?:xlsx?|xlsm|csv|tsv|parquet|ndjson|jsonl?|pdf|ods|txt)\b["”»']?/giu;
const omitted = /\[(?:source path|site value|source row) omitted\]/i;
const numberToken = /(?<![\p{L}\p{N}_])[-+]?\d+(?:[.,]\d+)*%?(?=(?:ч(?:ас(?:а|ов)?)?|мин(?:ут[аы]?)?|hours?|h|minutes?|min|руб(?:лей|ля)?|тенге|тг|usd|kzt|rub)(?![\p{L}])|[₽₸$€]|(?![\p{L}\p{N}_]|[.,]\d))/giu;

function reportRow(line: string) {
  // A row can contain only labels or amounts with units ("45 мин"). Do
  // not retain the other columns when the numeric part is suppressed.
  if (line.includes("\t") || /[;|].*[;|]|[^\s;|][;|][^\s;|]/.test(line)) return true;
  if (/\{\s*"[^"]+"\s*:|^\s*\[\s*["{]/.test(line)) return true;
  const fields = line.split(",");
  if (fields.length < 3) return false;
  if (fields.some(cell => /^\s*["']|^\s*[-+]?\d+/.test(cell))) return true;
  // Avoid consuming an ordinary sentence listing multiple business concepts.
  return fields.slice(1).every(cell => !/^\s/.test(cell)) ||
    (!/[.!?…]\s*$/.test(line) && fields.every(cell => cell.trim().split(/\s+/).length <= 3));
}

export function sourceArtifact(value: string): boolean {
  return omitted.test(value) || value.search(sourceReference) >= 0 || value.split(/\r\n?|\n/).some(reportRow);
}

export function fileBackedNode(node: VdtNode): boolean {
  return Boolean(node.dataMapping || node.type === "data_mapped" || node.valueSource?.sourceTier === "file"
    || node.valueSource?.sourceTier === "uploaded_data");
}

/** A group label may have been copied from the query result into a KPI's
 * display name. Compare locally without offering the query or note as input. */
export function sourceTitle(node: VdtNode): boolean {
  if (sourceArtifact(node.name)) return true;
  if (!fileBackedNode(node) || !node.valueSource?.note) return false;
  try {
    const evidence = JSON.parse(node.valueSource.note) as { fileName?: unknown; group?: unknown };
    const labels = [evidence.fileName, ...(Array.isArray(evidence.group) ? evidence.group : [])];
    return labels.some(label => typeof label === "string" && label.trim() &&
      node.name.toLowerCase().includes(label.trim().toLowerCase()));
  } catch {
    // A free-text note is untrusted as well. Never forward it.
    return node.valueSource.note.toLowerCase().includes(node.name.toLowerCase());
  }
}

export function skillNarrative(value: string): string {
  return value.split(/\r\n?|\n/).map(line => reportRow(line) ? "[source row omitted]"
    : line.replace(sourceReference, "[source path omitted]").replace(numberToken, "[site value omitted]")).join("\n");
}

const numericTokens = (value: string) => (value.match(numberToken) ?? []).map(token => token.replace(",", ".").replace(/^\+|%$/g, ""));

/** Validate only newly generated content. Keep existing guidance and formula
 * constants exact, even if an input happened to share the same number. */
export function assertReusableSkillProse(text: string, project: VdtProject, feedback = "", current = "") {
  if (sourceArtifact(text)) throw new Error("Remove report rows, source names and local paths from reusable guidance.");
  const observations = new Set([
    ...project.graph.nodes.flatMap(node => [node.baselineValue, node.value].filter(value => value !== undefined).map(String)),
    ...numericTokens(feedback)
  ]);
  const method = new Set(numericTokens([current, ...project.graph.nodes.map(node => node.formula)].join("\n")));
  const numbers = numericTokens(text.replace(/^\s*\d+[.)]\s+/gm, ""));
  if (numbers.some(value => !method.has(value) && observations.has(value))) {
    throw new Error("A project measurement cannot be included in reusable guidance.");
  }
}
