import { openVdtStorageDatabase } from "../vdt/storage-database";
import { readProject } from "./request-context";
import { DataApiError, type DataOwner } from "./store";

/** Read only the saved head of the requested workspace tree. Neither a graph
 * ID nor a revision ID supplied by a browser can select a different VDT. */
export function readProofRevision(owner: DataOwner, expectedRevisionId?: string) {
  const database = openVdtStorageDatabase(process.cwd());
  try {
    const vdt = database.getVdt(owner.vdtId);
    const head = database.getVdtRevisionHead(owner.vdtId);
    if (vdt?.projectId !== owner.projectId || head?.projectId !== owner.projectId) {
      throw new DataApiError("This tree does not belong to this project.", 404, "DATA_OWNER_MISMATCH");
    }
    if (expectedRevisionId && expectedRevisionId !== head.activeRevisionId) {
      throw new DataApiError("The saved tree has changed. Reload the file to review the latest calculation.", 409, "DATA_REVISION_CHANGED");
    }
    const revision = head.activeRevisionId && database.getVdtRevision(head.activeRevisionId);
    if (!revision || revision.vdtId !== owner.vdtId) {
      throw new DataApiError("Save the tree before reviewing its calculations.", 409, "DATA_PROJECT_CONTEXT_MISSING");
    }
    return {
      name: vdt.name,
      revisionId: revision.id,
      revisionNo: revision.revisionNo,
      createdAt: revision.createdAt,
      project: readProject(database.readVdtRevision(revision), owner)
    };
  } finally {
    database.close();
  }
}
