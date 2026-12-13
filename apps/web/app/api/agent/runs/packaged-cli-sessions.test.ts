import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalCliExecutionBindingDefinition } from "./execution-bindings";
import { cliSessionModelBindingId } from "./cli-session-model-binding";
import { cliShutdownKey, packagedCliHostEnabled } from "./packaged-cli-sessions";
import { confirmPackagedLogin, discoverPackagedCli } from "./packaged-cli-discovery";

vi.mock("./packaged-cli-discovery", () => ({
  confirmPackagedLogin: vi.fn(),
  discoverPackagedCli: vi.fn()
}));

const hostKey = Symbol.for("vdt-studio.packaged-web-host.v1");
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const originalArch = Object.getOwnPropertyDescriptor(process, "arch")!;

function nativeHost(platform: string, arch: string) {
  const descriptor = Object.getOwnPropertyDescriptor;
  vi.spyOn(Object, "getOwnPropertyDescriptor").mockImplementation((target, key) =>
    target === globalThis && key === hostKey ? { value: true, configurable: false, writable: false } : descriptor(target, key));
  Object.defineProperty(process, "platform", { value: platform });
  Object.defineProperty(process, "arch", { value: arch });
}

beforeEach(() => { vi.stubEnv("VDT_LOCAL_MODEL_AGENT_ENABLED", "false"); });

afterEach(() => {
  Object.defineProperty(process, "platform", originalPlatform);
  Object.defineProperty(process, "arch", originalArch);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.resetAllMocks();
  for (const key of [hostKey, cliShutdownKey, "__vdtAgentRuntime", "__vdtAgentExecutionBindingRegistry",
    "__vdtExternalAgentEngines", "__vdtPackagedCliSessions", "__vdtWarmCliPool", "__vdtPackagedCursorConnection"]) {
    Reflect.deleteProperty(globalThis, key);
  }
});

