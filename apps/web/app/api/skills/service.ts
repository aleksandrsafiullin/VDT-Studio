import { LocalSkillRepository, SkillLibraryError, type ProjectRecord, type VdtDatabase } from "@vdt-studio/storage";
import type { VdtProject } from "@vdt-studio/vdt-core";
import { pinAvailableSkill, resolveVdtSkill, UNIVERSAL_SKILL_ID } from "@vdt-studio/vdt-agent";
import { aiRouteGuardStatus, readAiRouteBody } from "@/lib/ai-route-body";
import { openVdtStorageDatabase } from "../vdt/storage-database";
import { resolveTrustedStorageWriteMode } from "../vdt/storage-write-adapter";

export function assertLocalSkillAccess() {
  if (!resolveTrustedStorageWriteMode()) throw new SkillLibraryError("LOCAL_SKILLS_ONLY", "Skills are available in the local application.");
}

export async function readSkillBody(request: Request) {
  assertLocalSkillAccess();
  // Next can reconstruct request.url with localhost while the browser used
  // 127.0.0.1. Only the validated direct local Host may reconcile that origin.
  return JSON.parse((await readAiRouteBody(request, 512 * 1024, { allowLocalHostReconstruction: true })).text) as unknown;
}

export function skillErrorResponse(error: unknown): Response {
  const code = error instanceof SkillLibraryError ? error.code : (error as { code?: string })?.code ?? "INVALID_SKILL";
  const status = aiRouteGuardStatus(error) ?? (code === "LOCAL_SKILLS_ONLY" ? 403 : code === "SKILL_NOT_FOUND" || code === "VDT_NOT_FOUND" ? 404 : code === "SKILL_CONFLICT" ? 409
    : code === "SKILL_COMMITTED_WITH_ERROR" || code === "SKILL_SAVE_UNCONFIRMED" ? 503 : 400);
  return Response.json({ ok: false, error: { code, message: error instanceof Error ? error.message : "Skill operation failed." } }, { status });
}

function requireVdtScope(database: VdtDatabase, projectId: string, vdtId: string) {
  const vdt = database.getVdt(vdtId);
  const project = database.getProject(projectId);
  if (!vdt || vdt.projectId !== projectId || !project) throw new SkillLibraryError("VDT_NOT_FOUND", "VDT was not found in this project.");
  return { project, vdt };
}

export function requireStoredVdtScope(projectId: string, vdtId: string) {
  const database = openVdtStorageDatabase(process.cwd());
  try { return requireVdtScope(database, projectId, vdtId); }
  finally { database.close(); }
}

export function requireVdt(projectId: string, vdtId: string) {
  return requireStoredVdtScope(projectId, vdtId).vdt;
}

export function preliminarySkillContext(project: Pick<ProjectRecord, "industry" | "description">, model?: Pick<VdtProject, "industry" | "businessContext">) {
  return project.industry?.trim() || model?.industry?.trim() || model?.businessContext?.trim() || project.description?.trim() || "";
}

export async function getVdtSkill(projectId: string, vdtId: string, rootKpi?: string) {
  const database = openVdtStorageDatabase(process.cwd());
  try {
    const { project, vdt } = requireVdtScope(database, projectId, vdtId);
    const root = rootKpi ?? vdt.rootKpi ?? vdt.name;
    const repository = new LocalSkillRepository();
    let model: VdtProject | undefined;
    if (!project.industry?.trim() && vdt.activeRevisionId) {
      // Suggested KPI revalidates the selection frequently. Skip snapshot I/O
      // for explicit and unchanged universal pins, which need no scope check.
      const current = repository.getSelection(projectId, vdtId);
      if (!current || (current.source === "auto" && (current.rootKpi !== root || current.skillId !== UNIVERSAL_SKILL_ID))) {
        const revision = database.getVdtRevision(vdt.activeRevisionId);
        if (revision?.vdtId === vdtId) model = database.readVdtRevision(revision);
      }
    }
    return resolveVdtSkill({ projectId, vdtId, rootKpi: root, context: preliminarySkillContext(project, model) }, repository);
  } finally { database.close(); }
}

export async function setVdtSkill(input: { projectId: string; vdtId: string; skillId: string; version?: number | undefined; expectedRevision: number }) {
  const vdt = requireVdt(input.projectId, input.vdtId);
  const pin = await pinAvailableSkill(input.skillId, "user", "Selected by you in Context.", input.version);
  const selection = new LocalSkillRepository().select(input.projectId, input.vdtId, { skillId: pin.id, version: pin.version,
    contentHash: pin.contentHash, source: pin.source, reason: pin.reason, rootKpi: vdt.rootKpi ?? vdt.name }, input.expectedRevision);
  return { pin, selection };
}
