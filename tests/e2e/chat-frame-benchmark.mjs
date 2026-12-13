#!/usr/bin/env node
// Run with Node 24 and --import tsx. See CHAT_FRAMES.md for protocol and limits.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { Worker } from "node:worker_threads";
import { calculateGraph, evaluateModelReadiness } from "../../packages/vdt-core/src/index.ts";
import { expectedStartRunId, validStartId } from "../../apps/web/lib/agent-start-ticket.ts";
import { createFrameStorage } from "./chat-frame-storage.ts";
import { history, summarize, tree } from "./chat-frame-fixture.mjs";

const here = import.meta.dirname;
const web = resolve(here, "../../apps/web");
const webRequire = createRequire(join(web, "package.json"));
const esbuild = createRequire(import.meta.resolve("tsx"))("esbuild");
const samples = Number(process.env.VDT_FRAME_SAMPLES ?? 30);
const stopSamples = Number(process.env.VDT_FRAME_STOP_SAMPLES ?? 1);
const loaded = process.env.VDT_SCALE_LOAD === "1";
const output = process.env.VDT_FRAME_OUTPUT;
const trigger = process.env.VDT_FRAME_TRIGGER ?? "enter";
const style = process.env.VDT_FRAME_STYLE ?? "assignment";
const sizes = [100, 500];
const delayMs = 130;
if (!output || !Number.isSafeInteger(samples) || samples < 1 || samples > 300 ||
    !Number.isSafeInteger(stopSamples) || stopSamples < 1 || stopSamples > 300 ||
    !["enter", "click"].includes(trigger) || !["assignment", "natural"].includes(style)) {
  throw new Error("Provide a new VDT_FRAME_OUTPUT path and valid series options. See CHAT_FRAMES.md.");
}

