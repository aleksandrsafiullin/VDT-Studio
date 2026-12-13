import { z } from "zod";
import type { PublicAgentExecutionBindingSummary } from "./agent-client";

export const appleVariantSchema = z.object({
  id: z.enum(["core3", "coreAdvanced3"]),
  displayName: z.string().regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .()+-]{0,95}$/u)
}).strict();

export const appleContextSizeSchema = z.union([z.literal(4_096), z.literal(8_192)]);

export interface AppleBindingIdentity {
  readonly osBuild: string;
  readonly locale: string;
  /** Older previews returned only the OS build and locale. */
  readonly contextSize?: number;
  readonly variant?: z.infer<typeof appleVariantSchema>;
}

export type AnalyticalSourceChoice = "untouched" | "manual" | "apple_default" | "apple_manual";

export interface AppleLaunchAvailability {
  enabled: boolean;
  firstLaunchDefaultEnabled: boolean;
}

export type AppleFirstLaunchStatus =
  | { status: "checking"; firstLaunchDefaultEnabled: boolean; selectManually?: boolean }
  | { status: "ready"; firstLaunchDefaultEnabled: boolean }
  | { status: "unavailable"; firstLaunchDefaultEnabled: boolean; message: string }
  | { status: "inactive"; firstLaunchDefaultEnabled: false };

export function isAppleAnalyticalChoice(choice: AnalyticalSourceChoice | undefined): boolean {
  return choice === "apple_default" || choice === "apple_manual";
}

/** Older records cannot distinguish a deliberate default-looking choice from
 * a generated one. Preserve their recorded connection on upgrade. */
export function restoreAnalyticalSourceChoice(value: unknown, hasPriorConnection: boolean): AnalyticalSourceChoice {
  if (value === "untouched" || value === "manual" || value === "apple_default" || value === "apple_manual") return value;
  return hasPriorConnection ? "manual" : "untouched";
}

export function shouldCheckAppleDefault(choice: AnalyticalSourceChoice | undefined, availability: AppleLaunchAvailability): boolean {
  return availability.enabled && (choice === "apple_manual" || (choice !== "manual" && availability.firstLaunchDefaultEnabled));
}

export function appleIsExpected(choice: AnalyticalSourceChoice | undefined, status?: AppleFirstLaunchStatus): boolean {
  return isAppleAnalyticalChoice(choice) || (choice === "untouched" && status?.firstLaunchDefaultEnabled === true);
}

export function readAppleLaunchBinding(binding: PublicAgentExecutionBindingSummary, locale: string): PublicAgentExecutionBindingSummary {
  const admission = binding.admission;
  const identity = binding.appleIdentity;
  if (binding.backendId !== "apple_foundation_models" || binding.executionProfile !== "model_agent"
    || admission?.mode !== "local" || admission.providerId !== binding.backendId
    || admission.modelId !== binding.modelId || admission.profileVersion !== 1
    || identity?.locale !== locale || !identity.osBuild
    || (identity.contextSize !== undefined && (binding.modelId !== "SystemLanguageModel.default"
      || admission.modelRevision !== null || !appleContextSizeSchema.safeParse(identity.contextSize).success))
    || (identity.variant !== undefined && (!identity.contextSize || !appleVariantSchema.safeParse(identity.variant).success))) {
    throw new Error("The desktop could not verify the Apple model for the current language. Choose a model or check Apple availability again.");
  }
  return binding;
}

export function appleRecoveryMessage(status?: AppleFirstLaunchStatus): string {
  if (status?.status === "unavailable") return status.message;
  return "Apple on-device analytics is waiting for a verified model connection. Check Apple availability or choose another model.";
}

export function appleUnavailability(availability: AppleLaunchAvailability, choice: AnalyticalSourceChoice): string {
  return availability.enabled && choice === "apple_default" && !availability.firstLaunchDefaultEnabled
    ? "The Apple analytical default is disabled in this release. Choose Apple explicitly when available or select another model."
    : "Apple on-device analytics is unavailable in this installation. Use a supported Mac preview build or choose another model.";
}
