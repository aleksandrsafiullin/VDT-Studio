import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pcmWave } from "./audio";
import { SpeechRuntime } from "./runtime";
import type { SpeechSessionAdmission } from "./catalog";
import { WhisperSession } from "./whisper-session";

const selection = {
  version: 1, analytics: { mode: "local", providerId: "local", modelId: "one" },
  scopeId: "project-a/tree-b", language: "ru",
  stt: { providerId: "whisper_local", modelId: "small" }, tts: null, realtime: null
};
const audioBase64 = Buffer.from(pcmWave(new Float32Array(16_000))).toString("base64");
let scratch: string | undefined;
let runtime: SpeechRuntime | undefined;
afterEach(async () => {
  await runtime?.shutdownCapture();
  runtime = undefined;
  vi.unstubAllEnvs();
  vi.useRealTimers();
  if (scratch) await rm(scratch, { recursive: true, force: true });
  scratch = undefined;
});

it("requires both private host settings and a fixed executable name", () => {
  vi.stubEnv("VDT_WHISPER_WORKER_PATH", path.resolve("other-helper"));
  vi.stubEnv("VDT_WHISPER_WORKER_SHA256", "a".repeat(64));
  expect(WhisperSession.open("/model", "ru")).toBeUndefined();
  vi.stubEnv("VDT_WHISPER_WORKER_SHA256", "");
  vi.stubEnv("VDT_WHISPER_WORKER_PATH", path.resolve("vdt-whisper-worker"));
  expect(WhisperSession.open("/model", "ru")).toBeUndefined();
});

// POSIX fixture emulates a compiled worker with deliberately split packets.
const fallback = `#!${process.execPath}
let size = 0;
process.stdin.on("data", bytes => size += bytes.length);
process.stdin.on("end", () => {
  process.stderr.write("read_audio_data: read " + size + " bytes from stdin\\n");
  process.stdout.write("Fallback");
});
`;
async function setup(mode = "normal") {
  const directory = scratch = await mkdtemp(path.join(os.tmpdir(), "vdt worker русский-"));
  const executable = path.join(directory, "vdt-whisper-worker");
  const marker = path.join(directory, "started");
  const source = `#!${process.execPath}
const { appendFileSync, writeFileSync } = require("node:fs");
const mode = ${JSON.stringify(mode)};
const [model, lang, backend] = process.argv.slice(2);
if (!["ru", "en"].includes(lang) || !model.endsWith("ggml-small.bin") || process.env.VDT_TEST_PRIVATE || process.env.GGML_BACKEND_PATH) process.exit(8);
appendFileSync("started", backend + " " + process.pid + "\\n");
if (mode === "broken") process.exit(4);
function send(id, bytes, text) {
  const body = Buffer.from(text);
  const frame = Buffer.alloc(12);
  frame.writeUInt32LE(id);
  frame.writeUInt32LE(bytes, 4);
  frame.writeUInt32LE(body.length, 8);
  process.stdout.write(frame.subarray(0, 5));
  setTimeout(() => process.stdout.write(Buffer.concat([frame.subarray(5), body])), 3);
}
let buffer = Buffer.alloc(0);
process.stdin.on("data", chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  if (buffer.length < 8 || buffer.length < 8 + buffer.readUInt32LE(4)) return;
  const id = buffer.readUInt32LE(0), size = buffer.readUInt32LE(4);
  if (buffer.toString("ascii", 8, 12) !== "RIFF") process.exit(9);
  if (lang === "en") {
    if (size !== 32044 || buffer.subarray(52).some(value => value !== 0)) process.exit(9);
    appendFileSync("probe", model + "\\n");
  }
  buffer = buffer.subarray(8 + size);
  writeFileSync("received", String(id));
  if (mode === "hang") return;
  if (mode === "metal-crash" && backend === "metal") process.exit(4);
  if (lang === "en") return send(id, size, "");
  send(mode === "stale" ? id + 1 : id, mode === "truncated" ? size - 1 : size,
       "[SILENCE] Сумма " + id + " " + backend);
});
if (mode !== "no-ready") send(0, 0, backend);
`;
  await writeFile(executable, source, { mode: 0o700 });
  vi.stubEnv("VDT_TEST_PRIVATE", "do-not-inherit");
  vi.stubEnv("GGML_BACKEND_PATH", "not-a-plugin");
  vi.stubEnv("VDT_WHISPER_WORKER_PATH", directory + "/Resources/../vdt-whisper-worker");
  vi.stubEnv("VDT_WHISPER_WORKER_SHA256", mode === "tampered" ? "a".repeat(64) : createHash("sha256").update(source).digest("hex"));
  const fetcher = vi.fn<typeof fetch>(async () => new Response("short"));
  const host = runtime = new SpeechRuntime({ directory, platform: "darwin", arch: "arm64", fetcher });
  // Pin the fixture CLI and model instead of installing third party assets.
  // Exercise the real file, digest and metadata checks for both engines.
  const cli = path.join(directory, "whisper-cpp-darwin-arm64");
  const model = path.join(directory, "ggml-small.bin");
  const files = host as unknown as { verifiedFile(file: string, digest: string, size?: number): Promise<boolean> };
  const verify = files.verifiedFile.bind(files);
  vi.spyOn(files, "verifiedFile").mockImplementation((file, digest, size) => {
    if (file === cli) return verify(file, createHash("sha256").update(fallback).digest("hex"));
    if (file === model) return verify(file, createHash("sha256").update("weights").digest("hex"), 7);
    return verify(file, digest, size);
  });
  return { host, cli, model, marker, directory, fetcher };
}
async function fixture(mode = "normal") {
  const { host, cli, marker, directory, model } = await setup(mode);
  await writeFile(model, "weights");
  if (mode === "tampered") await writeFile(cli, fallback, { mode: 0o700 });
  const session = await host.request({ operation: "open_session", selection }) as SpeechSessionAdmission;
  const request = (operation: string, extra = {}) => host.request({ operation, sessionId: session.sessionId, ...extra });
  const submit = async () => {
    const jobId = randomUUID();
    expect(await request("transcribe", { jobId, audioBase64 })).toEqual({ state: "processing" });
    return jobId;
  };
  const result = async () => {
    const jobId = await submit();
    return vi.waitUntil(async () => {
      const reply = await request("result", { jobId });
      return "state" in reply && reply.state !== "processing" ? reply : undefined;
    }, { timeout: 5000, interval: 15 });
  };
  const pid = async () => Number((await readFile(marker, "utf-8")).trim().split(" ").at(-1));
  return { host, result, request, submit, pid, marker, directory };
}

