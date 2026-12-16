import { z } from "zod";
import { reanalyzeDiscoveryWithUserEdits, validateDiscoveryApply } from "@vdt-studio/data-harness";
import { kpiCanonicalJson } from "@vdt-studio/vdt-core";
import { VdtStorageError } from "@vdt-studio/storage";
import type { BranchSnapshot } from "@/lib/file-branch-review";
import { openVdtStorageDatabase } from "@/app/api/vdt/storage-database";
import { buildStoredProjectSummary, readJsonObject } from "@/app/api/vdt/storage-response";
import { createStorageWriteActor, storageWriteErrorResponse } from "@/app/api/vdt/storage-write-adapter";
import { dataApiErrorResponse, readDataOwner, readProject, requireLocalFileRequest, reviewProject } from "../../../../request-context";
import { DataApiError, readDatasetFile, readDiscoveryRun, requireDataId, withRetainedDatasetForAnalysis } from "../../../../store";
import { beginBranchReview, publishCurrentBranchReview, staleBranch } from "../../../../file-branch-review";
import { checkFillOverlap, describeBranch, reconcileFileBranch } from "../../../../file-branch-plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const decisionSchema = z.object({
  reviewId: z.string().uuid(),
  action: z.enum(["replace", "zero", "fill"]),
  matches: z.record(z.string(), z.string()).optional()
}).strict();

/** A branch approval can only apply the current server-issued question. No submitted
 * graph patch or model-authored decision is accepted as the result of the import. */
export async function POST(request: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    requireLocalFileRequest(request);
    const runId = requireDataId((await params).runId, "runId");
    const body = await readJsonObject(request);
    const owner = readDataOwner(body)!;
    const decision = decisionSchema.safeParse(body.decision);
    if (!decision.success || (decision.data.action !== "fill" && decision.data.matches)) {
      throw new DataApiError("Choose replace, retain at zero or update selected values.", 422, "FILE_BRANCH_DECISION_REQUIRED");
    }
    const { action, matches = {}, reviewId } = decision.data;
    const snapshot: BranchSnapshot | undefined = await readDiscoveryRun(runId, owner);
    const review = snapshot?.fileBranch;
    if (!snapshot || snapshot.status === "cancelled" || !review || review.id !== reviewId || !body.base || kpiCanonicalJson(body.base) !== kpiCanonicalJson(review.base)) staleBranch();
    if (!snapshot.incomingKpi?.options.confirmed || snapshot.status !== "waiting_review"
      || snapshot.validationResults.some(item => item.status === "error")) {
      throw new DataApiError("Confirm the complete file mapping before choosing a branch action.", 422, "FILE_BRANCH_MAPPING_REQUIRED");
    }
    const current = readProject(body.project, owner);
    const initial = await reviewProject(snapshot, owner, current, true);
    const analysis = beginBranchReview(initial, owner, snapshot.entryContext, snapshot, current);
    if (!analysis) staleBranch();
    return await withRetainedDatasetForAnalysis(snapshot.datasetId, owner, request.signal, async file => {
      if (!file || file.metadata.contentHash !== snapshot.file.contentHash) staleBranch();
      const checked = await reanalyzeDiscoveryWithUserEdits({ datasetId: snapshot.datasetId, file: file.metadata, bytes: file.bytes,
        project: analysis.detached, signal: request.signal, entryContext: snapshot.entryContext }, snapshot, {});
      const error = validateDiscoveryApply(checked).find(item => item.status === "error");
      if (error) throw new DataApiError(error.message, 422, "FILE_BRANCH_MAPPING_REQUIRED");
      const { base, id, ...expected } = review;
      if (kpiCanonicalJson(describeBranch(initial, checked)) !== kpiCanonicalJson(expected)
        || kpiCanonicalJson(checked.incomingKpi) !== kpiCanonicalJson(snapshot.incomingKpi)) staleBranch();
      // Only presentation coordinates may differ between the original graph and the live editor.
      const project = readProject(JSON.parse(JSON.stringify(reconcileFileBranch(current, checked, review, action, matches))), owner);
      if (action === "fill") await checkFillOverlap(project, file, review, matches, request.signal);
      const retained = await readDatasetFile(snapshot.datasetId, owner, { signal: request.signal });
      if (retained?.metadata.contentHash !== snapshot.file.contentHash) staleBranch();
      return publishCurrentBranchReview(snapshot, owner, request.signal, () => {
        const db = openVdtStorageDatabase(process.cwd());
        try {
          const result = db.commitVdtRevision({
            projectId: owner.projectId, vdtId: owner.vdtId, actor: createStorageWriteActor(owner.projectId),
            command: { schemaVersion: "revision_commit.v2", idempotencyKey: `file-branch:${id}`,
              expectedActiveRevisionId: base.expectedHead.activeRevisionId,
              expectedActiveContentIdentity: base.expectedHead.activeContentIdentity,
              expectedCommitGeneration: base.expectedHead.commitGeneration,
              expectedRuntimeGeneration: base.expectedRuntime.runtimeGeneration,
              expectedGenerationVersion: base.expectedRuntime.generationVersion,
              intent: { source: "user", summary: `File import · ${action} · ${review.targetName}`, validation: null,
                calculation: { schemaVersion: "file_branch_result.v1", reviewId, action, datasetId: snapshot.datasetId,
                  contentHash: snapshot.file.contentHash, targetNodeId: review.targetNodeId } }
            }, project
          });
          const summary = buildStoredProjectSummary(db, db.getProject(owner.projectId)!);
          return Response.json({ ok: true, reviewId, action, project, summary, head: result.head, revision: result.revision }, { status: 201 });
        } finally { db.close(); }
      });
    });
  } catch (error) {
    if (error instanceof VdtStorageError) return storageWriteErrorResponse(error, "Could not save the approved branch.");
    return dataApiErrorResponse(error);
  }
}
