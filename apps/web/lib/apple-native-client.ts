import { z } from "zod";
import type { PublicAgentExecutionBindingSummary } from "./agent-client";
import { appleContextSizeSchema, appleVariantSchema, readAppleLaunchBinding, type AppleLaunchAvailability } from "./apple-first-launch";

function appleRecovery(code: string | undefined, locale: string): string | undefined {
  switch (code) {
    case "unsupported_locale":
      return `The Apple model does not support ${locale}. Choose another model or use a supported system language.`;
    case "apple_intelligence_disabled":
      return "Turn on Apple Intelligence in System Settings, then check availability again or choose another model.";
    case "model_not_ready":
      return "Apple Intelligence is still preparing the model. Try again later or choose another model.";
    case "unsupported_variant":
    case "unsupported_context":
    case "token_api_unavailable":
      return "This version of VDT Studio cannot verify the Apple model or its context window. Update the app or choose another model.";
    case "stale_identity":
      return "The Apple model identity changed. Check availability again before retrying.";
    case "unsupported_os":
    case "unsupported_sdk":
    case "device_not_eligible":
    case "helper_identity":
    case "helper_protocol":
    case "helper_exit":
      return "Apple inference is unavailable in this app or on this Mac. Check the installed preview build or choose another model.";
  }
}

export async function readAppleLaunchAvailability(signal?: AbortSignal): Promise<AppleLaunchAvailability> {
  const response = await fetch("/api/agent/bindings/apple", {
    cache: "no-store",
    ...(signal ? { signal } : {})
  });
  if (!response.ok) throw new Error("Apple model availability could not be checked. Try again or choose another model.");
  const result = await response.json() as Partial<AppleLaunchAvailability>;
  return { enabled: result.enabled === true, firstLaunchDefaultEnabled: result.enabled === true && result.firstLaunchDefaultEnabled === true };
}

export async function prepareAppleNativeAgentBinding(locale: string, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<PublicAgentExecutionBindingSummary> {
  const response = await fetcher("/api/agent/bindings/apple", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ locale }),
    ...(signal ? { signal } : {})
  });
  const result = await response.json() as { ok?: boolean; binding?: PublicAgentExecutionBindingSummary; code?: string; error?: string };
  const binding = result.binding;
  if (!response.ok || !result.ok || !binding) {
    throw new Error(appleRecovery(result.code, locale) ?? result.error ?? "Apple on-device model preview could not be verified.");
  }
  return readAppleLaunchBinding(binding, locale);
}

const appleDiagnosticReceiptSchema = z.object({
  ok: z.literal(true),
  providerId: z.literal("apple_foundation_models"),
  bindingId: z.string(),
  locale: z.string(),
  identity: z.object({
    model: z.literal("SystemLanguageModel.default"),
    variant: appleVariantSchema.optional(),
    osBuild: z.string().min(1),
    profile: z.literal("vdt-native-guided-v1"),
    modelRevision: z.null()
  }).strict(),
  result: z.object({ value: z.literal(2_000), unit: z.literal("USD") }).strict(),
  context: z.object({
    inputTokens: z.number().int().positive(),
    contextSize: appleContextSizeSchema,
    reservedOutputTokens: z.literal(128)
  }).strict().refine(context => context.inputTokens + context.reservedOutputTokens <= context.contextSize)
}).strict();

export type AppleDiagnosticReceipt = z.infer<typeof appleDiagnosticReceiptSchema>;

export async function runAppleInferenceDiagnostic(
  binding: PublicAgentExecutionBindingSummary,
  locale: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<AppleDiagnosticReceipt> {
  const { admission } = readAppleLaunchBinding(binding, locale);
  if (!admission) throw new Error("The desktop could not verify the Apple binding. Reopen VDT Studio and retry.");
  const { mode, profileVersion, providerId, modelId, modelRevision } = admission;
  const expectedExecution = { mode, profileVersion, providerId, modelId, modelRevision };
  const response = await fetcher("/api/agent/bindings/apple/diagnostic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bindingId: binding.bindingId, locale, expectedExecution }),
    cache: "no-store",
    signal
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const failure = z.object({ ok: z.literal(false), code: z.string() }).safeParse(result);
    const recovery = appleRecovery(failure.data?.code, locale);
    if (recovery) throw new Error(recovery);
    switch (failure.data?.code) {
      case "timeout":
        throw new Error("The Apple inference test timed out. Try again.");
      case "busy":
      case "rate_limited":
        throw new Error("The Apple model is busy. Wait for the current work to finish, then retry.");
      case "cancelled":
        throw new Error("The Apple inference test was cancelled.");
      case "invalid_output":
        throw new Error("The Apple model did not return the expected result. Retry the test or choose another model.");
      default:
        throw new Error("The Apple inference test could not be completed. Retry the test or choose another model.");
    }
  }
  const receipt = appleDiagnosticReceiptSchema.safeParse(result);
  if (!receipt.success || receipt.data.bindingId !== binding.bindingId || receipt.data.locale !== locale
    || receipt.data.identity.model !== binding.modelId || receipt.data.identity.osBuild !== binding.appleIdentity?.osBuild
    || receipt.data.identity.variant?.id !== binding.appleIdentity?.variant?.id
    || receipt.data.identity.variant?.displayName !== binding.appleIdentity?.variant?.displayName
    || receipt.data.context.contextSize !== binding.appleIdentity?.contextSize
    || receipt.data.identity.modelRevision !== binding.admission?.modelRevision) {
    throw new Error("The desktop could not verify the Apple inference result. Reopen VDT Studio and retry.");
  }
  return receipt.data;
}
