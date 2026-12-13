import { z } from "zod";
import { readBoundedText } from "@vdt-studio/ai-harness";
import { resolveTrustedStorageWriteMode } from "@/app/api/vdt/storage-write-adapter";
import { hasSameLocalOrigin } from "@/lib/local-request-origin";
import { isCliSessionCanaryEnabled, selectWarmCliBinding } from "../../runs/runtime";

const selection = z.object({
  bindingId: z.string().regex(/^(?:codex|claude)_session_canary(?:_model_[0-9a-f]{64})?$/u).nullable()
}).strict();

export async function POST(request: Request) {
  const respond = (status: number) => Response.json({ ok: status === 200 }, {
    status, headers: { "cache-control": "no-store" }
  });
  if (!isCliSessionCanaryEnabled() || !resolveTrustedStorageWriteMode() || !hasSameLocalOrigin(request)) {
    return respond(403);
  }
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return respond(415);
  }
  let input: z.infer<typeof selection>;
  try {
    const body = await readBoundedText(new Response(request.body), 512, "CLI selection", AbortSignal.timeout(5_000));
    input = selection.parse(JSON.parse(body));
  } catch {
    return respond(400);
  }
  if (request.signal.aborted) return respond(409);
  try {
    return respond(await selectWarmCliBinding(input.bindingId) ? 200 : 409);
  } catch {
    // A speculative start must neither expose provider errors nor block a chat.
    return respond(409);
  }
}
