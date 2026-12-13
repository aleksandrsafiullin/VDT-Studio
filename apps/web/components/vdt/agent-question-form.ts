import type { AgentAnswerPayload, AgentChatMessage, VdtAgentQuestion } from "@/lib/agent-client";
import type { GenerateActivityState } from "./vdt-store";

type QuestionField = NonNullable<VdtAgentQuestion["fields"]>[number];

export interface QuestionDraft {
  selected: string[];
  fields: Record<string, string>;
  freeText: string;
}

export function emptyQuestionDraft(): QuestionDraft {
  return { selected: [], fields: {}, freeText: "" };
}

function optionsFor(question: VdtAgentQuestion) {
  return (question.options ?? []).map((option, index) => typeof option === "string"
    ? { id: option, label: option, value: option }
    : { ...option, id: option.id || `option_${index}` });
}

function baseFields(question: VdtAgentQuestion): QuestionField[] {
  if (question.fields?.length) return question.fields;
  if (question.options?.length) return [];
  const kind = question.answerKind ?? question.expectedAnswerType ?? "text";
  if (kind !== "number" && kind !== "text") return [];
  return [{ id: "answer", label: "Answer", kind, required: question.required, placeholder: question.placeholder }];
}

function visibleFields(question: VdtAgentQuestion, selected: string[]) {
  const options = optionsFor(question);
  const chosen = options.filter(option => selected.includes(option.id));
  const fields = new Map(baseFields(question).map(field => [field.id, field]));
  for (const option of chosen) {
    for (const field of option.revealsFields ?? []) {
      if (!fields.has(field.id)) fields.set(field.id, field);
    }
  }
  const textRequired = chosen.some(option => option.requiresFreeText);
  const showText = textRequired || (question.freeTextAllowed !== false &&
    Boolean(options.length || question.fields?.length || !fields.size));
  return { options, chosen, fields: [...fields.values()], showText, textRequired };
}

export function toggleQuestionOption(question: VdtAgentQuestion, draft: QuestionDraft, id: string): QuestionDraft {
  const multi = (question.answerKind ?? question.expectedAnswerType) === "multi_choice";
  const retained = multi ? draft.selected.filter(entry => entry !== id) : [];
  const selected = multi && draft.selected.includes(id) ? retained : [...retained, id];
  // Drop values with the option that owned them, even if its replacement reuses a field id.
  const { fields, showText } = visibleFields(question, retained);
  return {
    selected,
    fields: Object.fromEntries(fields.filter(field => Object.hasOwn(draft.fields, field.id))
      .map(field => [field.id, draft.fields[field.id]!])),
    freeText: showText ? draft.freeText : ""
  };
}

function parseDecimal(value: string): number | undefined {
  if (!/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(value)) return undefined;
  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : undefined;
}

// Build validation, rendered controls and the wire payload from the same visible fields.
export function questionForm(question: VdtAgentQuestion, draft: QuestionDraft) {
  const { options, chosen, fields, showText, textRequired } = visibleFields(question, draft.selected);
  const freeText = showText ? draft.freeText.trim() : "";
  const values = new Map<string, string | number>();
  let complete = !textRequired || Boolean(freeText);
  const inputs = fields.map(field => {
    const value = Object.hasOwn(draft.fields, field.id) ? draft.fields[field.id]! : "";
    const trimmed = value.trim();
    const parsed = field.kind === "number" ? parseDecimal(trimmed) : trimmed || undefined;
    const invalid = Boolean(trimmed) && parsed === undefined;
    const required = field.required !== false;
    if (invalid || (required && !trimmed)) complete = false;
    if (parsed !== undefined) values.set(field.id, parsed);
    return { ...field, value, invalid, required };
  });
  const answered = Boolean(chosen.length || freeText || values.size);
  const skipped = !question.required && !answered && !inputs.some(input => input.invalid);
  if (options.length && !chosen.length && !freeText) complete = false;
  const payload: AgentAnswerPayload = {
    questionId: question.id,
    ...(chosen.length ? { selectedOptionIds: chosen.map(option => option.id) } : {}),
    ...(values.size ? { fields: Object.fromEntries(values) } : {}),
    ...(freeText ? { freeText } : {})
  };
  return { options, inputs, showText, textRequired, valid: skipped || (answered && complete), skipped, payload };
}

