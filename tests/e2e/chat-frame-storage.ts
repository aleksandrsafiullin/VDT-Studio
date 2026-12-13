import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { VdtProject } from "../../packages/vdt-core/src/index";
import { openVdtDatabase, type VdtDatabase } from "../../packages/vdt-storage/src/index";
import { createStorageWriteActor } from "../../apps/web/app/api/vdt/storage-write-adapter";

/** One independent SQLite profile per frame benchmark. The caller owns the parent directory. */
export async function createFrameStorage(ownerDirectory: string, initial: VdtProject) {
  const owner = resolve(ownerDirectory);
  const dataDir = await mkdtemp(join(owner, "chat-frame-"));
  const projectId = "frame_project_" + initial.graph.nodes.length;
  const vdtId = "frame_vdt_" + initial.graph.nodes.length;
  const actor = createStorageWriteActor(projectId, { env: { VDT_APP_MODE: "development_web" } });
  let db: VdtDatabase | undefined;

  async function close() {
    db?.close();
    db = undefined;
    await rm(dataDir, { recursive: true, force: true });
  }

  function metadata() {
    if (!db) throw new Error("Frame storage is closed.");
    const head = db.getVdtRevisionHead(vdtId);
    const state = db.getProjectRuntimeState(projectId);
    if (!head?.activeRevisionId || !head.activeContentIdentity || head.pendingRevisionId || !state) {
      throw new Error("Expected a committed frame revision.");
    }
    const runtime = { runtimeGeneration: state.runtimeGeneration, generationVersion: state.generationVersion };
    const expectedRevision = {
      expectedActiveRevisionId: head.activeRevisionId, expectedActiveContentIdentity: head.activeContentIdentity,
      expectedCommitGeneration: head.commitGeneration,
      expectedRuntimeGeneration: runtime.runtimeGeneration, expectedGenerationVersion: runtime.generationVersion
    };
    return {
      workspace: { projectId, vdtId, expectedRevision },
      workspaceRevision: { head, runtime }
    };
  }

  function current() {
    const context = metadata();
    const revision = db?.getVdtRevision(context.workspace.expectedRevision.expectedActiveRevisionId);
    if (!db || revision?.vdtId !== vdtId) throw new Error("Frame revision is missing.");
    return { project: db.readVdtRevision(revision), ...context };
  }

  try {
    db = openVdtDatabase(owner, { dataDir });
    db.createProject({ id: projectId, name: initial.name });
    const state = db.getProjectRuntimeState(projectId);
    const root = initial.graph.nodes.find(node => node.id === initial.rootNodeId);
    if (state?.runtimeGeneration !== "v1" || !root) throw new Error("Expected a V1 fixture with a root KPI.");
    db.createVdtWithInitialSnapshot({
      actor, project: initial,
      command: {
        schemaVersion: "create_vdt_with_initial_snapshot.v1", projectId, idempotencyKey: randomUUID(),
        expectedRuntimeGeneration: state.runtimeGeneration, expectedGenerationVersion: state.generationVersion,
        vdt: { requestedVdtId: vdtId, name: initial.name, rootKpi: root.name, unit: root.unit ?? null,
          timePeriod: null, status: "draft", metadata: null },
        revisionIntent: { source: "user", summary: "Frame baseline", validation: null, calculation: null }
      }
    });
    return {
      current, close,
      async save(edited: VdtProject) {
        if (!db || edited.id !== initial.id) throw new Error("No matching open frame project.");
        db.commitVdtRevision({
          actor, projectId, vdtId, project: edited,
          command: {
            schemaVersion: "revision_commit.v2", ...metadata().workspace.expectedRevision,
            idempotencyKey: randomUUID(),
            intent: { source: "agent", summary: "Frame edit", validation: null, calculation: null }
          }
        });
        return current();
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}
