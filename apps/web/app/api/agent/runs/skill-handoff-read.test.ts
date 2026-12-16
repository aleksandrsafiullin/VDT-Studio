import { describe, expect, it } from "vitest";
import { pendingEditorHandoffFinalText } from "./editor-handoff-tools";

const at = "2026-12-16T17:00:00.000Z";
const runId = "chat_review";
const run = {
  runId,
  request: { outcome: "answer" },
  chatMessages: [{ id: "ask", runId, kind: "instruction", role: "user", createdAt: at, text: "Допиши правило про ППР" }],
  artifacts: [{
    id: "review", runId, type: "editor_handoff", createdAt: at,
    payload: { action: "skill_review", projectId: "project", vdtId: "tree", revisionId: "head",
      instructionId: "ask", selectionRevision: 1, createNew: false }
  }]
} as Parameters<typeof pendingEditorHandoffFinalText>[0];

function message(projectChanged: boolean, controlId = "review") {
  const hash = "sha256:" + "0".repeat(64);
  const receipts: Parameters<typeof pendingEditorHandoffFinalText>[1] = ["skill.list", "skill.search", "skill.read", "skill.open_review"].map((toolName, index) => ({
    schemaVersion: 2 as const, receiptId: "op_" + index, runId, bindingId: "local", externalCallId: "tool_" + index,
    idempotencyKey: "turn_" + index, sessionEpoch: 1, resultCode: "OK", argsHash: hash, resultHash: hash,
    expectedRevision: 1, committedRevision: null,
    toolName, state: "completed" as const, startedAt: at, updatedAt: at,
    replayResult: {
      status: "succeeded" as const, externalCallId: "tool_" + index, toolName, resultCode: "OK", resultHash: hash,
      payload: { projectChanged, output: toolName === "skill.open_review" ? { controlId } : {} }
    }
  }));
  return pendingEditorHandoffFinalText(run, receipts, "ru", at);
}

describe("Skill review after reading the library", () => {
  it("tells the user the review still needs their decision", () => {
    expect(message(false)).toContain("выберите изменения");
  });

  it("does not replace the final answer after a write or a mismatched offer", () => {
    expect(message(true)).toBeUndefined();
    expect(message(false, "another_review")).toBeUndefined();
  });
});
