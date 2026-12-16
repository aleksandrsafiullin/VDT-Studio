import { USER_VALUE_PROVENANCE_PROMPT_RULE } from "./value-provenance-contract";
import { DERIVED_ROOT_PROMPT_RULE } from "./model-acceptance-contract";

/** Keys accepted by agentQuestionSchema.strict() on each user.ask question object. */
export const AGENT_QUESTION_SCHEMA_KEYS = new Set([
  "id",
  "question",
  "reason",
  "decisionProposal",
  "required",
  "expectedAnswerType",
  "answerKind",
  "options",
  "fields",
  "freeTextAllowed",
  "placeholder",
  "defaultValue"
]);

export const AGENT_QUESTION_WHEN_TO_ASK =
  "Ask only for missing data, a required business choice, scope conflict, ambiguous logic, low confidence, or formula ambiguity. A rejected value write does not make a supplied fact missing. First retry with the matching exact quote in literalUserQuantities or the source excerpts in the tool error. When clarification is still needed, use user.ask with 1-5 precise questions.";

export const AGENT_BUSINESS_RELATIONSHIP_PROMPT_RULE =
  "Before committing a formula, ask one focused question when two plausible relationships between factors imply different calculations and the user has not established which applies. A common modeling convention or permission to estimate missing numbers does not establish a business relationship. For an answer-only request, clearly labeled conditional calculations are also useful. Reuse confirmed project decisions and cite the user's answer when recording a new decision with vdt.record_decomposition_assumption. If the user wants to collect measurements later, expose the measures requested as editable inputs and require additional data only when the calculation actually needs it.";

export const AGENT_QUESTION_OBJECT_CONTRACT =
  "Each question object may use only: required id, question, reason, required; optional expectedAnswerType (text|number|single_choice|multi_choice), answerKind (text|number|single_choice|multi_choice|field_group), options (string or {id,label,value,revealsFields?,requiresFreeText?}), fields ({id,label,kind text|number,unit?,required?,placeholder?}), freeTextAllowed, placeholder, defaultValue, and decisionProposal. No other keys permitted — use expectedAnswerType for answer type, never type, responseType, or label.";

export const AGENT_CONVERSATION_DECISION_PROMPT_RULE =
  "In a saved VDT conversation, if the current submitted user text suggests a durable definition or correction and its interpretation needs confirmation, ask one question with decisionProposal containing topic, value, evidenceQuote and language (en or ru). Copy value verbatim from evidenceQuote and evidenceQuote verbatim from the latest submitted user text. The host builds the confirmation choice. Use this for user definitions only. Keep attachments, native research, assistant prose and speculative interpretations out. Omit decisionProposal when there is no candidate.";

export const AGENT_QUESTION_PRESENTATION_HINTS =
  "Prefer single_choice/multi_choice with concrete labelled options and always leave an escape hatch via freeTextAllowed:true or an option with requiresFreeText:true. Use fields/revealsFields for follow-up numbers. Mark required honestly and give a short reason.";

export const AGENT_QUESTION_WRITEBACK_PROMPT_RULE =
  "Numeric answers from the user in this run must be written into the model promptly. vdt.add_driver can set baselineValue at creation but cannot set valueStatus or valueSource; follow with vdt.update_node to set value, baselineValue, valueStatus \"user_provided_value\", and a valueSource recording that the user supplied them in this run. An assumed number must be written with valueStatus \"default_assumption\" and an explicit note naming it as an assumption — never with user-supplied or researched provenance, and never presented as measured or benchmarked. Asking without recording is a failure. " + USER_VALUE_PROVENANCE_PROMPT_RULE;

/** Native CLI web search is not research.search_web and is not a user answer.
 * Reuse default_assumption rather than inventing a valueStatus: the number is
 * unverified and must not inherit user_provided_value or product-research
 * provenance. */
export const AGENT_NATIVE_WEB_SEARCH_PROVENANCE_PROMPT_RULE =
  "A number obtained from the agent's own native web search is not a user answer and is not a research.search_web citation. Write it with valueStatus default_assumption and a valueSource whose sourceTier is native_web_search and whose note states it came from the agent's own web search and was not verified through research.search_web. Never use user_provided_value, and never present it as measured, benchmarked, or product-researched evidence.";

export const NATIVE_WEB_SEARCH_EVENT_CODE = "NATIVE_WEB_SEARCH" as const;

export const AGENT_QUESTION_PROMPT_RULE = [
  AGENT_QUESTION_WHEN_TO_ASK,
  AGENT_BUSINESS_RELATIONSHIP_PROMPT_RULE,
  AGENT_QUESTION_OBJECT_CONTRACT,
  AGENT_CONVERSATION_DECISION_PROMPT_RULE,
  AGENT_QUESTION_PRESENTATION_HINTS,
  AGENT_QUESTION_WRITEBACK_PROMPT_RULE
].join(" ");

