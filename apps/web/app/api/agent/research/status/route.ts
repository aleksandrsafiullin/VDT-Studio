import { resolveAgentResearchStatusFromEnv } from "../../runs/session-research";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const runId = new URL(request.url).searchParams.get("runId");
  const status = runId === null
    ? resolveAgentResearchStatusFromEnv()
    : (await import("../../runs/supervisor-runtime")).activeResearchStatus(runId);
  return Response.json(status, { headers: { "cache-control": "no-store" } });
}
