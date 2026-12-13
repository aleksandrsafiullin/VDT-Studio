import { presentConversation } from "../conversation-context";
import { agentRuntime, jsonError } from "../runtime";
import { compactSupervisorAwareSnapshot } from "../supervisor-runtime";

export async function GET(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    const { runId } = await params;
    if (!agentRuntime.store.has(runId)) {
      return jsonError("Agent run was not found.", 404, "RUN_NOT_FOUND");
    }
    const stored = agentRuntime.store.getSnapshot(runId);
    // This projection already falls back to the ordinary public snapshot
    // when the single durable authority read finds no Supervisor binding.
    const snapshot = await compactSupervisorAwareSnapshot(stored);
    return Response.json({ ok: true, snapshot: presentConversation(snapshot) });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : "Agent run could not be loaded.",
      500,
      "AGENT_RUN_LOAD_FAILED"
    );
  }
}
