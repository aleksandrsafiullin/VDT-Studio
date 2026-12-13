import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmPackagedLogin, discoverPackagedCli } from "./packaged-cli-discovery";

// Isolate the tests from the machine's ChatGPT.app, including on an already signed-in Mac.
vi.mock("@vdt-studio/model-bridge/node", async importOriginal => {
  const actual = await importOriginal<typeof import("@vdt-studio/model-bridge/node")>();
  return {
    ...actual,
    selectCodexExecutable: (options: Parameters<typeof actual.selectCodexExecutable>[0]) =>
      actual.selectCodexExecutable({ ...options, applicationDirectories: [] })
  };
});

describe.skipIf(process.platform === "win32")("packaged subscription metadata probes", () => {
  let root: string;
  const directClaude = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" });

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "vdt-packaged-discovery-test-")));
    vi.stubEnv("HOME", root);
    vi.stubEnv("PATH", "relative:" + root);
    for (const name of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "CLAUDE_CONFIG_DIR"]) {
      vi.stubEnv(name, "unrelated-environment");
    }
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { force: true, recursive: true });
  });

  async function install(slug: "codex" | "claude", status: string, version = slug === "codex" ? "codex-cli 0.177.1" : "2.1.323 (Claude Code)") {
    const executable = path.join(root, slug);
    await writeFile(executable, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(__dirname + "/calls", args + "\\n");
if (Object.values(process.env).includes("unrelated-environment") || process.env.PATH.includes("relative")
  || !process.cwd().includes("vdt-")) process.exit(9);
if (args === "--version") console.log(${JSON.stringify(version)});
else if (args === "login status" || args === "auth status --json") {
  const status = fs.readFileSync(__dirname + "/status", "utf8");
  if (!status) process.exit(2);
  if (args === "login status") console.error(status);
  else console.log(status);
} else if (args === "debug models") {
  console.error("diagnostic text");
  console.log(JSON.stringify({models: [
    {slug:"gpt-fixture",supported_reasoning_levels:["low","high"], base_instructions:"x".repeat(600000)},
    {slug:"hidden",visibility:"hide"}, {slug:"--bad"}, {slug:"bad command"}
  ]}));
} else if (args.startsWith("-p --input-format stream-json")) {
  require("node:readline").createInterface({input:process.stdin}).once("line", line => {
    const event = JSON.parse(line);
    if (event.type !== "control_request" || event.request.subtype !== "initialize") process.exit(3);
    console.log(JSON.stringify({type:"control_response", response: {request_id:event.request_id,subtype:"success",
      response: {models:[{value:"sonnet",resolvedModel:"claude-fixture",supportedEffortLevels:["high"]}]}}}));
  });
} else process.exit(4);
`, { mode: 0o700 });
    await writeFile(path.join(root, "status"), status);
    return executable;
  }

  it("recognizes the ChatGPT login, ignores warnings and keeps structured visible Codex choices", async () => {
    const executable = await install("codex", "WARNING: cannot update paths\nLogged in using ChatGPT");
    expect(await discoverPackagedCli("codex")).toEqual({
      executable, version: "codex-cli 0.177.1", models: [{ id: "gpt-fixture", reasoningEfforts: ["low", "high"] }]
    });
    expect(await confirmPackagedLogin("codex", executable)).toBe(true);
    await writeFile(path.join(root, "status"), "Logged in using an API key");
    expect(await confirmPackagedLogin("codex", executable)).toBe(false);
  });

  it("uses only the Claude initialization control message and rechecks login after sign-out", async () => {
    const executable = await install("claude", directClaude);
    expect(await discoverPackagedCli("claude")).toEqual({
      executable, version: "2.1.323 (Claude Code)", models: [{ id: "claude-fixture", reasoningEfforts: ["high"] }]
    });
    await writeFile(path.join(root, "status"), JSON.stringify({ loggedIn: false, authMethod: "claude.ai" }));
    expect(await confirmPackagedLogin("claude", executable)).toBe(false);
  });

  it.each([
    ["codex", "Logged in using an API key"],
    ["codex", "Logged in"],
    ["codex", "Logged in using ChatGPT\nLogged in using an API key"],
    ["codex", ""],
    ["claude", JSON.stringify({ loggedIn: true, authMethod: "api_key" })],
    ["claude", JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "bedrock" })],
    ["claude", JSON.stringify({ loggedIn: true })],
    ["claude", "not JSON"], ["claude", ""]
  ] as const)("declines %s status %s without a completion fallback", async (slug, status) => {
    await install(slug, status);
    expect(await discoverPackagedCli(slug)).toBeUndefined();
    expect((await readFile(path.join(root, "calls"), "utf8")).trim().split("\n"))
      .toEqual(["--version", slug === "codex" ? "login status" : "auth status --json"]);
  });

  it.each([["codex", "codex-cli 0.176.9"], ["claude", "0.1.0 (Claude Code)"], ["claude", "wrapper 100.0.0"]] as const)(
    "declines unsupported or ambiguous %s versions before touching login", async (slug, version) => {
      await install(slug, "", version);
      expect(await discoverPackagedCli(slug)).toBeUndefined();
      expect(await readFile(path.join(root, "calls"), "utf8")).toBe("--version\n");
    }
  );

  it("rejects a launcher under the workspace and a replaced symlink before any probe", async () => {
    const target = fileURLToPath(import.meta.url);
    const executable = path.join(root, "claude");
    await symlink(target, executable);
    expect(await discoverPackagedCli("claude")).toBeUndefined();
    expect(await confirmPackagedLogin("claude", executable)).toBe(false);
    expect(await confirmPackagedLogin("claude", "relative/claude")).toBe(false);
  });
});
