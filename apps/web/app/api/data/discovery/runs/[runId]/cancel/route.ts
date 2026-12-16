import type { BranchSnapshot } from "@/lib/file-branch-review";
import { readJsonObject } from "@/app/api/vdt/storage-response";
import { dataApiErrorResponse, readDataOwner, requireLocalFileRequest } from "../../../../request-context";
import { readDiscoveryRun, requireDataId, saveDiscoveryRun } from "../../../../store";
import { publishCurrentBranchReview, staleBranch } from "../../../../file-branch-review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Only an explicit refusal revokes this question. Hiding the panel has no effect on disk. */
export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    requireLocalFileRequest(request);
    const runId = requireDataId((await params).runId, "runId");
    const body = await readJsonObject(request);
    const owner = readDataOwner(body)!;
    const snapshot: BranchSnapshot | undefined = await readDiscoveryRun(runId, owner);
    const reviewId = snapshot?.fileBranch?.id;
    if (!snapshot || !reviewId || reviewId !== body.reviewId) staleBranch();
    if (snapshot.status !== "cancelled") {
      if (snapshot.status !== "waiting_review") staleBranch();
      await publishCurrentBranchReview(snapshot, owner, request.signal, () => {
        const updatedAt = new Date().toISOString();
        return saveDiscoveryRun({
          ...snapshot, updatedAt, status: "cancelled", phase: "completed",
          events: [...snapshot.events, { id: `event_${snapshot.events.length + 1}`, phase: "completed",
            message: "User cancelled the branch comparison. No tree revision was created.", createdAt: updatedAt }]
        }, owner);
      });
    }
    return Response.json({ ok: true, reviewId, status: "cancelled" });
  } catch (error) { return dataApiErrorResponse(error); }
}
