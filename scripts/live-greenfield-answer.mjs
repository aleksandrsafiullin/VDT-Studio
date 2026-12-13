// Supply a single business fact only when the pending question asks for it.
export function rateReply(questions, reply) {
  if (!reply || questions?.length !== 1) return;
  const [q] = questions;
  if (!q.id || !/\b(rate|price|charge|fee|bill(?:ing|ed)?|how much)\b/iu.test(q.question)
    || !/\b(kg|kilogram(?:me)?s?|kilos?)\b/iu.test(q.question)
    || q.options?.length || q.fields?.length > 1 || q.decisionProposal) return;
  const field = q.fields?.[0];
  const numeric = (q.answerKind ?? q.expectedAnswerType) === "number";
  const payload = field ? { fields: { [field.id]: reply.value } }
    : { fields: { answer: numeric ? reply.value : reply.text } };
  return { type: "user_answer", researchMode: "off", structuredAnswers: [{ questionId: q.id, ...payload }] };
}
