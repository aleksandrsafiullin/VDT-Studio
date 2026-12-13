import { describe, expect, it } from "vitest";
import type { VdtAgentQuestion } from "@/lib/agent-client";
import { composerReply, emptyQuestionDraft, questionForm, toggleQuestionOption } from "./agent-question-form";
import type { GenerateActivityState } from "./vdt-store";

const measurements: VdtAgentQuestion = {
  id: "measurements", question: "What are the operating inputs?", reason: "Set the baseline.",
  required: true, answerKind: "field_group", freeTextAllowed: false,
  fields: [
    { id: "rate", kind: "number", label: "Rate", required: true },
    { id: "downtime", kind: "number", label: "Downtime", required: false }
  ]
};
const choice: VdtAgentQuestion = {
  id: "period", question: "Which period?", reason: "Match the report.",
  required: true, answerKind: "single_choice", freeTextAllowed: false,
  options: [
    { id: "day", value: "d", label: "Day", revealsFields: [
      { id: "hours", kind: "number", label: "Hours", required: true, unit: "h" },
      { id: "details", kind: "text", label: "Details", required: false }
    ] },
    { id: "week", value: "w", label: "Week", revealsFields: [
      { id: "hours", kind: "number", label: "Weekly hours", required: false }
    ] },
    { id: "other", value: "o", label: "Other", requiresFreeText: true }
  ]
};

describe("composerReply", () => {
  const stamp = "2026-12-13T00:00:00Z";
  const activity: GenerateActivityState = {
    runId: "run", status: "needs_user_input", phase: "waiting_provider", phaseStartedAt: stamp,
    startedAt: stamp, updatedAt: stamp, providerId: "mock", providerLabel: "Test",
    appMode: "development_web", canCancel: true, cancelRequested: false
  };

  it("keeps hidden required fields and ambiguous options in the question form", () => {
    const pending = { ...activity, agentQuestions: [choice] };
    expect(composerReply(pending, "WeEk")?.payload).toEqual({ questionId: "period", selectedOptionIds: ["week"] });
    for (const text of ["Day", "Other", "second"]) expect(composerReply(pending, text)?.kind).toBe("form");
    expect(composerReply({ ...activity, agentQuestions: [measurements] }, "12")?.kind).toBe("form");
  });

  it("uses the same unanswered question as the restored chat card", () => {
    const pending = { ...activity, agentChatMessages: [
      { runId: "run", id: "current", createdAt: stamp, role: "assistant" as const, kind: "question" as const, questions: [choice] }
    ] };
    expect(composerReply(pending, "Week")?.payload).toEqual({ questionId: "period", selectedOptionIds: ["week"] });
    expect(composerReply({ ...pending, agentChatMessages: [
      ...pending.agentChatMessages, { runId: "run", id: "answered", createdAt: stamp, role: "user", kind: "answer" }
    ] }, "Week")).toBeUndefined();
    expect(composerReply({ ...activity, questionsForUser: ["What is the target?"] }, "0")?.payload)
      .toEqual({ questionId: "question_1", fields: { answer: "0" } });
  });
});

describe("questionForm", () => {
  it.each([["0", 0], [" 2.7 ", 2.7], ["2,7", 2.7], ["-,07", -0.07], ["1,025", 1.025]] as const)(
    "accepts %s and omits blank optional numbers", (rate, expected) => {
      const form = questionForm(measurements, { ...emptyQuestionDraft(), fields: { rate, downtime: " " } });
      expect(form.valid).toBe(true);
      expect(form.payload).toEqual({ questionId: measurements.id, fields: { rate: expected } });
    });

  it.each(["", " ", "NaN", "0xFA", "1e500", "1.2.3", "2,3.0", "-"])("blocks invalid or empty required %s", rate => {
    const form = questionForm(measurements, { ...emptyQuestionDraft(), fields: { rate } });
    expect(form.valid).toBe(false);
    expect(form.payload.fields).toBeUndefined();
  });

  it("does not turn invalid optional inputs into missing values or send a hidden note", () => {
    const draft = { selected: [], fields: { rate: "1", downtime: "???" }, freeText: "hidden" };
    expect(questionForm(measurements, draft).valid).toBe(false);
    draft.fields.downtime = "0";
    expect(questionForm(measurements, draft).payload).toEqual({ questionId: measurements.id, fields: { rate: 1, downtime: 0 } });
  });

  it("checks, parses and prunes revealed fields, even when a replacement reuses the same field id", () => {
    const day = toggleQuestionOption(choice, emptyQuestionDraft(), "day");
    expect(questionForm(choice, day).valid).toBe(false);
    day.fields = { hours: "7,5", details: "  first shift  " };
    expect(questionForm(choice, day).payload).toEqual({
      questionId: "period", selectedOptionIds: ["day"], fields: { hours: 7.5, details: "first shift" }
    });
    const week = toggleQuestionOption(choice, day, "week");
    expect(week.fields).toEqual({});
    expect(questionForm(choice, week).payload).toEqual({ questionId: "period", selectedOptionIds: ["week"] });
    expect(questionForm(choice, toggleQuestionOption(choice, week, "day")).valid).toBe(false);
  });

  it("requires a note only while the selected option asks for one", () => {
    const custom = toggleQuestionOption(choice, emptyQuestionDraft(), "other");
    expect(questionForm(choice, custom)).toMatchObject({ showText: true, textRequired: true, valid: false });
    custom.freeText = "  two weeks ";
    expect(questionForm(choice, custom)).toMatchObject({ valid: true, payload: { freeText: "two weeks" } });
    expect(toggleQuestionOption(choice, custom, "week").freeText).toBe("");
  });

  it("keeps other checked options and global fields while removing hidden answers", () => {
    const multi: VdtAgentQuestion = { ...choice, answerKind: "multi_choice", fields: [{ id: "name", label: "Name", kind: "text" }] };
    const day = { selected: ["day"], fields: { name: "Q1", hours: "0" }, freeText: "" };
    const both = toggleQuestionOption(multi, day, "other");
    expect(questionForm(multi, both).valid).toBe(false);
    both.freeText = "Monthly";
    expect(questionForm(multi, both).payload).toEqual({
      questionId: "period", selectedOptionIds: ["day", "other"], fields: { name: "Q1", hours: 0 }, freeText: "Monthly"
    });
    const custom = toggleQuestionOption(multi, both, "day");
    expect(questionForm(multi, custom).payload).toEqual({
      questionId: "period", selectedOptionIds: ["other"], fields: { name: "Q1" }, freeText: "Monthly"
    });
  });

  it("allows skipping an optional question but requires its follow-up when selected", () => {
    const optional = { ...choice, required: false };
    expect(questionForm(optional, emptyQuestionDraft())).toMatchObject({ valid: true, skipped: true });
    expect(questionForm(optional, toggleQuestionOption(optional, emptyQuestionDraft(), "day")).valid).toBe(false);
  });

  it("allows a custom answer for an option-only question with no selection", () => {
    const draft = { ...emptyQuestionDraft(), freeText: "quarter" };
    expect(questionForm({ ...choice, freeTextAllowed: true }, draft)).toMatchObject({
      valid: true, payload: { questionId: "period", freeText: "quarter" }
    });
  });
});
