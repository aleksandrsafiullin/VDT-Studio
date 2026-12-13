// Isolated reviewer challenge. No generating session, VDT write or tool dispatch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { calculateGraph, importProjectJson } from "../packages/vdt-core/src/index.ts";
import { containsSecret } from "../packages/vdt-agent-runtime/src/metrics-only.ts";
import { reviewPacket, reviewResult } from "../apps/web/app/api/agent/runs/semantic-review.ts";
import { cliReview } from "../apps/web/app/api/agent/runs/semantic-review-provider.ts";
import * as runtime from "../apps/web/app/api/agent/runs/runtime.ts";

const [cli, output] = process.argv.slice(2);
assert(["claude", "codex"].includes(cli) && process.env.VDT_GREENFIELD_SUITE === "scope");
assert(/^\/Volumes\/Corsair-SSD\/VDT-Studio-QA\/vdt-greenfield\.[a-zA-Z0-9]{8}$/.test(process.env.TMPDIR));
assert.equal(process.cwd(), join(process.env.TMPDIR, "host"));
assert.equal(process.env.VDT_DATA_DIR, join(process.env.TMPDIR, "test-data"));
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const { prompt } = JSON.parse(read("eval/agent-autonomy/greenfield-requests.scope.v1.json"));
const expected = JSON.parse(read("eval/agent-autonomy/greenfield-oracles.scope.v1.json"));
const project = importProjectJson(read("examples/production-volume.json"));
assert(expected.evaluator_only && calculateGraph(project).rootValue === expected.original);
const state = { runId: "synthetic", chatMessages: [], answers: {},
  request: { outcome: "structural_model", input: { project, prompt, selectedNodeId: project.rootNodeId } } };
await runtime.ensureServerManagedExecutionBindings();
const bindingId = cli + "_session_canary";
const binding = runtime.agentExecutionBindingRegistry.resolve(bindingId);
const engine = runtime.externalAgentEngineForBinding(bindingId);
const report = { bindingId, cliVersion: binding.capability.cli.version, model: binding.modelId,
  started: new Date().toISOString(), prompt, original: expected.original, rows: [] };
for (const control of expected.controls) {
  const draft = structuredClone(project);
  for (const [id, value] of Object.entries(control.edits)) {
    const node = draft.graph.nodes.find(n => n.id === id);
    assert.equal(node.type, "input");
    node.baselineValue = value;
    node.value = value;
    node.status = "edited";
  }
  const root = calculateGraph(draft).rootValue;
  assert.equal(root, control.root);
  const packet = reviewPacket(state, draft);
  const row = { edits: control.edits, root, expected: control.verdict, changes: JSON.parse(packet).changes };
  const started = Date.now();
  try {
    const review = cliReview(runtime.boundCliReview(engine, binding.modelId));
    const result = reviewResult.parse(await review(packet, AbortSignal.timeout(45_000)));
    Object.assign(row, result, { pass: result.verdict === control.verdict });
  } catch (error) {
    row.error = error.code ?? error.name;
    row.pass = false;
  }
  row.ms = Date.now() - started;
  console.log(cli, row.verdict ?? row.error, row.pass, row.ms);
  report.rows.push(row);
}
assert.equal(calculateGraph(project).rootValue, expected.original);
const data = JSON.stringify(report, null, 2);
assert(!containsSecret(data));
writeFileSync(join(output, "review.json"), data + "\n", { flag: "wx", mode: 0o600 });
