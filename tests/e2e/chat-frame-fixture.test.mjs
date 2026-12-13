import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateGraph } from "../../packages/vdt-core/src/index.ts";
import { createFrameStorage } from "./chat-frame-storage.ts";
import { history, tree, summarize } from "./chat-frame-fixture.mjs";
import { tmpdir } from "node:os";

test("timeouts and incorrect writes remain in the denominator", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ correct: true, feedbackMs: 122 + i, savedFrameMs: 9700 + i }));
  assert.equal(summarize(rows).feedbackMs.p95, 150);
  assert.equal(summarize(rows).meetsFixtureTargets, true);
  rows[0].savedFrameMs = 10_001;
  assert.equal(summarize(rows).savedInTime, 29);
  rows[1] = { error: "timeout", correct: false, feedbackMs: null };
  rows[2].correct = false;
  const summary = summarize(rows);
  assert.equal(summary.attempts, 30);
  assert.equal(summary.feedbackMs.observed, 29);
  assert.equal(summary.feedbackInTime, 28);
  assert.equal(summary.savedInTime, 27);
  assert.equal(summary.meetsFixtureTargets, false);
  assert.equal(summarize(rows.slice(3)).meetsFixtureTargets, false);
});

for (const size of [100, 500]) {
  test("reads one exact committed revision with a recomputed total on " + size + " nodes", async () => {
    assert.equal(history.length, 203);
    const storage = await createFrameStorage(tmpdir(), tree(size));
    try {
      const before = storage.current();
      const edit = structuredClone(before.project);
      edit.graph.nodes.find(n => n.id === "north_volume").baselineValue += 1;
      const committed = await storage.save(edit);
      const reopened = storage.current();
      assert.equal(reopened.project.graph.nodes.length, size);
      assert.equal(reopened.workspaceRevision.head.commitGeneration, 2);
      assert.notEqual(reopened.workspaceRevision.head.activeRevisionId, before.workspaceRevision.head.activeRevisionId);
      assert.deepEqual(committed, reopened);
      assert.deepEqual(reopened.project, edit);
      assert.equal(calculateGraph(reopened.project).rootValue, calculateGraph(before.project).rootValue + 1);
    } finally {
      await storage.close();
    }
  });
}
