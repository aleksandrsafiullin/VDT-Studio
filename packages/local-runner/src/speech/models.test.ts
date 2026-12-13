import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { admitDictationSelection } from "./admission";
import { SPEECH_MODELS, speechModelSize } from "./catalog";
import { parseSpeechRequest, SpeechRuntime } from "./runtime";

const storage = vi.hoisted(() => ({ availableGiB: 20 }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:fs/promises")>(),
  statfs: async () => ({ bavail: storage.availableGiB * 1024 ** 2, bsize: 1024 })
}));
const directories: string[] = [];
async function fixture(fetcher: typeof fetch) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "vdt-whisper-models-"));
  directories.push(directory);
  return new SpeechRuntime({ platform: "win32", arch: "x64", directory, fetcher });
}
afterEach(async () => {
  storage.availableGiB = 20;
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

it.each(SPEECH_MODELS)("admits $id only with explicit download confirmation and a local route", ({ id }) => {
  const request = { operation: "install", modelId: id };
  expect(() => parseSpeechRequest(request)).toThrow(/Confirm/);
  expect(parseSpeechRequest({ ...request, confirmed: true })).toEqual({ ...request, confirmed: true });
  const admitted = admitDictationSelection({
    version: 1, analytics: { mode: "cli_subscription", providerId: "codex_subscription", modelId: null },
    scopeId: "project/tree", language: "ru", stt: { providerId: "whisper_local", modelId: id }, tts: null, realtime: null
  });
  expect(admitted.stt).toMatchObject({ modelId: id, boundary: "on_device", billing: "none", credential: { kind: "none" } });
});

it.each([[2, 16, "base"], [8, 4, "base"], [4, 8, "small"], [16, 32, "small"]] as const)(
  "recommends a model for %i workers and %i GiB without transmitting hardware details", async (threads, ram, expected) => {
    vi.spyOn(os, "availableParallelism").mockReturnValue(threads);
    vi.spyOn(os, "totalmem").mockReturnValue(ram * 1024 ** 3);
    const fetcher = vi.fn<typeof fetch>();
    const runtime = await fixture(fetcher);
    expect(await runtime.status()).toEqual({
      supported: true, installedModels: [], engineReady: false, recommendedModel: expected,
      installation: { state: "idle", downloadedBytes: 0, totalBytes: 0 }
    });
    expect(fetcher).not.toHaveBeenCalled();
  }
);

it("uses the selected model size for free space and checks it before downloading", async () => {
  storage.availableGiB = 4;
  const fetcher = vi.fn<typeof fetch>();
  const runtime = await fixture(fetcher);
  await expect(runtime.request({ operation: "install", modelId: "large-v3", confirmed: true })).rejects.toThrow(/Large v3 requires 6.1 GiB/);
  expect(fetcher).not.toHaveBeenCalled();
  expect(speechModelSize(3_095_033_483)).toBe("2.9 GiB");
  expect(speechModelSize(574_041_195)).toBe("548 MiB");
});

it.each(SPEECH_MODELS.filter(({ bytes }) => bytes > 500_000_000))(
  "requests the pinned $id weights, excludes installed engine bytes and discards a truncated response", async ({ id, bytes }) => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("short"));
    const runtime = await fixture(fetcher);
    const status = await runtime.status();
    vi.spyOn(runtime, "status").mockResolvedValueOnce({ ...status, engineReady: true });
    await runtime.request({ operation: "install", modelId: id, confirmed: true });
    await vi.waitFor(async () => expect((await runtime.status()).installation).toMatchObject({
      modelId: id, state: "error", totalBytes: bytes, error: expect.stringContaining("verification")
    }));
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(`https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-${id}.bin`);
    await vi.waitFor(async () => expect(await readdir(runtime.directory)).toEqual([]));
    expect((await runtime.status()).installedModels).toEqual([]);
  }
);