export interface ComposerReply {
  kind: "answer" | "form" | "approval" | "sending";
  hint: string;
  payload?: AgentAnswerPayload | undefined;
}

export function questionsFromActivity(activity: GenerateActivityState): VdtAgentQuestion[] {
  if (activity.agentQuestions?.length) return activity.agentQuestions;
  const legacyQuestions = activity.questionsForUser ?? activity.agentRun?.questionsForUser ?? [];
  if (legacyQuestions.length) return legacyQuestions.map((question, index) => ({
    id: `question_${index + 1}`,
    question,
    reason: "The agent needs this before continuing.",
    required: true,
    answerKind: "text" as const,
    freeTextAllowed: true,
    placeholder: "Answer for the agent"
  }));
  const interaction = activity.agentChatMessages?.slice().reverse().find(message => message.runId === activity.runId
    && ((message.role === "assistant" && message.kind === "question") || (message.role === "user" && message.kind === "answer")));
  return interaction?.kind === "question" ? interaction.questions ?? [] : [];
}

/** Use the same visible controls and validation as the active question card.
 * A draft never chooses a proposal, infers several values or submits a hidden option. */
export function composerReply(
  activity: GenerateActivityState | undefined, text: string, run = activity?.runtimeAgentRun
): ComposerReply | undefined {
  if (activity && activity.status !== "running" && activity.status !== "needs_user_input") return;
  if (run?.status === "waiting_approval") {
    return { kind: "approval", hint: "Review the proposal above and choose Approve or Reject." };
  }
  if (run ? run.status !== "needs_user_input" : activity?.status !== "needs_user_input") return;
  const questions = run ? run.pendingQuestions : activity && questionsFromActivity(activity);
  if (!questions?.length) return;
  if (activity?.status === "running") return { kind: "sending", hint: "Sending your answer…" };
  const formOnly: ComposerReply = { kind: "form", hint: "Use the question form above to answer." };
  const question = questions[0]!;
  if (questions.length !== 1 || "decisionProposal" in question) return formOnly;
  const draft = emptyQuestionDraft();
  const { options, inputs, showText } = questionForm(question, draft);
  const value = text.trim();
  if (options.length) {
    if (inputs.length) return formOnly;
    const matches = options.filter(option => value && option.label.trim().toLowerCase() === value.toLowerCase());
    if (matches.length > 1) return formOnly;
    if (matches.length === 1) draft.selected = [matches[0]!.id];
    else if (showText) draft.freeText = value;
    else return formOnly;
  } else if (inputs.length === 1) {
    draft.fields = { [inputs[0]!.id]: value };
  } else if (!inputs.length && showText) draft.freeText = value;
  else return formOnly;

  const form = questionForm(question, draft);
  if (form.inputs.some(input => input.invalid)) {
    return { kind: "answer", hint: "Enter a number with a decimal point or comma." };
  }
  if (value && !form.valid) return formOnly;
  return { kind: "answer", hint: "Enter to answer the current question.", payload: value && form.valid ? form.payload : undefined };
}

export function answerSummaries(messages: AgentChatMessage[]) {
  const pending = new Map<string, VdtAgentQuestion[]>();
  const summaries = new Map<AgentChatMessage, string>();
  for (const message of messages) {
    if (message.kind === "question" && message.questions) pending.set(message.runId, message.questions);
    if (message.kind !== "answer" || message.role !== "user") continue;
    const questions = pending.get(message.runId);
    pending.delete(message.runId);
    if (!message.answers?.length) continue;
    const lines = message.answers.flatMap(answer => {
      const question = questions?.find(entry => entry.id === answer.questionId);
      const selected = answer.selectedOptionIds ?? [];
      const form = question && visibleFields(question, selected);
      const values = selected.map(id => form?.chosen.find(option => option.id === id)?.label ?? id);
      for (const [key, value] of Object.entries(answer.fields ?? {})) {
        const field = form?.fields.find(entry => entry.id === key);
        const label = field?.label ?? key;
        values.push(`${label}: ${value}${field?.unit ? ` ${field.unit}` : ""}`);
      }
      if (answer.freeText?.trim() && answer.freeText !== selected.join(", ")) values.push(answer.freeText.trim());
      return values.length ? [[question?.question ?? answer.questionId, ...values].join("\n")] : [];
    });
    if (lines.length) summaries.set(message, lines.join("\n\n"));
  }
  return summaries;
}
