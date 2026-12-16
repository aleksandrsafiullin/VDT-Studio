import { inspectSource } from "../../../file-inspection";
import { dataApiErrorResponse } from "../../../request-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ datasetId: string }> }) {
  try {
    const result = await inspectSource(request, (await params).datasetId);
    return Response.json({ ok: true, ...result }, { headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  } catch (error) { return dataApiErrorResponse(error); }
}
