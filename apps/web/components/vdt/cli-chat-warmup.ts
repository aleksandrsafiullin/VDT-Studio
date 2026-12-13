import { resolveExecutionBindingId } from "@/lib/agent-start-resolver";
import { appleIsExpected } from "@/lib/apple-first-launch";
import { cliConnectionKey, type CliConnectionCheck } from "@/lib/cli-connection";
import { resolveExecutionSettings } from "@/lib/execution-mode-resolver";
import type { VdtStudioState } from "./vdt-store";

// Only the current authenticated check can supply a binding. The model picker's
// retained catalog can outlive sign-out, a failed scan or a provider change.
export function selectedWarmBinding(
  { executionSettings: settings, appleFirstLaunch, appleNativePreview }: Pick<VdtStudioState,
    "executionSettings" | "appleFirstLaunch" | "appleNativePreview">,
  check: CliConnectionCheck
): string | null {
  if (!check.key || !check.bindings || check.key !== cliConnectionKey(settings)
    || (settings.selectedCliAgentId !== "claude" && settings.selectedCliAgentId !== "codex")
    || appleNativePreview?.settings === settings || appleIsExpected(settings.analyticalSourceChoice, appleFirstLaunch)
    || (settings.cliModelSelection?.source === "custom" && !settings.cliModelSelection.customModel?.trim())) return null;
  const execution = resolveExecutionSettings(settings);
  return resolveExecutionBindingId(check.bindings, settings, execution.providerId, execution.providerConfig);
}

/** Coalesce picker changes and order posts so a slow request cannot overwrite
 * a newer selection. Chat readiness and Send never wait for this queue. */
export function createCliChatWarmup() {
  let target: string | null = null;
  let sent: string | null = null;
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function send() {
    if (pending || timer !== undefined || target === sent) return;
    const controller = new AbortController();
    pending = controller;
    sent = target;
    try {
      await fetch("/api/agent/bindings/warm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bindingId: sent }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)]),
        keepalive: sent === null
      });
    } catch {
      // Optional optimization. A cold start still uses normal chat admission.
    } finally {
      if (pending === controller) {
        pending = undefined;
        if (target !== sent) void send();
      }
    }
  }

  return {
    select(bindingId: string | null) {
      if (target === bindingId) return;
      clearTimeout(timer);
      target = bindingId;
      timer = setTimeout(() => { timer = undefined; void send(); }, 200);
    },
    release() {
      clearTimeout(timer);
      timer = undefined;
      target = null;
      if (sent === null) return;
      // The page can freeze before a pending POST settles.
      pending?.abort();
      pending = undefined;
      void send();
    }
  };
}
