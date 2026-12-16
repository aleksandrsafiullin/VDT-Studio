import { z } from "zod";
import { LocalSkillRepository, SkillLibraryError } from "@vdt-studio/storage";
import { assertLocalSkillAccess, getVdtSkill, readSkillBody, setVdtSkill, skillErrorResponse } from "../service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const ids = { projectId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/), vdtId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/) };
export async function GET(request: Request) {
  try {
    assertLocalSkillAccess();
    const query = Object.fromEntries(new URL(request.url).searchParams), input = z.object({ ...ids, rootKpi: z.string().trim().min(1).max(160).optional() }).parse(query);
    try {
      const { pin, selection } = await getVdtSkill(input.projectId, input.vdtId, input.rootKpi);
      const { raw, ...skill } = pin; void raw;
      return Response.json({ ok: true, skill, selection }, { headers: { "cache-control": "no-store" } });
    } catch (error) {
      if (!(error instanceof SkillLibraryError) || !["SKILL_NOT_FOUND", "SKILL_VERSION_CHANGED"].includes(error.code)) throw error;
      const selection = new LocalSkillRepository().getSelection(input.projectId, input.vdtId);
      // Preserve the unavailable identity and revision for explicit recovery.
      // Showing a different version here would misrepresent what the VDT used.
      return Response.json({ ok: true, skill: null, selection: selection ?? undefined, needsReselection: true,
        message: selection
          ? `The selected skill ${selection.skillId} v${selection.version} is unavailable or changed. Choose a current skill to continue.`
          : "Choose a skill from your folder. The default skill is no longer in the library."
      }, { headers: { "cache-control": "no-store" } });
    }
  } catch (error) { return skillErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    const input = z.object({ ...ids, skillId: z.string().min(1).max(160), version: z.number().int().positive().optional(), expectedRevision: z.number().int().min(0) }).strict().parse(await readSkillBody(request));
    const { pin, selection } = await setVdtSkill(input);
    const { raw, ...skill } = pin; void raw;
    return Response.json({ ok: true, skill, selection });
  } catch (error) { return skillErrorResponse(error); }
}
