import type { VdtAgentRunSnapshot } from "./agent-client";
import { z } from "zod";
import { fileSuggestionSchema } from "./agent-file-branch";

const safeId = z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
const scope = z.object({ projectId: safeId, vdtId: safeId, revisionId: safeId.nullable().optional() }).strict();
const nodeId = z.string().min(1).max(160);

export const editorHandoffSchema = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("skill_review"), instructionId: z.string().min(1).max(256),
    selectionRevision: z.number().int().positive().nullable(), createNew: z.boolean() }),
  scope.extend({ action: z.literal("suggested_kpis"), nodeId }),
  scope.extend({ action: z.literal("file_import"), nodeId: nodeId.optional(), suggestion: fileSuggestionSchema.optional() }),
  scope.extend({ action: z.literal("vdt_export") }),
  scope.extend({ action: z.literal("project_workspace") })
]);

export type EditorHandoff = z.infer<typeof editorHandoffSchema>;

export const editorHandoffInstructions: Record<EditorHandoff["action"], string> = {
  skill_review: "Review this request against the tree, then choose which changes to save in the Skill library.",
  suggested_kpis: "Review the suggestions for this KPI, then select a layer and choose Apply.",
  file_import: "Choose a source, review its mapping, then apply the staged preview in the editor.",
  vdt_export: "Choose JSON or Markdown to start the download.",
  project_workspace: "Open the project workspace, then choose the workspace action you want."
};

export type SkillReviewHandoff = Extract<EditorHandoff, { action: "skill_review" }>;

/** Recover the original instruction from this run, never a model paraphrase,
 * an inline action argument, or another turn in a reopened conversation. */
export function skillReviewInstruction(run: Pick<VdtAgentRunSnapshot, "runId" | "chatMessages">, offer: SkillReviewHandoff) {
  return run.chatMessages?.find(message => message.id === offer.instructionId && message.runId === run.runId
    && message.role === "user" && message.kind === "instruction")?.text;
}
