import { randomUUID } from "node:crypto";
import type { AnalyzeRawDatasetInput } from "@vdt-studio/data-harness";
import { kpiCanonicalJson, type VdtProject } from "@vdt-studio/vdt-core";
import { branchBasis, isExistingFileBranch, type BranchSnapshot } from "@/lib/file-branch-review";
import { runtimeCasFromState, workspaceDraftBase } from "@/lib/vdt-storage-client";
import { openVdtStorageDatabase } from "../vdt/storage-database";
import { checkAnalysisCancellation, DataApiError, readDiscoveryRun, withDiscoveryPublication, type DataOwner } from "./store";
import { describeBranch, detachedBranch } from "./file-branch-plan";

export function staleBranch(): never {
  throw new DataApiError("The tree, file or mapping changed. Reopen the file and compare the branch again.", 409, "FILE_BRANCH_STALE");
}

export function currentBranchBase(owner: DataOwner) {
  const db = openVdtStorageDatabase(process.cwd());
  try {
    const head = db.getVdtRevisionHead(owner.vdtId);
    const runtime = db.getProjectRuntimeState(owner.projectId);
    if (!head?.activeRevisionId || head.pendingRevisionId || head.projectId !== owner.projectId || runtime?.writeState !== "enabled") staleBranch();
    return workspaceDraftBase(head, runtimeCasFromState(runtime));
  } finally { db.close(); }
}

/** All slow source reads happen before this guard. Compare and publish under one
 * run lock so a new mapping cannot supersede a review between its check and CAS. */
export function publishCurrentBranchReview<T>(snapshot: BranchSnapshot, owner: DataOwner | undefined,
  signal: AbortSignal, publish: () => Promise<T> | T) {
  const question = snapshot.fileBranch;
  if (!owner || !question) staleBranch();
  return withDiscoveryPublication(snapshot.runId, owner, async () => {
    const latest: BranchSnapshot | undefined = await readDiscoveryRun(snapshot.runId, owner);
    if (latest?.fileBranch?.id !== question.id || latest.datasetId !== snapshot.datasetId || latest.status === "cancelled"
      || kpiCanonicalJson(currentBranchBase(owner)) !== kpiCanonicalJson(question.base)) staleBranch();
    checkAnalysisCancellation(signal);
    return publish();
  });
}

export function beginBranchReview(project: VdtProject, owner: DataOwner | undefined,
  context: AnalyzeRawDatasetInput["entryContext"], previous?: BranchSnapshot, submitted?: VdtProject) {
  const target = context?.targetNodeId;
  if (!target || context?.purpose !== "incoming_kpis" || !isExistingFileBranch(project, target)) return;
  if (!owner) staleBranch();
  const base = currentBranchBase(owner);
  if (previous && (previous.status === "cancelled" || !previous.fileBranch || !submitted || branchBasis(submitted) !== branchBasis(project)
    || kpiCanonicalJson(previous.fileBranch.base) !== kpiCanonicalJson(base))) staleBranch();
  return {
    detached: detachedBranch(project, target),
    finish(snapshot: BranchSnapshot) {
      if (kpiCanonicalJson(currentBranchBase(owner)) !== kpiCanonicalJson(base)) staleBranch();
      // Never expose an ordinary, independently applicable patch for an occupied target.
      delete snapshot.changeSetPreview;
      if (!snapshot.incomingKpi) return;
      snapshot.fileBranch = { ...describeBranch(project, snapshot), base, id: randomUUID() };
    }
  };
}
