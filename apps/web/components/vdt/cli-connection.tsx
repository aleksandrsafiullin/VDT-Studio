"use client";

import { useEffect } from "react";
import { createAgentClient } from "@/lib/agent-client";
import { hasLocalAiUi } from "@/lib/app-mode";
import { connectCliConnection } from "@/lib/cli-connection";
import { useCliConnectionCheck } from "@/lib/cli-connection-state";
import { createCliChatWarmup, selectedWarmBinding } from "./cli-chat-warmup";
import { selectedCliScanStatus, useVdtStudioStore } from "./vdt-store";

export function CliConnection() {
  useEffect(() => {
    if (!hasLocalAiUi()) return;
    let connection: ReturnType<typeof connectCliConnection> | undefined;
    const warmup = createCliChatWarmup();
    let suspended = false;
    function updateWarmup() {
      const check = useCliConnectionCheck.getState();
      if (!check.checking) warmup.select(selectedWarmBinding(useVdtStudioStore.getState(), check));
    }
    function start() {
      if (suspended) return;
      connection?.dispose();
      warmup.select(null);
      connection = connectCliConnection({
        getSnapshot: () => {
          const state = useVdtStudioStore.getState();
          const status = selectedCliScanStatus(state);
          return {
            settings: state.executionSettings,
            detections: state.cliDetectionAgents,
            detectionError: status.detectionError,
            scanning: status.isScanning,
            testing: Boolean(state.executionSettings.selectedCliAgentId && state.isTestingCliByAgent[state.executionSettings.selectedCliAgentId]),
            removedAgentIds: state.removedCliAgentIds,
            vdtId: state.workspace.activeVdtId
          };
        },
        subscribe: (listener) => useVdtStudioStore.subscribe((state, previous) => {
          listener();
          // Apple preview can override chat without changing the saved CLI.
          if (state.appleNativePreview !== previous.appleNativePreview || state.appleFirstLaunch !== previous.appleFirstLaunch
            || (previous.appleNativePreview && state.executionSettings !== previous.executionSettings)) updateWarmup();
        }),
        rescan: (agentId) => useVdtStudioStore.getState().rescanClis(agentId),
        getBindings: () => createAgentClient().getExecutionBindings({
          includePackagedCursor: useVdtStudioStore.getState().executionSettings.selectedCliAgentId === "cursor-agent",
          signal: AbortSignal.timeout(/Windows/.test(navigator.userAgent) ? 110_000 : 20_000)
        }),
        publish: (check) => {
          useCliConnectionCheck.setState({ ...check, catalog: check.bindings ?? useCliConnectionCheck.getState().catalog }, true);
          updateWarmup();
        },
        isVisible: () => document.visibilityState !== "hidden"
      });
    }
    // The saved category, provider and model must hydrate before discovery.
    const stopHydration = useVdtStudioStore.persist.onFinishHydration(start);
    if (useVdtStudioStore.persist.hasHydrated()) start();
    const refresh = () => connection?.refresh();
    const visibilityChanged = () => connection?.visibilityChanged();
    const suspend = () => {
      suspended = true;
      connection?.dispose();
      connection = undefined;
      warmup.release();
    };
    const resume = (event: PageTransitionEvent) => {
      if (!event.persisted || !suspended) return;
      suspended = false;
      if (useVdtStudioStore.persist.hasHydrated()) start();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      stopHydration();
      suspend();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, []);
  return null;
}