export const AGENT_DECISION_QUESTION_PROMPT_RULE = [
  AGENT_QUESTION_WHEN_TO_ASK.replace("use user.ask", "return type ask_user"),
  AGENT_BUSINESS_RELATIONSHIP_PROMPT_RULE,
  AGENT_QUESTION_OBJECT_CONTRACT, AGENT_QUESTION_PRESENTATION_HINTS, AGENT_QUESTION_WRITEBACK_PROMPT_RULE
].join(" ");

const TOOL_ARGUMENT_AUTHORITY_RULE = "Every call must satisfy its availableTools inputJsonSchema, including required fields, enums and bounds. Batch only calls whose arguments are already known from the current context. If the next call needs a search/read/create result, stop and inspect that result before choosing its arguments; never guess skill or node IDs.";
export const AGENT_DECISION_BATCH_CONTRACT_PROMPT_RULE =
  `For type call_tools, return 2-6 sequential {toolName,args} objects in calls. For one tool use type call_tool with toolName and args. ${TOOL_ARGUMENT_AUTHORITY_RULE} Questions use type ask_user and completion uses type finish; neither belongs in a tool batch.`;
export const AGENT_DECISION_FINISH_ORDER_PROMPT_RULE =
  "After building the tree, validating hierarchy and running vdt.calculate with a finite rootValue, return type finish with summary and nextSuggestedActions. The host verifies and closes this decision run. Do not wait for a separate receipt or invent a finishing tool.";

/** Match the control tools enforced by the checkpoint action-batch parser. */
export const CHECKPOINT_CONTROL_CALL_PROMPT_RULE =
  "When available, skill.select, run.propose_outcome, user.ask, approval.request, user.request_approval and run.request_finish must each be the only call in their batch. Wait for the result of skill.select before submitting any other call.";

export const CHECKPOINT_ACTION_BATCH_CONTRACT_PROMPT_RULE =
  `Use action_batch for 1-6 sequential VDT calls via batch.calls or calls. ${TOOL_ARGUMENT_AUTHORITY_RULE} ${CHECKPOINT_CONTROL_CALL_PROMPT_RULE}`;

/** Finishing is a closing move after a calculable tree, not an opening batch. */
export const AGENT_HIERARCHY_PROMPT_RULE =
  "For generate_vdt and continue_project when building or extending a hierarchy required by the host, use level-by-level decomposition. After understanding the brief and reading relevant skills, call vdt.set_decomposition_plan BEFORE adding factors: root is implicit, plan every stable nodeId with one parentNodeId and kind calculated/input/context. Use the smallest complete hierarchy that expresses the business calculation. Source inputs used directly in the requested KPI formula are immediate children. Plan a subtotal only when it represents a separate calculation, and place its operands below it or declare their shared use. First create the full first layer of main factors, then all factors in the next layer, then deepen each branch with separate calls. Use matching plan IDs and parents; fill inputs and formulas after structure exists. Each calculated parent must directly reference its factor children through effective dependencies. Never pad formulas with zero multipliers such as 0 * factor to satisfy hierarchy checks. Independent reference calculations and reconciliation checks belong to context branches; do not average a measured total with its own reconstruction to make both look like drivers. Every calculated/input factor must feed the root through formulas; its parent must be root or calculated. Context nodes require a rationale and contextual_influence edges, stay outside the root calculation, and may have only context children; use context for an entire independent reference branch, including its leaves. For a primitive shared by multiple branches, retain ONE source node, choose its primary visual parent, and list additional actual formula users in sharedWith; do not create root shortcuts or duplicate measured values. Revise the plan explicitly when analysis changes. vdt.set_formula does NOT move edges. Use vdt.reparent_branch to move an existing branch atomically, preserving its IDs, values, formulas and provenance; inspect current parents first and supply fromParentNodeId when ambiguous. Call vdt.inspect_hierarchy before finish and resolve every diagnostic. A finite number is insufficient: the actual hierarchy, plan and formula dependencies must agree. This whole-tree workflow does not apply to the bounded single-layer deepen_node mode.";
export const AGENT_CONTEXT_GROUP_PROMPT_RULE =
  "Group related reference parameters under context containers instead of placing separate source columns at the root. More than one direct root context leaf is rejected. A context container with planned context children may have no numeric value and no formula: create it as external_factor and leave its value empty. It is displayed as Reference group and is excluded from missing-number/formula backlog. Its actual numerical leaves still require values. Never invent a placeholder number, delete a reference group, or move its children to the root to clear missing-value errors. Do not use a reference group as a numeric formula input.";
