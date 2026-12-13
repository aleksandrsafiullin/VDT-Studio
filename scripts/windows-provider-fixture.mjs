// Offline, deterministic counterparts to the two launch protocols. This
// file is staged only by Windows validation and is never a provider adapter.
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const prompt = "Set North Volume to 101, East Volume to 202 and West Volume to 303. Recalculate.";
const proposed = "vdt.propose_input_values";
const batch = "vdt.update_input_values_batch";
const session = "fixture-session";
const emit = frame => process.stdout.write(JSON.stringify(frame) + "\n");

export function reply(raw, agent) {
  const { protocolVersion, request, action, delta } = JSON.parse(raw);
  if (protocolVersion !== "vdt-checkpoint-turn-v1") throw Error("Expected a checkpoint.");
  const call = (toolName, args) => JSON.stringify({
    protocolVersion, assistantMessage: "I will check the three volume changes.",
    action: { type: "action_batch", batch: { calls: [{ toolName, externalCallId: "fixture-" + toolName.replaceAll(".", "-"),
      ...(agent === "codex" ? { argsJson: JSON.stringify(args) } : { args }) }] } }
  });
  if (request === prompt && action?.batch?.calls?.[0]?.toolName === proposed) return call(proposed, { report: [101, 202, 303] });
  // A standard Windows account can lack symlink rights. Exercise the normal
  // cold transport in that case, with the same grounded edits and finish.
  if (delta?.type === "initial_context" && raw.includes(prompt)) {
    return call("run.propose_outcome", { outcome: "calculated_baseline", evidenceQuote: prompt, confirmSkillMethod: false, artifact: null });
  }
  const result = delta?.results?.[0];
  if (result?.toolName === "run.propose_outcome" && result.resultCode === "OK") {
    return call(batch, { values: [
      ["north", 101, "Set North Volume to 101"], ["east", 202, "East Volume to 202"], ["west", 303, "West Volume to 303"]
    ].map(([nodeId, value, note]) => ({ nodeId, value, note, provenance: "user_provided_value" })) });
  }
  if (result?.toolName === batch && result.resultCode === "OK") return call("run.request_finish", {});
  const finishReceiptId = result?.payload?.receiptId ?? result?.payload?.output?.receiptId;
  if (result?.toolName === "run.request_finish" && result.resultCode === "FINISH_VERIFIED" && finishReceiptId) {
    return JSON.stringify({ protocolVersion, assistantMessage: null, action: { type: "final", messageId: "fixture-final",
      text: "The verified volume is 646.", finishReceiptId } });
  }
  throw Error("No scripted reply.");
}

function claude(frame) {
  if (frame.type === "control_request") {
    const response = frame.request_id === "vdt-claude-models"
      ? { models: [{ value: "haiku", resolvedModel: "claude-haiku-5-5" }] } : {};
    return emit({ type: "control_response", response: { request_id: frame.request_id, subtype: "success", response } });
  }
  emit({ type: "system", subtype: "init", session_id: session, cwd: process.cwd(), tools: [] });
  emit({ type: "result", session_id: session, subtype: "success", is_error: false, result: reply(frame.message.content, "claude") });
}

function codex({ method, id, params }) {
  if (method === "initialize") return emit({ id, result: { codexHome: process.env.CODEX_HOME } });
  if (method === "initialized") return;
  if (method === "thread/start") {
    const thread = { id: session, ephemeral: false, environments: [] };
    emit({ id, result: { thread, cwd: process.cwd(), model: params.model ?? "gpt-5.4", modelProvider: "openai",
      approvalPolicy: "never", instructionSources: [], sandbox: { type: "readOnly", networkAccess: false } } });
    return emit({ method: "thread/started", params: { thread } });
  }
  if (method === "thread/unsubscribe") {
    emit({ id, result: { status: "unsubscribed" } });
    return emit({ method: "thread/closed", params: { threadId: session } });
  }
  if (method !== "turn/start" || params.threadId !== session) throw Error("Expected fixture thread.");
  const turn = { id: "fixture-turn", status: "inProgress", items: [] };
  emit({ id, result: { turn } });
  emit({ method: "turn/started", params: { threadId: session, turn } });
  const item = { type: "agentMessage", id: "fixture-message", text: reply(params.input[0].text, "codex") };
  emit({ method: "item/completed", params: { threadId: session, turnId: turn.id, item } });
  emit({ method: "turn/completed", params: { threadId: session, turn: { ...turn, status: "completed", items: [item] } } });
}

async function run(agent, mode) {
  if (agent === "claude" && mode === "status") return emit({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" });
  if (agent === "codex" && mode === "status") return console.log("Logged in using ChatGPT");
  if (agent === "codex" && mode === "models") return emit({ models: [{ slug: "gpt-5.4" }] });
  if (agent === "codex" && mode === "exec") {
    let raw = "";
    for await (const chunk of process.stdin) raw += chunk;
    emit({ type: "thread.started", thread_id: session });
    emit({ type: "turn.started" });
    emit({ type: "item.completed", item: { type: "agent_message", id: "fixture-message", text: reply(raw, agent) } });
    return emit({ type: "turn.completed" });
  }
  if (!(agent === "claude" && mode === "stream" || agent === "codex" && mode === "app-server")) throw Error("Unexpected mode.");
  for await (const line of createInterface({ input: process.stdin })) {
    (agent === "claude" ? claude : codex)(JSON.parse(line));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run(process.argv[2], process.argv[3]).catch(() => process.exit(4));
}
