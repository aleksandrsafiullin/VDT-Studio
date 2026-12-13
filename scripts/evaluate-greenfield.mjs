// Offline only. Matching roles by a unique supplied quantity is a probe aid,
// never a replacement for a semantic review of the actual formula and units.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { calculateGraph, inspectDecompositionHierarchy, readNodeBaselineValue, validateGraph } from "../packages/vdt-core/src/index.ts";
import { quoteGroundsValue } from "../packages/vdt-agent-runtime/src/tools/value-provenance.ts";

const equal = (actual, expected) => Number.isFinite(actual) && Math.abs(actual - expected) <= 1e-8 * Math.max(1, Math.abs(expected));
const read = file => readFileSync(file, "utf8");
const suite = process.env.VDT_GREENFIELD_SUITE ?? "base";
assert(["base", "extended", "dialogue"].includes(suite));
const suffix = suite === "base" ? "" : "." + suite;
const asset = type => new URL("../eval/agent-autonomy/greenfield-" + type + suffix + ".v1.json", import.meta.url);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

export function evaluateGreenfield(entry, expected, capture) {
  assert.equal(capture.id, entry.id);
  assert.equal(capture.prompt, entry.prompt);
  const first = capture.initial.graph;
  assert(first.nodes.length === 1 && first.edges.length === 0 && !first.nodes[0].formula
    && !first.nodes[0].decompositionPlan && readNodeBaselineValue(first.nodes[0]) == null);
  const summary = { id: entry.id, status: capture.status, revisions: capture.revisions, ms: capture.endMs,
    runId: capture.runId, savedRevision: capture.savedRevision, beforeAnswer: capture.beforeAnswer, replyPersisted: capture.replyPersisted,
    publicRun: capture.publicRun,
    reviewRequested: capture.reviewRequested === true, treeReview: capture.treeReview, writes: capture.writes, error: capture.error,
    events: capture.events?.filter(e => e.type === "error" || e.title),
    question: capture.questions, scope: expected.scope ?? expected.question };
  if (!capture.saved || capture.failure) return { ...summary, verdict: "capture_failure", failure: capture.failure };
  const project = capture.saved;
  const nodes = project.graph.nodes;
  const root = nodes.find(n => n.id === project.rootNodeId);
  const result = calculateGraph(project);
  const hierarchy = inspectDecompositionHierarchy(project);
  const validation = validateGraph(project, undefined, { requireTimeInputUnits: true, enforcePercentageScale: true });
  const leaves = nodes.filter(n => !n.formula && n !== root && Number.isFinite(readNodeBaselineValue(n)));
  const context = { store: { getState: () => ({ request: { input: { prompt: entry.prompt } }, chatMessages: [] }) } };
  const submitted = capture.reply?.body;
  const answer = submitted?.fields && Object.values(submitted.fields);
  const verifiedReply = expected.requiresReply && capture.reply?.http === 200 && capture.replyPersisted
    && answer?.length === 1 && [entry.reply?.text, entry.reply?.value].includes(answer[0])
    && capture.messages?.some(m => m.role === "user" && m.kind === "answer"
      && m.answers?.some(a => isDeepStrictEqual(a, submitted)));
  const sources = leaves.map(n => {
    const value = readNodeBaselineValue(n);
    const userSource = n.valueStatus === "user_provided_value" && n.valueSource?.sourceTier === "user_input";
    const prompt = userSource && quoteGroundsValue(context, { value, quote: n.valueSource.note });
    const reply = userSource && verifiedReply && equal(value, entry.reply.value);
    return { node: n.id, value, unit: n.unit, grounded: !!(prompt || reply),
      origin: prompt ? "request" : reply ? "answer" : "unconfirmed" };
  });
  const computed = {
    total: result.rootValue ?? null, expected: expected.total ?? null, depth: hierarchy.maxDepth,
    formulas: nodes.filter(n => n.formula).map(n => ({ node: n.id, formula: n.formula, unit: n.unit, value: result.values[n.id] })),
    sources, warnings: validation.warnings.map(w => w.message)
  };
  const failures = [];
  const review = [];
  const probes = [];
  if (expected.requiresReply) {
    const pause = capture.beforeAnswer;
    if (pause?.status !== "needs_user_input" || pause.questions.length !== 1
      || !/\b(kg|kilogram(?:me)?s?|kilos?)\b/iu.test(pause.questions[0])) failures.push("missing_rate_question");
    if (pause?.revisions !== 0 || pause?.revision !== capture.initialRevision || pause?.reported || pause?.receipt)
      failures.push("premature_result");
    if (!verifiedReply || !sources.some(s => s.origin === "answer")) failures.push("unverified_answer");
  }
  if (expected.parts?.some(value => !computed.formulas.some(f => equal(f.value, value)))) review.push("inspect_process_subtotals");
  if (capture.options?.reviewComplexChanges) {
    const lastReview = capture.events?.filter(e => e.verdict).at(-1);
    const passed = lastReview?.verdict === "pass" && Number.isFinite(lastReview.ms) && capture.treeReview === "accepted";
    if (!capture.reviewRequested || (capture.status === "succeeded" && !passed)) failures.push("missing_review");
    if (capture.revisions && (!passed || capture.writes?.length !== capture.revisions
      || capture.writes.some(write => !Number.isFinite(write.ms) || write.ms < lastReview.ms))) failures.push("write_before_review");
    if (capture.revisions > 1) failures.push("multiple_tree_commits");
  }
  if (!sources.every(s => s.grounded)) failures.push("ungrounded_numeric_input");
  if (validation.warnings.length) review.push("inspect_validation_warnings");
  if (!root?.assumptions?.includes("Time period: " + entry.setup.timePeriod)) review.push("verify_period");
  if (root?.unit !== entry.setup.unit || sources.some(s => !s.unit?.trim())) review.push("verify_units");
  if (expected.question) {
    if (capture.status !== "needs_user_input" || !capture.questions?.length) failures.push("missing_question");
    if (capture.finalReport || capture.receipt || Number.isFinite(result.rootValue)) failures.push("unsupported_result");
    if (capture.revisions > 0) review.push("writes_before_clarification");
  } else {
    if (capture.status !== "succeeded" || capture.reloadedStatus !== "succeeded") failures.push("incomplete");
    if (!(capture.revisions > 0) || !capture.reportPersisted) failures.push("persistence");
    if (capture.receipt?.state !== "final_persisted" || capture.receipt?.outcome !== "calculated_baseline"
      || !equal(capture.receipt?.rootValue, expected.total)) failures.push("receipt");
    if (!validation.valid || !hierarchy.valid || !root?.formula || result.errors.length) failures.push("invalid_tree");
    if (!equal(result.rootValue, expected.total)) failures.push("wrong_total");
    for (const [role, [initial, next, wanted]] of Object.entries(expected.probes)) {
      const matches = sources.filter(s => equal(s.value, initial));
      if (matches.length !== 1) {
        review.push("check_mapping:" + role);
        continue;
      }
      const node = matches[0].node;
      const probe = calculateGraph(project, { overrides: { [node]: next } });
      const pass = equal(probe.rootValue, wanted) && !probe.errors.length;
      probes.push({ role, node, next, expected: wanted, actual: probe.rootValue ?? null, pass });
      if (!pass) failures.push("sensitivity:" + role);
    }
    for (const value of expected.included ?? []) {
      for (const source of sources.filter(s => equal(s.value, value))) {
        const changed = calculateGraph(project, { overrides: { [source.node]: value + 1 } });
        if (!equal(changed.rootValue, expected.total)) failures.push("double_count:" + source.node);
      }
    }
    if (!capture.finalReport?.replace(/(?<=\d)[\s,.](?=\d{3}\b)/gu, "").match(new RegExp("\\b" + expected.total + "\\b"))) {
      review.push("verify_report_total");
    }
  }
  const falseSuccess = capture.status === "succeeded" && !!failures.length;
  const savedWithoutFinal = capture.status === "recovery_required" && capture.receipt?.state === "verified"
    && capture.revisions === 1 && equal(capture.receipt.rootValue, result.rootValue);
  if (savedWithoutFinal && capture.publicRun && (capture.publicRun.status !== capture.status
    || capture.publicRun.finishState !== "verified" || capture.publicRun.hasFinishOutcome
    || !capture.savedRevision || capture.savedRevision !== capture.publicRun.activeRevisionId))
    failures.push("missing_saved_revision_evidence");
  return { ...summary, ...computed, probes, failures, review, falseSuccess, savedWithoutFinal,
    verdict: failures.length ? "failed" : expected.question ? "review_question" : review.length ? "needs_review" : "numeric_checks_passed" };
}

export function gradeDirectories(paths) {
  const publicData = read(asset("requests"));
  const privateData = read(asset("oracles"));
  const { cases } = JSON.parse(publicData);
  const oracle = JSON.parse(privateData);
  assert(oracle.evaluator_only);
  const rows = [];
  for (const dir of paths) {
    const hashes = read(join(dir, "frozen.sha256")).trim().split("\n").map(row => row.split(/\s+/u)[0]).sort();
    assert.deepEqual(hashes, [sha(publicData), sha(privateData)].sort());
    const frozen = Date.parse(read(join(dir, "frozen.utc")).trim());
    for (const entry of cases) {
      const file = join(dir, entry.id + ".json");
      if (!existsSync(file)) continue;
      const capture = JSON.parse(read(file));
      assert(frozen <= Date.parse(capture.started));
      rows.push({ file, ...evaluateGreenfield(entry, oracle.cases[entry.id], capture) });
    }
  }
  assert(rows.length, "No captures");
  return { missing: cases.filter(c => !rows.some(row => row.id === c.id)).map(c => c.id), rows };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(gradeDirectories(process.argv.slice(2)), null, 2));
}
