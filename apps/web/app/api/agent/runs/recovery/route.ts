import { z } from "zod";
import { readBoundedText } from "@vdt-studio/ai-harness";
import { validStartHash } from "@/lib/agent-start-ticket";
import { hasSameLocalOrigin } from "@/lib/local-request-origin";
import { resolveTrustedStorageWriteMode } from "../../../vdt/storage-write-adapter";
import { presentConversation } from "../conversation-context";
import { createSqliteAgentRunPersistence, openAgentRunHistory, openAgentRunPersistenceDatabase } from "../persistence";
import { supervisorOwnerDeath } from "../supervisor-controller-owner";
import { compactSupervisorAwareSnapshot } from "../supervisor-runtime";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const startId = z.string().regex(/^start_[0-9a-f]{32}$/);
const scope = z.object({ projectId: id, vdtId: id, conversationId: id.optional(), runId: startId.optional() }).strict();
const headers = { "cache-control": "no-store" };
const failure = (status: number) => Response.json({ ok: false }, { status, headers });
const settled = new Set(["succeeded", "failed", "cancelled"]);

function inspectStart(database: ReturnType<typeof openAgentRunHistory>, query: z.infer<typeof scope>) {
  const { projectId, vdtId, conversationId, runId } = query;
  if (database.getVdt(vdtId)?.projectId !== projectId) return failure(404);
  if (conversationId) {
    const chat = database.getConversation(conversationId);
    if (chat?.projectId !== projectId || chat.vdtId !== vdtId) return failure(404);
  }
  if (!runId) {
    const starts = database.listStoredStarts(projectId, vdtId, conversationId).filter(row => startId.safeParse(row.runId).success);
    return Response.json({ ok: true, starts }, { headers });
  }
  const record = database.getAgentRunConversationScope(runId);
  if (record?.projectId !== projectId || record.vdtId !== vdtId || record.conversationId !== conversationId) return failure(404);
  const progress = database.getAgentRunProgress(runId);
  if (progress?.projectId !== projectId || progress.vdtId !== vdtId || progress.conversationId !== conversationId
    || !validStartHash(progress.internalState?.startRequestHash)) return failure(404);
  const fence = database.getAgentRunSupervisorFence(runId);
  if (!settled.has(progress.status) && (!fence || supervisorOwnerDeath(fence.ownerToken) !== "dead")) {
    return Response.json({ ok: true, readOnly: true, status: progress.status }, { headers });
  }
  // An unfenced legacy draft can replay writes when loaded. Only read an
  // editor's settled revision, or a fenced Supervisor projection.
  const raw = progress.internalState.snapshot as {
    runId?: string; status?: string;
    request?: { conversationId?: string; workspace?: { projectId?: string; vdtId?: string; expectedRevision?: unknown } };
  } | undefined;
  if (raw?.runId !== runId || raw.request?.conversationId !== conversationId
    || raw.request?.workspace?.projectId !== projectId || raw.request.workspace.vdtId !== vdtId) return failure(404);
  if (raw.status !== progress.status || (!fence && !raw.request.workspace.expectedRevision)) return failure(409);
  return { runId, fence, hash: progress.internalState.startRequestHash };
}

function lookupStart(query: z.infer<typeof scope>) {
  const history = openAgentRunHistory(process.cwd());
  try { return inspectStart(history, query); }
  finally { history.close(); }
}

/** Read only. A history entry is not a receipt and cannot transfer control of
 * a running agent from another window, even in the same project and chat. */
export async function POST(request: Request) {
  if (!resolveTrustedStorageWriteMode() || !hasSameLocalOrigin(request)
    || !request.headers.get("content-type")?.startsWith("application/json")) return failure(403);
  let query: z.infer<typeof scope>;
  try {
    const body = await readBoundedText(new Response(request.body), 1_024, "Command lookup", AbortSignal.timeout(4_000));
    query = scope.parse(JSON.parse(body));
    if (query.runId && !query.conversationId) return failure(400);
  } catch { return failure(400); }

  const { projectId, vdtId, conversationId } = query;
  let database;
  try {
    const selection = lookupStart(query);
    if (selection instanceof Response) return selection;
    // Only a confirmed selection may enter ordinary startup recovery. Check
    // identity and ownership again on that connection before loading a draft.
    database = openAgentRunPersistenceDatabase(process.cwd());
    const currentSelection = inspectStart(database, query);
    if (currentSelection instanceof Response) return currentSelection;
    if (currentSelection.hash !== selection.hash) return failure(409);
    const { runId, fence } = currentSelection;
    const stored = createSqliteAgentRunPersistence(database).getSnapshot(runId);
    if (stored?.runId !== runId || stored.request.conversationId !== conversationId
      || stored.request.workspace?.vdtId !== vdtId || stored.request.workspace.projectId !== projectId) return failure(404);
    const snapshot = await compactSupervisorAwareSnapshot(stored, database);
    if (!settled.has(snapshot.status)) {
      // An owner can change while the Supervisor projection is loading.
      const current = database.getAgentRunSupervisorFence(runId);
      if (snapshot.status !== "recovery_required" || !current || !fence || current.orphanTerminated
        || current.ownerToken !== fence.ownerToken || current.sessionEpoch !== fence.sessionEpoch
        || supervisorOwnerDeath(current.ownerToken) !== "dead") return failure(409);
    }
    return Response.json({ ok: true, snapshot: presentConversation(snapshot) }, { headers });
  } catch { return failure(503); }
  finally { database?.close(); }
}