describe("packaged subscription authority", { timeout: 45_000 }, () => {
  it("blocks production flags, mutable host markers and unsupported platforms", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VDT_APP_MODE", "desktop");
    vi.stubEnv("VDT_CLI_SESSION_CANARY_ENABLED", "true");
    vi.stubEnv("VDT_CURSOR_SESSION_CANARY_ENABLED", "true");
    expect(packagedCliHostEnabled()).toBe(false);
    Object.defineProperty(globalThis, hostKey, { value: true, configurable: true });
    expect(packagedCliHostEnabled()).toBe(false);
    const runtime = await import("./runtime");
    await runtime.ensureServerManagedExecutionBindings();
    expect(discoverPackagedCli).not.toHaveBeenCalled();
    expect(runtime.cliWarmEnabled()).toBe(false);
    nativeHost("linux", "x64");
    expect(packagedCliHostEnabled()).toBe(false);
  });

  it.each([["darwin", "arm64"], ["win32", "x64"]])("requires a production runtime and trusted storage on %s", (platform, arch) => {
    nativeHost(platform, arch);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VDT_APP_MODE", "desktop");
    expect(packagedCliHostEnabled()).toBe(true);
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    expect(packagedCliHostEnabled()).toBe(false);
    vi.stubEnv("NEXT_PHASE", undefined);
    vi.stubEnv("VDT_APP_MODE", "development_web");
    expect(packagedCliHostEnabled()).toBe(false);
    vi.stubEnv("VDT_APP_MODE", "hosted_web");
    expect(packagedCliHostEnabled()).toBe(false);
    vi.stubEnv("VDT_APP_MODE", "desktop");
    vi.stubEnv("NODE_ENV", "development");
    expect(packagedCliHostEnabled()).toBe(false);
  });

  it("pins both catalogs without granting hard qualification, rechecks login and suspends revoked models", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VDT_APP_MODE", "desktop");
    vi.stubEnv("VDT_CODEX_SESSION_MODEL", "ambient-override");
    vi.stubEnv("OPENAI_API_KEY", "fixture-ignored");
    vi.stubEnv("ANTHROPIC_API_KEY", "fixture-ignored");
    vi.stubEnv("CODEX_HOME", "fixture-ignored");
    // Use the real process file solely for the launcher's metadata. Never spawn it.
    const discovery = vi.mocked(discoverPackagedCli);
    let version = "0.177.1", model = "model-a";
    discovery.mockImplementation(async slug => ({
      executable: process.execPath,
      version: slug === "codex" ? version : "2.1.323",
      models: [{ id: model, reasoningEfforts: ["low", "ultra"] }, { id: "--bad" }]
    }));
    nativeHost("darwin", "arm64");
    const runtime = await import("./runtime");
    expect(runtime.cliWarmEnabled()).toBe(true);
    expect(runtime.isCliSessionCanaryEnabled()).toBe(false);
    await Promise.all([runtime.ensureServerManagedExecutionBindings(), runtime.ensureServerManagedExecutionBindings()]);
    expect(discovery.mock.calls).toEqual([["codex"], ["claude"]]);
    const registry = runtime.agentExecutionBindingRegistry;
    expect(registry.summaries().filter(binding => binding.executionProfile === "external_cli_agent")).toHaveLength(6);
    const ids = [runtime.CODEX_SESSION_EXECUTION_BINDING_ID, runtime.CLAUDE_SESSION_EXECUTION_BINDING_ID];
    for (const id of ids) {
      const binding = registry.resolve(id) as ExternalCliExecutionBindingDefinition;
      expect(binding.modelId).toBe("auto");
      expect(binding.capability).toMatchObject({ toolIsolation: "unverified", qualification: { status: "unverified" } });
      expect(runtime.admitsCliSession(binding)).toBe(true);
      expect(runtime.admitsCliSession({ ...binding, modelId: "forged-model" })).toBe(false);
      expect(runtime.admitsCliSession({ ...binding, capability: { ...binding.capability, backendId: "cursor_subscription" } })).toBe(false);
      const option = cliSessionModelBindingId(id, model, "low");
      expect(registry.resolve(option).modelId).toBe(model);
      expect(runtime.externalAgentEngineForBinding(option)).toBeDefined();
      expect(registry.has(cliSessionModelBindingId(id, model, "ultra"))).toBe(false);
      const engine = runtime.externalAgentEngineForBinding(option)!;
      const profile = Reflect.get(globalThis, "__vdtWarmCliProfiles").get(engine);
      expect(profile.credentials().some(({ value }: { value: string }) => value === "fixture-ignored")).toBe(false);
    }
    const codex = ids[0]!, claude = ids[1]!;
    expect(() => runtime.resolveAgentStartRequest({ mode: "generate_vdt", providerId: "local_runner",
      providerConfig: { backendId: "codex_subscription" }, input: { prompt: "Build" } })).toThrow("authenticated session");
    vi.mocked(confirmPackagedLogin).mockResolvedValue(false);
    expect(await runtime.selectWarmCliBinding(codex)).toBe(false);
    expect(() => registry.resolve(codex)).toThrow("qualification");
    expect(registry.resolve(claude)).toBeDefined();
    model = "model-b";
    await runtime.ensureServerManagedExecutionBindings(codex);
    expect(() => registry.resolve(cliSessionModelBindingId(codex, "model-a"))).toThrow("qualification");
    expect(registry.resolve(cliSessionModelBindingId(codex, model))).toMatchObject({ modelId: model });
    expect(await runtime.confirmAgentSubscription(registry.resolve(codex) as ExternalCliExecutionBindingDefinition)).toBe(false);
    version = "0.178.0";
    await runtime.ensureServerManagedExecutionBindings(codex);
    expect(() => registry.resolve(codex)).toThrow("qualification");
    await Reflect.get(globalThis, cliShutdownKey)();
    expect(() => registry.resolve(claude)).toThrow("qualification");
  });
});
