import type { VdtProject } from "@vdt-studio/vdt-core";

// Filenames may be a relative basename in prose, a quoted path with spaces,
// or a path written by a mapping tool. Never feed report rows to Skill Author.
const sourceReference = /(?:file:\/\/|\/(?:Users|Volumes|private|tmp|home|var)\/|[A-Za-z]:[\\/])[^\r\n<>"“”«»;]*?\.(?:xlsx?|xlsm|csv|tsv|parquet|json|pdf|ods|txt)\b|(?:file:\/\/|\/(?:Users|Volumes|private|tmp|home|var)\/|[A-Za-z]:[\\/])[^\s<>]+|(?:["“«'][^"“”«»'\r\n]{1,240}|[^\s<>"“”«»';,]+)\.(?:xlsx?|xlsm|csv|tsv|parquet|json|pdf|ods|txt)\b["”»']?/giu;
const omitted = /\[(?:source path|site value|source row) omitted\]/i;
const numberToken = /(?<![\p{L}\p{N}_])[-+]?\d+(?:[.,]\d+)*%?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])[-+]?\d+(?:[.,]\d+)*(?=ч(?:ас(?:а|ов)?)?(?![\p{L}])|hours?\b|h\b|руб|₽|\$)/giu;

function reportRow(line: string) {
  return line.includes("\t") || (/[0-9]/.test(line) && (line.match(/[;|,]/g)?.length ?? 0) >= 2
    && /(?:^|[;|,])\s*[-+]?\d+(?:[.,]\d+)?\s*(?:[;|,]|$)/.test(line));
}

export function sourceArtifact(value: string, allowFormula = false): boolean {
  return omitted.test(value) || value.search(sourceReference) >= 0 || (!allowFormula && value.split(/\r?\n/).some(reportRow));
}

export function skillNarrative(value: string): string {
  return value.split(/\r?\n/).map(line => reportRow(line) ? "[source row omitted]"
    : line.replace(sourceReference, "[source path omitted]").replace(numberToken, "[site value omitted]")).join("\n");
}

const numericTokens = (value: string) => (value.match(numberToken) ?? []).map(token => token.replace(",", ".").replace(/^\+|%$/g, ""));

/** Validate only newly generated content. Keep existing guidance and formula
 * constants exact, even if an input happened to share the same number. */
export function assertReusableSkillProse(text: string, project: VdtProject, feedback = "", current = "") {
  if (sourceArtifact(text)) throw new Error("Remove report rows, source names and local paths from reusable guidance.");
  const observations = new Set([
    ...project.graph.nodes.flatMap(node => node.baselineValue === undefined ? [] : [String(node.baselineValue)]),
    ...numericTokens(feedback)
  ]);
  const method = new Set(numericTokens([current, ...project.graph.nodes.map(node => node.formula)].join("\n")));
  const numbers = numericTokens(text.replace(/^\s*\d+[.)]\s+/gm, ""));
  if (numbers.some(value => !method.has(value) && observations.has(value))) {
    throw new Error("A project measurement cannot be included in reusable guidance.");
  }
}
