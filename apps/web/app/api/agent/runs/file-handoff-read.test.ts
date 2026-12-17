import { describe, expect, it } from "vitest";
import { pendingEditorHandoffFinalText } from "./editor-handoff-tools";

const at = "2026-12-16T17:00:00.000Z";
const runId = "chat_file";
const run = {
  runId,
  request: { outcome: "answer", input: { fileRequest: { datasetId: "attached", intent: "build" } } },
  chatMessages: [{ id: "ask", runId, kind: "instruction", role: "user", createdAt: at, text: "Разбей простои по журналу" }],
  artifacts: [{
    id: "review", runId, type: "editor_handoff", createdAt: at,
    payload: { action: "file_import", projectId: "project", vdtId: "tree", revisionId: "head", nodeId: "downtime",
      suggestion: { mapping: { datasetId: "attached", nodeId: "downtime" }, existing: true, contentHash: "sha256:" + "1".repeat(64) } }
  }]
} as Parameters<typeof pendingEditorHandoffFinalText>[0];

function message(projectChanged: boolean, controlId = "review", intent: "ask" | "build" = "build", datasetId = "attached") {
  const hash = "sha256:" + "0".repeat(64);
  const receipts: Parameters<typeof pendingEditorHandoffFinalText>[1] = ["data.inspect", "data.read_rows", "data.aggregate", "data.open_file_import"].map((toolName, index) => ({
    schemaVersion: 2 as const, receiptId: "op_" + index, runId, bindingId: "local", externalCallId: "tool_" + index,
    idempotencyKey: "turn_" + index, sessionEpoch: 1, resultCode: "OK", argsHash: hash, resultHash: hash,
    expectedRevision: 1, committedRevision: null,
    toolName, state: "completed" as const, startedAt: at, updatedAt: at,
    replayResult: {
      status: "succeeded" as const, externalCallId: "tool_" + index, toolName, resultCode: "OK", resultHash: hash,
      payload: { projectChanged, output: toolName === "data.open_file_import" ? { controlId } : {} }
    }
  }));
  const current = structuredClone(run);
  current.request.input.fileRequest = { datasetId, intent };
  return pendingEditorHandoffFinalText(current, receipts, "ru", at);
}

describe("File comparison after reading a source", () => {
  it("tells the user the review still needs their decision", () => {
    expect(message(false)).toContain("подтверждения");
  });

  it("does not replace the final answer after a write or a mismatched offer", () => {
    expect(message(true)).toBeUndefined();
    expect(message(false, "review", "ask")).toBeUndefined();
    expect(message(false, "review", "build", "unrelated")).toBeUndefined();
    expect(message(false, "another_review")).toBeUndefined();
  });
});
