"use client";

import { useId, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { ByokGateway, ByokProtocol } from "@/lib/execution-mode-catalog";
import { appleIsExpected } from "@/lib/apple-first-launch";
import { hasLocalAiUi, resolveVdtAppMode } from "@/lib/app-mode";
import { resolveExecutionCategory, type ExecutionCategory } from "@/lib/execution-category";
import { LocalCliSettings, LocalExecutionOptions } from "./local-cli-settings";
import { LocalModelSettings } from "./local-model-settings";
import { ByokSettings } from "./byok-settings";
import { SmartKpiSettings } from "./smart-kpi-settings";
import { useVdtStudioStore } from "./vdt-store";
import styles from "./settings-modal.module.css";

const PROTOCOL_LABELS: Record<ByokProtocol, string> = {
  anthropic: "Anthropic", openai: "OpenAI", azure: "Azure OpenAI", gemini: "Google Gemini"
};
const GATEWAY_LABELS: Record<ByokGateway, string> = {
  none: "Direct", ollama: "Ollama Cloud", senseaudio: "SenseAudio", aihubmix: "AIHubMix"
};
const TABS: readonly { id: ExecutionCategory; key: string; label: string }[] = [
  { id: "cli_subscriptions", key: "local-cli", label: "CLI" },
  { id: "local_models", key: "local-models", label: "Local models" },
  { id: "byok", key: "byok", label: "API keys" }
];

export function ExecutionModeSettings() {
  const panelId = useId();
  const executionSettings = useVdtStudioStore((state) => state.executionSettings);
  const appleFirstLaunch = useVdtStudioStore(state => state.appleFirstLaunch);
  const appleExpected = appleIsExpected(executionSettings.analyticalSourceChoice, appleFirstLaunch);
  const setExecutionCategory = useVdtStudioStore((state) => state.setExecutionCategory);
  const appMode = resolveVdtAppMode();
  const localExecutionAvailable = hasLocalAiUi(appMode);
  const tabs = localExecutionAvailable ? TABS : TABS.filter((tab) => tab.id === "byok");
  const activeTab = localExecutionAvailable ? appleExpected ? "local_models" : resolveExecutionCategory(executionSettings) : "byok";
  const selectedTab = tabs.find((tab) => tab.id === activeTab)!;
  const statusLine = appleExpected && localExecutionAvailable
    ? "Local · Apple on-device" : activeTab === "byok"
    ? `API keys · ${PROTOCOL_LABELS[executionSettings.byokProtocol ?? "openai"]} · ${GATEWAY_LABELS[executionSettings.byokGateway ?? "none"]}`
    : activeTab === "cli_subscriptions" ? "CLI subscriptions · Provider account" : "Local runtime · Offline configuration unverified";

  if (!localExecutionAvailable && (appleExpected || executionSettings.executionMode !== "byok")) {
    return <div className="space-y-3 text-sm">
      <p data-testid="hosted-web-local-ai-note">Your selected connection needs VDT Studio Desktop. You can keep editing the tree here.</p>
      <p>Using an API key sends chat context to your provider and may incur charges.</p>
      <button type="button" className="font-medium underline" onClick={() => setExecutionCategory("byok")}>Switch to API keys</button>
    </div>;
  }

  function handleTabKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    const index = tabs.findIndex((tab) => tab.id === activeTab);
    let nextIndex: number;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    const next = tabs[nextIndex]!;
    setExecutionCategory(next.id);
    requestAnimationFrame(() => document.getElementById(`${panelId}-${next.key}-tab`)?.focus());
  }

  return (
    <div className="space-y-5">
      <div className={styles.executionHeader}>
        <div className={styles.tabs} role="tablist" aria-label="Execution mode">
          {tabs.map((tab) => (
            <button key={tab.id} id={`${panelId}-${tab.key}-tab`} type="button" role="tab"
              aria-selected={activeTab === tab.id} aria-controls={`${panelId}-${tab.key}-panel`} tabIndex={activeTab === tab.id ? 0 : -1}
              data-testid={`execution-mode-tab-${tab.key}`}
              className={styles.tab}
              onClick={() => setExecutionCategory(tab.id)} onKeyDown={handleTabKeyDown}>{tab.label}</button>
          ))}
        </div>
        <p className={styles.modeStatus}>{statusLine}</p>
      </div>
      <div id={`${panelId}-${selectedTab.key}-panel`} role="tabpanel" aria-labelledby={`${panelId}-${selectedTab.key}-tab`} data-testid={`execution-mode-panel-${selectedTab.key}`}>
        {activeTab === "cli_subscriptions" ? <LocalCliSettings /> : activeTab === "local_models" ? <LocalModelSettings /> : (
          <>
            {!localExecutionAvailable ? <div data-testid="hosted-web-local-ai-note" className="mb-4 rounded-lg border border-line bg-slate-50 px-4 py-3 text-sm leading-5 text-slate-700">CLI subscriptions and local model servers are available in VDT Studio Desktop.</div> : null}
            <ByokSettings />
          </>
        )}
      </div>
      {activeTab !== "byok" ? <LocalExecutionOptions /> : null}
      <SmartKpiSettings />
    </div>
  );
}