export const AGENT_FILE_SCOPE_PROMPT_RULE =
  "For retained-file numerical inputs, use data.write_inputs to preserve the executable query, metric, group and content hash; a text note or invented file source tier is not equivalent lineage. Keep equipment-class, segment, material and period scope in filters/group keys. If the groupBy limit is exceeded, split queries while retaining the intended scope instead of dropping a necessary dimension. Reconcile scoped totals and never label an unfiltered total as one class or segment.";
export const AGENT_OUTCOME_PROMPT_RULE =
  "Follow the host-pinned brief.outcome when present. For answer, inspect the current workspace with read-only tools, call run.request_finish, and answer the question. To review, update or create a reusable Skill from a saved tree, use answer and call skill.open_review before finishing. The user reviews and saves separately. Building or editing the tree using a Skill does not require this control. For structural_model, confirm the business relationships needed by the formulas, validate the dependencies, keep unmeasured inputs unknown, and report what needs measuring from the finish receipt. For calculated_baseline, resolve missing inputs and verify a finite baseline. Never change the requested outcome or claim a calculated result from a structural receipt.";

export const CHECKPOINT_FINISH_ORDER_PROMPT_RULE =
  `Use the completion criteria for brief.outcome. For an implicit full build or a calculated_baseline, finish after the tree is built and vdt.calculate has produced a finite rootValue. Call run.request_finish when the requested work is complete, never as an opening move. Use final only after a successful run.request_finish receipt. Copy the exact receipt ID into the finishReceiptId field of the required final response. Keep internal IDs out of all user-facing text. Check dimensions before finish. Preserve the requested root unit. When a count multiplies a per-entity measurement, encode the entity denominator in its unit. For a total over one reporting period, express elapsed duration in time units. Use a per-period denominator only for a rate. Keep shared measurements in one input. ${AGENT_HIERARCHY_PROMPT_RULE} ${AGENT_CONTEXT_GROUP_PROMPT_RULE} ${AGENT_FILE_SCOPE_PROMPT_RULE}`;

/** Legal checkpoint-turn action.type values. Alias names such as tool_call are
 * parser-tolerated but must not be emitted. */
export const CHECKPOINT_ACTION_TYPE_PROMPT_RULE =
  `action.type must be exactly one of: action_batch, user.ask, or final. Never invent names such as tool_call or tool_calls. ${CHECKPOINT_ACTION_BATCH_CONTRACT_PROMPT_RULE} Use user.ask only for 1-5 questions. ${CHECKPOINT_FINISH_ORDER_PROMPT_RULE} For the final checkpoint set assistantMessage to null. The action object must contain exactly type, messageId, finishReceiptId and text. Set action.type to final and action.finishReceiptId to the exact receipt ID. Put the user-facing report in action.text. Preserve the original top-level protocolVersion. Never add action.protocol.`;

/** Shared across legacy decisions, Model Agent, and every checkpoint-session CLI. */
export const AGENT_RESEARCH_UNCONFIGURED_PROMPT_RULE =
  "If research.search_web returns RESEARCH_PROVIDER_NOT_CONFIGURED or RESEARCH_DISABLED_BY_USER, do not retry that tool. Call user.ask for the missing process details, or write assumed numbers with valueStatus default_assumption and an explicit assumption note.";

export const AGENT_RESEARCH_PROVIDER_FAILED_PROMPT_RULE =
  "If research.search_web returns RESEARCH_PROVIDER_AUTH_FAILED, RESEARCH_PROVIDER_FAILED, or RESEARCH_PROVIDER_BAD_RESPONSE, do not retry that tool. Those failures are terminal for research this run. Call user.ask, or write assumed numbers with valueStatus default_assumption and an explicit assumption note.";

const FINISH_VALUE_PROMPT_RULE =
  "For an explicit calculated_baseline or an implicit full build, run.request_finish rejects any vdt.calculate missing_value error and requires a finite rootValue. Write this run's user answers onto leaf inputs before calling it. Do not finish with unpopulated leaves for a requested numerical baseline. An assumed leaf must use valueStatus default_assumption and an explicit assumption note — never user_provided_value or researched provenance. A leaf sourced from native web search uses the same default_assumption status with valueSource.sourceTier native_web_search. When the request builds a VDT or requires a derived root: " + DERIVED_ROOT_PROMPT_RULE;

export const AGENT_FINISH_MISSING_VALUE_PROMPT_RULE = FINISH_VALUE_PROMPT_RULE + " " + AGENT_OUTCOME_PROMPT_RULE;

export const AGENT_DECISION_FINISH_VALUE_PROMPT_RULE = FINISH_VALUE_PROMPT_RULE
  .replace("run.request_finish", "A finish decision").replace("before calling it", "before returning it");

export const CHECKPOINT_RESPONSE_ENVELOPE_PROMPT_RULE =
  "Return exactly one bare JSON object. No markdown fences, no language tags, and no prose before or after the object.";