async function assets(dir) {
  const path = join(dir, "frame.js");
  await esbuild.build({ entryPoints: [join(here, "chat-frame-page.jsx")], outfile: path, bundle: true,
    nodePaths: [join(web, "node_modules")], tsconfig: join(web, "tsconfig.json"), platform: "browser", minify: true,
    jsx: "automatic", loader: { ".css": "local-css" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_VDT_APP_MODE": '"development_web"', "process.env": "{}" } });
  execFileSync(process.execPath, [webRequire.resolve("tailwindcss/lib/cli.js"), "-i", "app/globals.css", "-c", "tailwind.config.ts",
    "-o", join(dir, "tailwind.css")], { cwd: web, stdio: "pipe" });
  return new Map([
    ["/", ["text/html", '<!doctype html><meta charset=utf-8><link rel=stylesheet href=/flow.css><link rel=stylesheet href=/tailwind.css><link rel=stylesheet href=/frame.css><main></main><script src=/frame.js></script>']],
    ["/frame.js", ["application/javascript", await readFile(path)]],
    ["/tailwind.css", ["text/css", await readFile(join(dir, "tailwind.css"))]],
    ["/flow.css", ["text/css", await readFile(join(web, "node_modules/@xyflow/react/dist/style.css"))]],
    ["/frame.css", ["text/css", await readFile(join(dir, "frame.css"))]]
  ]);
}

function prepare(storage, index, size) {
  const initial = storage.current();
  const from = initial.project.graph.nodes.find(node => node.id === "north_volume").baselineValue;
  const to = from + 1;
  const beforeValue = calculateGraph(initial.project).rootValue;
  const prompt = style === "assignment" ? "North Volume = " + to + " units/month."
    : "Our confirmed monthly volume for the North has changed to " + to + " units. Update it and recalculate the total.";
  const generation = initial.workspaceRevision.head.commitGeneration + 1;
  return { storage, initial, beforeValue, size, prompt, index,
    target: { generation, from, to, afterValue: beforeValue + 1, trigger },
    row: { index, size, posts: 0, snapshotGets: 0, correct: false } };
}

async function commit(trial) {
  const { initial, storage, target, row, snapshot } = trial;
  const start = performance.now();
  const edited = structuredClone(initial.project);
  edited.graph.nodes.find(node => node.id === "north_volume").baselineValue = target.to;
  const validated = evaluateModelReadiness(edited, { purpose: "calculated_baseline" });
  if (!validated.accepted || validated.calculation?.rootValue !== target.afterValue) throw new Error("validation");
  const checked = performance.now();
  row.validationMs = checked - start;
  const saved = await storage.save(edited);
  row.sqliteMs = performance.now() - checked;
  if (saved.workspaceRevision.head.commitGeneration !== target.generation ||
      saved.workspaceRevision.head.activeRevisionId === initial.workspaceRevision.head.activeRevisionId ||
      !same(saved.project, edited) || calculateGraph(saved.project).rootValue !== target.afterValue) throw new Error("readback");
  trial.verified = true;
  const completedAt = new Date().toISOString();
  trial.snapshot = { ...snapshot, status: "succeeded", phase: "completed", completedAt, updatedAt: completedAt,
    project: saved.project, workspaceRevision: saved.workspaceRevision,
    chatMessages: [...snapshot.chatMessages, { id: trial.runId + "_comment", runId: trial.runId, role: "assistant",
      kind: "assistant_message", text: "Recorded " + target.to + " units/month.", createdAt: completedAt }] };
}

function fixtureServer(files, secret) {
  let trial;
  const inflight = new Set();
  const server = createServer((request, response) => {
    const active = trial;
    const job = handle(request, response, active).catch(() => {
      if (active) active.row.error ??= "fixture";
      if (!response.headersSent) response.writeHead(500);
      response.end();
    }).finally(() => inflight.delete(job));
    inflight.add(job);
  });
  async function handle(req, res, active) {
    if (req.headers["x-frame-session"] !== secret) return res.writeHead(403).end();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'");
    const path = req.url.split("?")[0];
    const asset = files.get(path);
    if (asset) return res.writeHead(200, { "Content-Type": asset[0] }).end(asset[1]);
    const send = payload => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
    if (path.startsWith("/api/speech")) return res.writeHead(404).end();
    if (path === "/api/agent/bindings/provider") {
      if (active?.stop) {
        // Leave admission pending until the client really aborts its fetch.
        active.waiting = true;
        res.once("close", () => { active.aborted = !res.writableEnded; });
        return;
      }
      return send({ ok: true, binding: { bindingId: "api_byok_session_fixture", backendId: "openai_compatible",
        executionProfile: "model_agent", modelId: "frame-fixture", engineId: "model_agent", engineAdapterId: "fixture" } });
    }
    if (!active) return send({ ok: true, skills: [], providerConfigured: false });
    const { row, initial, prompt } = active;
    if (path === "/seed/" + active.size) return send({ ...initial, history, beforeValue: active.beforeValue });
    if (path === "/api/agent/runs" && req.method === "POST") {
      if (++row.posts !== 1) throw new Error("duplicate");
      const ticket = req.headers["x-vdt-start-id"];
      if (!validStartId(ticket)) throw new Error("missing start ID");
      const runId = await expectedStartRunId(ticket);
      active.runId = runId;
      let data = "";
      for await (const chunk of req) data += chunk;
      const start = JSON.parse(data);
      if (start.input?.prompt !== prompt || !same(start.workspace?.expectedRevision, initial.workspace.expectedRevision)
        || start.workspace?.vdtId !== initial.workspace.vdtId || start.workspace?.projectId !== initial.workspace.projectId
        || !same(start.input.project, initial.project)) throw new Error("wrong draft");
      const createdAt = new Date().toISOString();
      active.snapshot = { runId, status: "running", phase: "planning_decomposition", events: [], selectedSkills: [],
        createdAt, updatedAt: createdAt, request: { ...start, providerId: "model_agent" },
        chatMessages: [...history, { id: runId + "_user", runId, role: "user", kind: "instruction", text: prompt, createdAt }] };
      return send({ ok: true, runId, snapshot: active.snapshot });
    }
    const { runId } = active;
    if (runId && path === "/api/agent/runs/" + runId + "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      if (active.streamed) throw new Error("duplicate stream");
      active.streamed = true;
      await wait(delayMs);
      if (trial !== active || res.destroyed) return res.end();
      await commit(active);
      res.write('event: agent_event\ndata: {"schemaVersion":2,"type":"RUN_SUCCEEDED"}\n\n');
      return;
    }
    if (runId && path === "/api/agent/runs/" + runId) {
      row.snapshotGets++;
      const started = performance.now();
      const body = JSON.stringify({ ok: true, snapshot: active.snapshot });
      row.serializeMs = performance.now() - started;
      row.snapshotBytes = Buffer.byteLength(body);
      return res.writeHead(200, { "Content-Type": "application/json" }).end(body);
    }
    if (path.startsWith("/api/agent/runs")) return res.writeHead(404).end();
    return send({ ok: true, skills: [], providerConfigured: false, providerId: "noop", enabled: false });
  }
  return {
    async listen() {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      return "http://127.0.0.1:" + server.address().port;
    },
    select(value) { trial = value; },
    async close() {
      trial = undefined;
      const stopped = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await stopped;
      await Promise.allSettled([...inflight]);
    }
  };
}

async function measure(page, trial, endpoint) {
  const { row, target, prompt, size } = trial;
  endpoint.select(trial);
  if (!await page.evaluate(size => window.frameProbe.openFixture(size), size)) throw new Error("mount");
  const field = page.getByTestId("agent-instruction-input");
  await field.fill(prompt);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.evaluate(target => window.frameProbe.arm(target), target);
  if (trigger === "click") await page.getByTestId("agent-send-instruction").click();
  else await field.press("Enter");
  await page.waitForFunction(() => window.frameProbe.result.done || window.frameProbe.result.error, null, { timeout: 24_000 });
  const measured = await page.evaluate(() => window.frameProbe.result);
  // Never serialize arbitrary page state, DOM text, request bodies or error messages.
  for (const key of ["dispatchMs", "feedbackMsBefore", "feedbackMs", "savedFrameMsBefore", "savedFrameMs",
    "commentMsBefore", "commentMs", "submit", "admission-request", "admission-response", "start-post",
    "start-response", "first-saved-update", "snapshotTransferMs", "snapshotReceivedMs"]) {
    if (Number.isFinite(measured[key])) row[key] = measured[key];
  }
  if (["hidden", "trigger", "timeout"].includes(measured.error)) row.error ??= measured.error;
  row.correct = Boolean(trial.verified && measured.done && measured["first-saved-update"] != null && row.posts === 1);
  if (!row.correct) row.error ??= "result";
  if (!Number.isFinite(row.feedbackMs)) row.error ??= "no-feedback";
  if (!Number.isFinite(row.snapshotReceivedMs)) row.error ??= "no-transfer";
  if (row.savedFrameMs !== undefined && row.snapshotReceivedMs !== undefined) row.afterTransferMs = row.savedFrameMs - row.snapshotReceivedMs;
  if (row.savedFrameMs !== undefined && row["first-saved-update"] !== undefined) row.renderMs = row.savedFrameMs - row["first-saved-update"];
}

async function checkStop(page, trial, endpoint) {
  const { size, prompt, storage, initial } = trial;
  trial.stop = true;
  endpoint.select(trial);
  if (!await page.evaluate(size => window.frameProbe.openFixture(size), size)) throw new Error("mount");
  const field = page.getByTestId("agent-instruction-input");
  await field.fill(prompt);
  const started = page.waitForRequest("**/api/agent/bindings/provider");
  if (trigger === "click") await page.getByTestId("agent-send-instruction").click();
  else await field.press("Enter");
  await started;
  const stop = page.getByTestId("agent-stop-response");
  await page.evaluate(() => { window.frameProbe.stopped = undefined; });
  await stop.evaluate(element => element.addEventListener("click", event => {
    if (!event.isTrusted) return;
    let previous = false;
    function poll() {
      const send = document.querySelector('[data-testid="agent-send-instruction"]');
      const rect = send?.getBoundingClientRect();
      const ready = !element.isConnected && rect && !send.disabled
        && send.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      if (ready && previous) window.frameProbe.stopped = performance.now() - event.timeStamp;
      else { previous = ready; requestAnimationFrame(poll); }
    }
    requestAnimationFrame(poll);
  }, { once: true }));
  await stop.click();
  const duration = await page.waitForFunction(() => window.frameProbe.stopped);
  // Chrome can paint the restored composer before Node observes the socket close.
  // Keep this separate from the browser clock and retain every postcondition.
  const abortedAtCheck = Boolean(trial.aborted);
  for (let i = 0; !trial.aborted && i < 100; i++) await wait(20);
  const draftPreserved = await field.inputValue() === prompt;
  const unchanged = same(storage.current(), initial);
  const { posts } = trial.row;
  const waiting = Boolean(trial.waiting);
  const aborted = Boolean(trial.aborted);
  const correct = waiting && aborted && posts === 0 && draftPreserved && unchanged;
  return { size, stopMs: Math.round(await duration.jsonValue() * 100) / 100, correct,
    waiting, abortedAtCheck, aborted, posts, draftPreserved, unchanged };
}

const dir = await mkdtemp(join(tmpdir(), "vdt-frames-"));
const stores = new Map();
const rows = [];
const secret = randomUUID();
let browser, endpoint, worker;
try {
  const files = await assets(dir);
  for (const size of sizes) stores.set(size, await createFrameStorage(dir, tree(size)));
  endpoint = fixtureServer(files, secret);
  const origin = await endpoint.listen();
  const startedAt = new Date().toISOString();
  browser = await chromium.launch({ channel: process.env.VDT_FRAME_BROWSER ?? "chrome", headless: true });
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 1150 },
    extraHTTPHeaders: { "x-frame-session": secret } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const client = await context.newCDPSession(page);
  const system = await browser.newBrowserCDPSession();
  await client.send("Performance.enable");
  await page.goto(origin);
  if (loaded) {
    worker = new Worker(`
      (async () => {
        const { parentPort, workerData } = await import("node:worker_threads");
        const { createHash } = await import("node:crypto");
        parentPort.postMessage("ready");
        setInterval(() => {
          for (let i = 0; i < 12; i++) createHash("sha256").update(JSON.stringify(workerData)).digest();
        }, 10);
      })();
    `, { eval: true, workerData: tree(500) });
    await once(worker, "message");
  }
  for (let i = 0; i < samples * sizes.length; i++) {
    const size = sizes[i % sizes.length];
    const trial = prepare(stores.get(size), i, size);
    const row = trial.row;
    rows.push(row);
    try {
      await measure(page, trial, endpoint);
    } catch (error) {
      row.error ??= error.message === "mount" ? "mount" : "browser";
    }
    if (row.error && process.env.VDT_FRAME_INSPECT === "1") {
      await writeFile(output + "." + i + ".png", await page.screenshot(), { flag: "wx" });
    }
    if (row.error) await page.reload();
    row.serverRssBytes = process.memoryUsage().rss;
    row.heapBytes = (await client.send("Performance.getMetrics")).metrics.find(e => e.name === "JSHeapUsedSize")?.value;
    row.browserProcesses = (await system.send("SystemInfo.getProcessInfo")).processInfo.length;
    for (const [key, value] of Object.entries(row)) if (typeof value === "number") row[key] = Math.round(value * 100) / 100;
    console.log(i + 1, size, row.error ?? "ok", row.feedbackMs, row.savedFrameMs);
  }
  const series = sizes.map(size => ({ size, ...summarize(rows.filter(row => row.size === size)) }));
  const stopChecks = [];
  for (let i = 0; i < stopSamples * sizes.length; i++) {
    const size = sizes[i % sizes.length];
    try {
      stopChecks.push(await checkStop(page, prepare(stores.get(size), rows.length + stopChecks.length, size), endpoint));
    } catch {
      stopChecks.push({ size, correct: false, error: "stop" });
      await page.reload();
    }
  }
  const report = { version: 1, platform: process.platform, browser: browser.version(), node: process.version,
    startedAt, endedAt: new Date().toISOString(), clientSha256: createHash("sha256").update(files.get("/frame.js")[1]).digest("hex"),
    loaded, trigger, style, simulated: true, storage: "sqlite", delayMs, historyCount: history.length, rows, series, stopChecks };
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  if (rows.some(row => row.error) || stopChecks.some(check => !check.correct)) process.exitCode = 1;
} finally {
  await worker?.terminate();
  await browser?.close();
  await endpoint?.close();
  for (const storage of stores.values()) await storage.close();
  await rm(dir, { recursive: true });
}
