import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_EXECUTION_SETTINGS } from "@/lib/execution-mode-catalog";
import { prepareAppleNativeAgentBinding } from "@/lib/apple-native-client";
import { ExecutionModeSettings } from "./execution-mode-settings";
import { useVdtStudioStore } from "./vdt-store";

const fixture = vi.hoisted(() => ({
  snapshot: undefined as ReturnType<typeof import("./vdt-store").useVdtStudioStore.getInitialState> | undefined
}));

vi.mock("./vdt-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./vdt-store")>();
  // SSR reads an initial snapshot; setState only changes the client snapshot.
  function useFixtureStore<T>(selector: (state: ReturnType<typeof actual.useVdtStudioStore.getInitialState>) => T): T {
    return selector(fixture.snapshot ?? actual.useVdtStudioStore.getInitialState());
  }
  return { ...actual, useVdtStudioStore: Object.assign(useFixtureStore, actual.useVdtStudioStore) };
});

afterEach(() => {
  fixture.snapshot = undefined;
  vi.unstubAllEnvs();
});

describe("execution mode tabs", () => {
  it("shows only the verified local Apple model, locale and budget and replaces stale details with recovery", async () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "desktop");
    const settings = { ...DEFAULT_EXECUTION_SETTINGS, analyticalSourceChoice: "apple_manual" as const };
    const base = { bindingId: "apple_native_fixture", backendId: "apple_foundation_models", modelId: "SystemLanguageModel.default",
      executionProfile: "model_agent" as const, engineId: "model_agent", engineAdapterId: "apple-native-guided-v1" };
    const identity = { osBuild: "test build", locale: "en-US", contextSize: 8192,
      variant: { id: "coreAdvanced3" as const, displayName: "AFM 3 Core Advanced" } };
    fixture.snapshot = { ...useVdtStudioStore.getInitialState(), executionSettings: settings,
      appleFirstLaunch: { status: "ready", firstLaunchDefaultEnabled: false },
      appleNativePreview: { settings, binding: { ...base, appleIdentity: identity } } };
    const html = renderToStaticMarkup(<ExecutionModeSettings />);
    expect(html).toContain("AFM 3 Core Advanced · en-US · 8,192 tokens of context");
    expect(html).toContain("Check availability");
    fixture.snapshot.appleNativePreview = { settings, binding: { ...base,
      appleIdentity: { osBuild: "legacy build", locale: "en-US", contextSize: 4096 } } };
    expect(renderToStaticMarkup(<ExecutionModeSettings />)).toContain("Apple system model · en-US · 4,096 tokens of context");
    const check = vi.fn(async () => Response.json({ ok: false, code: "unsupported_locale" }, { status: 409 }));
    const error = await prepareAppleNativeAgentBinding("ru-RU", undefined, check).catch((failure: Error) => failure);
    if (!(error instanceof Error)) throw new Error("Unexpected Apple admission.");
    fixture.snapshot.appleFirstLaunch = { status: "unavailable", firstLaunchDefaultEnabled: false, message: error.message };
    const unavailable = renderToStaticMarkup(<ExecutionModeSettings />);
    expect(unavailable).toContain("does not support ru-RU. Choose another model");
    expect(unavailable).not.toContain("apple-model-identity");
    expect(unavailable).not.toContain("Run inference test");
    expect(check).toHaveBeenCalledOnce();
  });

  it("shows API keys only on hosted web", () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "hosted_web");
    const html = renderToStaticMarkup(<ExecutionModeSettings />);
    expect(html).toContain('data-testid="execution-mode-tab-byok"');
    expect(html).not.toContain('data-testid="execution-mode-tab-local-cli"');
    expect(html).not.toContain('data-testid="execution-mode-tab-local-models"');
    expect(html).not.toContain('data-testid="local-execution-options"');
  });

  it("requires an explicit switch before presenting API settings for an unavailable desktop connection", () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "hosted_web");
    fixture.snapshot = { ...useVdtStudioStore.getInitialState(),
      executionSettings: { ...DEFAULT_EXECUTION_SETTINGS, executionMode: "local_cli", selectedCliAgentId: "codex" } };
    const html = renderToStaticMarkup(<ExecutionModeSettings />);
    expect(html).toContain("Switch to API keys");
    expect(html).toContain("may incur charges");
    expect(html).not.toContain('data-testid="execution-mode-panel-byok"');
  });

  it("selects the Local models panel from the effective HTTP backend despite a saved CLI", () => {
    vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "development_web");
    fixture.snapshot = { ...useVdtStudioStore.getInitialState(), executionSettings: { ...DEFAULT_EXECUTION_SETTINGS, executionMode: "local_cli", localRunnerPresetId: "lm_studio_openai", runnerProviderId: "local_http_stub", selectedCliAgentId: "codex", localModel: "local-choice" } };
    const html = renderToStaticMarkup(<ExecutionModeSettings />);
    expect(html).toContain('data-testid="execution-mode-panel-local-models"');
    expect(html).not.toContain('data-testid="execution-mode-panel-local-cli"');
    expect(html).toContain("Local runtime · Offline configuration unverified");
    expect(html).not.toContain("Local AI");
    expect(html.match(/role="tab"/g)).toHaveLength(3);
  });
});
