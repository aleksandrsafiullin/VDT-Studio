import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SpeechStatus } from "@vdt-studio/local-runner/speech-catalog";
import { useSpeechStore } from "./speech-store";

const bridge = vi.fn();
const modelId = "large-v3-turbo-q5_0";
const store = useSpeechStore.getState;
function status(state: SpeechStatus["installation"]["state"]): SpeechStatus {
  return {
    supported: true, engineReady: true, installedModels: state === "ready" ? [modelId] : [],
    recommendedModel: "small", installation: { state, modelId, downloadedBytes: 0, totalBytes: 574_041_195 }
  };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_VDT_APP_MODE", "desktop");
  vi.stubGlobal("__TAURI__", { core: { invoke: bridge } });
  vi.stubGlobal("localStorage", { setItem: vi.fn() });
  store().setModel(modelId);
});
afterEach(() => {
  store().setEnabled(false);
  useSpeechStore.setState(useSpeechStore.getInitialState());
  bridge.mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("enables the confirmed model only when verified, ignoring a stale pre-download status", async () => {
  let release!: (value: SpeechStatus) => void;
  bridge.mockReturnValueOnce(new Promise<SpeechStatus>(resolve => { release = resolve; }))
    .mockResolvedValueOnce(status("downloading")).mockResolvedValueOnce(status("verifying")).mockResolvedValueOnce(status("ready"));
  const stale = store().refresh();
  await store().install();
  release(status("idle"));
  await stale;
  expect(store()).toMatchObject({ modelId, stt: "off", status: { installation: { state: "downloading" } } });
  await store().refresh();
  expect(store().stt).toBe("off");
  await store().refresh();
  expect(store()).toMatchObject({ modelId, stt: "whisper_local" });
  expect(bridge.mock.calls.map(call => call[1].request.operation)).toEqual(["status", "install", "status", "status"]);
  expect(bridge).toHaveBeenCalledWith("speech_request", { request: { operation: "install", modelId, confirmed: true } });
});

it.each(["cancel", "decline", "change", "error"] as const)("does not enable dictation on a late response after %s", async action => {
  bridge.mockResolvedValueOnce(status("downloading"));
  await store().install();
  if (action === "cancel") {
    bridge.mockResolvedValueOnce(status("verifying"));
    await store().cancelInstall();
  } else if (action === "decline") store().setEnabled(false);
  else if (action === "change") store().setModel("small");
  else {
    bridge.mockResolvedValueOnce(status("error"));
    await store().refresh();
  }
  bridge.mockResolvedValueOnce(status("ready"));
  await store().refresh();
  expect(store().stt).toBe("off");
  expect(store().modelId).toBe(action === "change" ? "small" : modelId);
});