describe.skipIf(process.platform === "win32")("session-local Whisper", () => {
  const install = { operation: "install", modelId: "small", confirmed: true };
  it("recognizes a verified bundled engine and fetches only weights after consent", async () => {
    const { host, fetcher } = await setup();
    expect(await host.status()).toMatchObject({ engineReady: true, installedModels: [] });
    expect(fetcher).not.toHaveBeenCalled();
    await host.request(install);
    await vi.waitFor(async () => expect((await host.status()).installation.state).toBe("error"));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(String(fetcher.mock.calls[0]?.[0])).toMatch(/huggingface\.co\/.*ggml-small\.bin$/);
  });

  it.each(["existing", "staged"])("validates %s weights on silence without the CLI", async mode => {
    const { host, model, directory, fetcher } = await setup();
    if (mode === "existing") await writeFile(model, "weights");
    else {
      const storage = host as unknown as { download(url: string, file: string): Promise<void> };
      vi.spyOn(storage, "download").mockImplementation(async (url, file) => {
        expect(url).toMatch(/ggml-small\.bin$/);
        await writeFile(file, "weights");
      });
    }
    await host.request(install);
    await vi.waitFor(async () => expect((await host.status()).installation.state).toBe("ready"), { timeout: 5000 });
    const probe = await readFile(path.join(directory, "probe"), "utf8");
    expect(probe.includes(".install-")).toBe(mode === "staged");
    expect(await readFile(model, "utf8")).toBe("weights");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a changed worker digest without fetching any executable", async () => {
    const { host, fetcher } = await setup();
    expect((await host.status()).engineReady).toBe(true);
    vi.stubEnv("VDT_WHISPER_WORKER_SHA256", "b".repeat(64));
    expect((await host.status()).engineReady).toBe(false);
    await expect(host.request(install)).rejects.toThrow(/could not be verified/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["missing", "verified", "altered"])("handles a failed worker with a %s CLI and never downloads one", async state => {
    const { host, model, cli, fetcher } = await setup("broken");
    await writeFile(model, "weights");
    if (state !== "missing") await writeFile(cli, state === "verified" ? fallback : fallback + "\n", { mode: 0o700 });
    await host.request(install);
    const expected = state === "verified" ? "ready" : "error";
    await vi.waitFor(async () => expect((await host.status()).installation.state).toBe(expected), { timeout: 5000 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels the installation probe without publishing weights or fetching a CLI", async () => {
    const { host, model, directory, fetcher } = await setup("hang");
    const storage = host as unknown as { download(url: string, file: string): Promise<void> };
    vi.spyOn(storage, "download").mockImplementation(async (_url, file) => writeFile(file, "weights"));
    await host.request(install);
    await vi.waitFor(() => readFile(path.join(directory, "probe")), { timeout: 5000 });
    await host.request({ operation: "cancel_install" });
    await vi.waitFor(async () => expect((await host.status()).installation.state).toBe("cancelled"));
    await expect(readFile(model)).rejects.toMatchObject({ code: "ENOENT" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rechecks a previously verified CLI after the worker fails", async () => {
    const { directory, result } = await fixture("tampered");
    const cli = path.join(directory, "whisper-cpp-darwin-arm64");
    await writeFile(cli, fallback + "\n");
    await expect(result()).rejects.toThrow(/Download the selected speech model/);
  });

  it("preloads, reuses a single authenticated worker and reaps it on close", async () => {
    const { pid, marker, result, request } = await fixture();
    const child = await vi.waitFor(pid, { timeout: 5000 });
    expect(await result()).toMatchObject({ state: "complete", text: expect.stringMatching(/^Сумма 1 /) });
    expect(await result()).toMatchObject({ state: "complete", text: expect.stringMatching(/^Сумма 2 /) });
    expect((await readFile(marker, "utf-8")).trim().split("\n")).toHaveLength(1);
    await request("close_session");
    expect(() => process.kill(child, 0)).toThrow();
  });

  it("does not execute an unverified worker and falls back to the existing recognizer", async () => {
    const { marker, result } = await fixture("tampered");
    expect(await result()).toEqual({ state: "complete", text: "Fallback" });
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["stale", "truncated"])("rejects a %s worker reply", async mode => {
    expect(await (await fixture(mode)).result()).toMatchObject({ state: "error" });
  });

  it("kills the active decoder on cancellation and publishes no late words", async () => {
    const { directory, pid, request, submit } = await fixture("hang");
    const jobId = await submit();
    await vi.waitFor(() => readFile(path.join(directory, "received")), { timeout: 5000 });
    const child = await pid();
    expect(await request("cancel", { jobId })).toEqual({ state: "cancelled" });
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
    expect(await request("result", { jobId })).toEqual({ state: "cancelled" });
  });

  it("shuts down an unfinished preload on disconnect", async () => {
    const { host, pid } = await fixture("no-ready");
    const child = await vi.waitFor(pid, { timeout: 5000 });
    await host.shutdownCapture();
    expect(() => process.kill(child, 0)).toThrow();
    await expect(host.request({ operation: "open_session", selection })).rejects.toThrow(/shut down/);
  });

  it("expires the process without waiting for another browser request", async () => {
    vi.useFakeTimers();
    const { request, pid, result } = await fixture();
    // Let the real process complete startup before advancing the idle clock.
    expect(await result()).toMatchObject({ state: "complete" });
    const child = await pid();
    await vi.advanceTimersByTimeAsync(90_000);
    await request("keep_session");
    await vi.advanceTimersByTimeAsync(90_000);
    expect(() => process.kill(child, 0)).not.toThrow();
    await vi.advanceTimersByTimeAsync(31_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow());
    await expect(request("keep_session")).rejects.toThrow(/expired/);
  });

  it("bounds the total job and never restarts after the deadline", async () => {
    const { directory, marker, pid, submit, request } = await fixture("hang");
    const child = await vi.waitFor(pid, { timeout: 5000 });
    vi.useFakeTimers();
    const jobId = await submit();
    await vi.waitFor(() => readFile(path.join(directory, "received")), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(45_001);
    vi.useRealTimers();
    await vi.waitFor(async () => expect(await request("result", { jobId })).toMatchObject({ state: "error" }));
    expect(() => process.kill(child, 0)).toThrow();
    expect((await readFile(marker, "utf-8")).trim().split("\n")).toHaveLength(1);
  });

  it.skipIf(process.platform !== "darwin" || process.arch !== "arm64")("retries a crashed Metal decode once, then stays on CPU", async () => {
    const { result, marker } = await fixture("metal-crash");
    expect(await result()).toEqual({ state: "complete", text: "Сумма 1 cpu" });
    expect(await result()).toEqual({ state: "complete", text: "Сумма 2 cpu" });
    expect((await readFile(marker, "utf-8")).trim().split("\n").map(line => line.split(" ")[0])).toEqual(["metal", "cpu"]);
  });
});
