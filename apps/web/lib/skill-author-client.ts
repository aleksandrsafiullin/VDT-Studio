import type { PublicAgentExecutionBindingSummary } from "./agent-client";
import { appleIsExpected, type AppleFirstLaunchStatus } from "./apple-first-launch";
import type { ExecutionSettings } from "./execution-mode-catalog";
import { resolveExecutionSettings } from "./execution-mode-resolver";
import { skillAuthorTimeoutMs } from "./skill-author-deadline";
import { getVdtSkillContext, readSkill, skillRequest, skillsChanged, type SkillDocument, type VdtSkillContext } from "./skills-client";
import { taskExecutionAssertion } from "./task-execution-expectation";

interface Preview {
  binding: PublicAgentExecutionBindingSummary;
  settings: ExecutionSettings;
}

export function captureSkillAuthorRequest(
  settings: ExecutionSettings, key: string, apple?: PublicAgentExecutionBindingSummary, launch?: AppleFirstLaunchStatus
) {
  const admission = apple?.admission;
  if (apple && (apple.backendId !== "apple_foundation_models" || admission?.mode !== "local"
    || admission.providerId !== apple.backendId || admission.modelId !== apple.modelId || !apple.appleIdentity?.locale)) {
    throw new Error("The selected Apple on-device model changed. Reconnect it before preparing the Skill.");
  }
  if (!apple && appleIsExpected(settings.analyticalSourceChoice, launch)) {
    throw new Error("The selected Apple on-device model is unavailable. Reconnect it before preparing the Skill.");
  }
  const execution = apple ? { providerId: apple.backendId, providerConfig: { bindingId: apple.bindingId } } : resolveExecutionSettings(settings);
  const expectedExecution = admission ? {
    mode: admission.mode, profileVersion: admission.profileVersion, providerId: admission.providerId,
    modelId: admission.modelId, modelRevision: admission.modelRevision
  } : undefined;
  const preparation = { key, providerId: execution.providerId, startedAt: Date.now(), timeoutMs: skillAuthorTimeoutMs(execution.providerId) };
  return {
    execution, preparation, expectedExecution,
    requestProvider: {
      providerId: execution.providerId, providerConfig: execution.providerConfig ?? {},
      ...(expectedExecution ? { expectedExecution } : taskExecutionAssertion(execution.providerId, execution.providerConfig))
    }
  };
}

export function captureCurrentSkillAuthorRequest(
  state: { executionSettings: ExecutionSettings; appleNativePreview?: Preview | undefined; appleFirstLaunch?: AppleFirstLaunchStatus | undefined },
  key: string
) {
  const { executionSettings, appleNativePreview, appleFirstLaunch } = state;
  const binding = appleNativePreview?.settings === executionSettings ? appleNativePreview.binding : undefined;
  return captureSkillAuthorRequest(executionSettings, key, binding, appleFirstLaunch);
}

export function skillContextIdentity(context: VdtSkillContext | undefined): string {
  return JSON.stringify([context?.skill?.id ?? null, context?.skill?.version ?? null,
    context?.skill?.contentHash ?? null, context?.selection?.revision ?? null, Boolean(context?.needsReselection)]);
}

export async function revalidateSkillWorkflowContext(input: {
  projectId: string; vdtId: string; rootKpi: string;
  context: VdtSkillContext | undefined; stillCurrent: () => boolean;
}): Promise<VdtSkillContext> {
  const fresh = await getVdtSkillContext(input.projectId, input.vdtId, input.rootKpi);
  if (!input.stillCurrent()) throw new Error("The tree changed. Prepare the draft again from the current Context.");
  if (skillContextIdentity(fresh) !== skillContextIdentity(input.context)) {
    skillsChanged();
    throw new Error("The selected skill changed. Context is refreshing; prepare the draft again after it updates.");
  }
  return fresh;
}

const universalSkillId = "generic.logical_kpi_decomposition";

export function canReviewSelectedSkill(context?: VdtSkillContext): boolean {
  return Boolean(context?.selection && context.skill && context.skill.id !== universalSkillId && !context.needsReselection);
}

export function skillReviewMode(context?: VdtSkillContext, createNew = false): "create" | "update" {
  return !createNew && canReviewSelectedSkill(context) ? "update" : "create";
}

export interface SkillPublication {
  skill: SkillDocument;
  rootPath: string;
}

export function publishedSkillPath({ skill, rootPath }: SkillPublication) {
  if (!skill.filePath || !rootPath) return skill.filePath ?? rootPath;
  const separator = rootPath.includes("\\") ? "\\" : "/";
  return [rootPath.replace(/[\\/]+$/, ""), ...skill.filePath.split(/[\\/]/)].join(separator);
}

/** A successful publication grants no selection authority. Recheck both the
 * original tree selection and the exact, immutable published version before
 * the separate user-initiated switch. The server enforces expectedRevision. */
export async function applyPublishedSkill(input: Parameters<typeof revalidateSkillWorkflowContext>[0] & {
  skill: SkillDocument; signal: AbortSignal;
}) {
  const { projectId, vdtId, signal, skill } = input;
  const original = await revalidateSkillWorkflowContext(input);
  const { skill: saved } = await readSkill(skill.id, skill.version);
  if (!input.stillCurrent() || saved.id !== skill.id || saved.version !== skill.version || saved.contentHash !== skill.contentHash) {
    throw new Error("The tree or saved version changed. Review the library before selecting a version.");
  }
  const result = await skillRequest<VdtSkillContext>("/api/skills/selection", {
    projectId, vdtId, skillId: skill.id, version: skill.version, expectedRevision: original.selection?.revision ?? 0
  }, signal);
  if (result.selection?.skillId !== skill.id || result.selection.version !== skill.version || result.selection.contentHash !== skill.contentHash) {
    throw new Error("Could not confirm the selected version. Check Context before retrying.");
  }
  return result;
}
