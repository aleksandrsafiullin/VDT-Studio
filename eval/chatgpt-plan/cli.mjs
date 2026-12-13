import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline/promises";
import { probe, usage } from "./probe.mjs";

const run = promisify(execFile);

// The system handler receives only the one-use local launch URL. The pinned
// HTTPS authorization URL and its query stay out of process arguments.
export function browserCommand(platform, root, url) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/start\/[\w-]{43}$/.test(url) || new URL(url).href !== url) {
    throw new Error("Invalid browser launch target.");
  }
  if (platform === "darwin") return ["/usr/bin/open", [url]];
  if (platform === "linux") return ["/usr/bin/xdg-open", [url]];
  if (platform === "win32" && /^[A-Z]:\\Windows$/i.test(root)) {
    const system = root + "\\System32\\";
    return [system + "rundll32.exe", [system + "url.dll,FileProtocolHandler", url]];
  }
  throw new Error("Unsupported system browser configuration.");
}

function browser(url) {
  const [file, args] = browserCommand(process.platform, process.env.SystemRoot, url);
  const env = {};
  const keys = process.platform === "win32"
    ? ["SystemRoot", "WINDIR", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP"]
    : ["PATH", "HOME", "USER", "LANG", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
  for (const key of keys) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return run(file, args, { env, shell: false, windowsHide: true, timeout: 15_000, maxBuffer: 8192 });
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== "--register-once" || (args.length !== 1 && !(args.length === 2 && args[1] === "--check-usage"))) {
    console.log("Developer preview. See README.md before using --register-once [--check-usage].");
    return !args.length || (args.length === 1 && args[0] === "--help");
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY || !["darwin", "linux", "win32"].includes(process.platform)
      || process.versions.node.split(".")[0] !== "24" || process.env.NODE_TEST_CONTEXT || process.env.CI
      || process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE || process.env.NODE_OPTIONS
      || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || process.execArgv.length) {
    console.error("Requires an interactive Node 24 terminal on macOS, Windows or Linux without debugging or TLS overrides.");
    return false;
  }
  const tty = createInterface({ input: process.stdin, output: process.stdout });
  const controller = new AbortController();
  const stop = () => controller.abort();
  tty.on("SIGINT", stop);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const ask = text => tty.question(text, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)])
  });
  try {
    console.log("Continue with ChatGPT. Register a NEW VDT Studio app for a disposable test account.");
    console.log("This grants plan access and lists models. The registration can remain after session revocation.");
    console.log("Manage access and usage at " + usage);
    if (await ask("Type REGISTER to open the system browser, or Enter to cancel. ") !== "REGISTER") return false;
    const chooseModel = args[1] === "--check-usage" ? async () => {
      const answer = await ask("One request can use plan limits or credits. Type USE <listed slug>, or Enter to cancel. ");
      return answer.startsWith("USE ") ? answer.slice(4) : "";
    } : undefined;
    return await probe({ hostId: process.env.VDT_CHATGPT_HOST_ID, signal: controller.signal,
      openBrowser: browser, request: fetch, log: console.log, chooseModel });
  } finally {
    tty.close();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  try {
    if (!await main()) process.exitCode = 1;
  } catch {
    console.error("Stopped. Review ChatGPT access if registration started.");
    process.exitCode = 1;
  }
}
