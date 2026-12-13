import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { providerCandidate, verifyInstallerDownload } from "./verify-windows-installer-download.mjs";
import { checkCli, checkedResponse, checkPull, verifyCompletion, verifyModel } from "./verify-windows-installed-providers.mjs";
import { initialTree, verifyEdit } from "./verify-windows-installed-chat.mjs";
import { prompt, reply } from "./windows-provider-fixture.mjs";

const require = createRequire(import.meta.url);
const { load } = createRequire(require.resolve("@eslint/eslintrc"))("js-yaml");
const sourceCommit = "a".repeat(40);
const version = "0.1.0-alpha.23";
const fileName = `VDT-Studio-${version}-x64-setup.exe`;
const installer = Buffer.from("synthetic validation installer");
const installerSha256 = createHash("sha256").update(installer).digest("hex");
const identity = { sourceCommit, version, installerSha256, applicationSha256: "b".repeat(64) };
const common = { schemaVersion: 1, sourceCommit, version, architecture: "x64", platform: "win32",
  installer: { fileName, sha256: installerSha256 } };
const report = { ...common, artifactIntegrity: "passed", distributionTrust: "unverified-validation-only",
  releaseReady: false, storageAddon: { sha256: "c".repeat(64) } };
const metadata = { ...common, signed: false, dirty: false, validationOnly: true };
const owned: string[] = [];

async function fixture(changes: Record<string, string | Buffer> = {}) {
  const directory = await mkdtemp(join(tmpdir(), "vdt-windows-install-"));
  owned.push(directory);
  const files = {
    [fileName]: installer, SOURCE_COMMIT: sourceCommit + "\n", SHA256SUMS: `${installerSha256}  ${fileName}\n`,
    "native-artifact-verification.json": JSON.stringify(report), "windows-package.json": JSON.stringify(metadata),
    ...changes
  };
  await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(directory, name), content)));
  return directory;
}

afterEach(async () => {
  for (const directory of owned.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe("Windows installed connections", () => {
  const output = { ok: true };
  const run = { backendId: "ollama", taskType: "generate_tree", status: "succeeded", output,
    schemaId: "connection-test-v1", schemaValid: true, latencyMs: 125, outputBytes: 11 };
  const model = { name: "qwen3:0.6b", digest: "7df6b6e09427a769808717c0a93cadc4ae99ed4eb8bf5ca557c90846becea435" };

  it("runs only manually with one reviewed artifact and no publication permissions", async () => {
    const workflow = load(await readFile(new URL("../.github/workflows/windows-package-diagnostic.yml", import.meta.url), "utf8"));
    expect(workflow.on.workflow_dispatch.inputs.probe).toEqual(expect.objectContaining({
      type: "choice", default: "startup", options: ["startup", "connections"]
    }));
    expect(workflow.permissions).toEqual({ actions: "read", contents: "read" });
    const job = workflow.jobs.connections;
    expect(job.if).toBe("github.event_name == 'workflow_dispatch' && inputs.probe == 'connections'");
    expect(job["runs-on"]).toBe("windows-latest");
    expect(job["timeout-minutes"]).toBe(30);
    expect(job.steps[0].with["persist-credentials"]).toBe(false);
    expect(job.steps[1]).toMatchObject({ uses: "actions/download-artifact@v4", with: {
      name: "native-windows-validation-" + providerCandidate.sourceCommit, "run-id": 49122353344
    } });
    expect(job.steps[2].run).toMatch(/^\.\/\.github\/scripts\/windows-installer-standard-user\.ps1 .* -CheckProviders$/);
    expect(job.steps[2]["continue-on-error"]).toBeUndefined();
    expect(job.steps[3]).toMatchObject({ if: "always()", uses: "actions/upload-artifact@v4",
      with: { path: "output/connections/evidence/*.json", "if-no-files-found": "error" } });
    await expect(verifyInstallerDownload(await fixture(), providerCandidate)).rejects.toThrow();
  });

  it("does not probe an installed CLI or upload detection diagnostics", async () => {
    const directory = await fixture({ "codex.exe": "no calls allowed" });
    const env = { PATH: directory, PATHEXT: ".EXE" };
    await expect(checkCli("codex", env, () => { throw new Error("CLI probe attempted"); })).resolves.toBe("present_probe_skipped");
    await expect(checkCli("claude", env, async (method: string, payload: unknown) => {
      expect(method).toBe("detect_clis");
      expect(payload).toEqual({ agentId: "claude", excludeCursor: true });
      return { agents: [{ id: "claude", backendId: "claude_subscription", installed: false,
        status: "not_installed", diagnostics: ["private"] }] };
    })).resolves.toBe("not_installed");
    await expect(checkCli("claude", env, async () => ({ agents: [] }))).rejects.toThrow();
    await mkdir(join(directory, ".local", "bin"), { recursive: true });
    await writeFile(join(directory, ".local", "bin", "claude.exe"), "no calls allowed");
    await expect(checkCli("claude", { ...env, USERPROFILE: directory }, () => {
      throw new Error("Off-PATH probe attempted");
    })).resolves.toBe("present_probe_skipped");
  });

  it("checks model pull progress and the concrete digest", async () => {
    const layer = JSON.stringify({ digest: "layer", total: 522_653_767 });
    const success = JSON.stringify({ status: "success" });
    await expect(checkPull([layer, layer, success])).resolves.toBeUndefined();
    await expect(checkPull([layer])).rejects.toThrow();
    await expect(checkPull([layer, JSON.stringify({ digest: "extra", total: 1 }), success])).rejects.toThrow();
    await expect(checkPull([JSON.stringify({ error: "pull failed" }), success])).rejects.toThrow();
    expect(() => verifyModel({ models: [model] })).not.toThrow();
    for (const models of [[], [model, model], [{ ...model, digest: "changed" }], [{ ...model, name: "other" }]]) {
      expect(() => verifyModel({ models })).toThrow();
    }
  });

  it("rejects uncorrelated or failed frames and retains only validated metrics", () => {
    const payload = { ok: true, run, output, sensitive: "private" };
    const frame = { protocolVersion: 1, type: "response", ok: true, requestId: "request", payload };
    expect(verifyCompletion(checkedResponse(frame, "request"))).toEqual({
      schemaId: run.schemaId, schemaValid: true, latencyMs: run.latencyMs, outputBytes: run.outputBytes
    });
    for (const change of [{ requestId: "other" }, { protocolVersion: 2 }, { type: "event" }, { ok: false }, { payload: { ok: false } }]) {
      expect(() => checkedResponse({ ...frame, ...change }, "request")).toThrow();
    }
    expect(() => verifyCompletion({ ...payload, output: { ok: true, extra: 1 } })).toThrow();
  });

  it.each([{ status: "failed" }, { backendId: "codex_subscription" }, { schemaId: "other" }, { schemaValid: false },
    { outputBytes: 0 }, { latencyMs: -1 }, { repaired: true }, { repairAttempted: true }, { output: { ok: false } }])(
    "refuses invalid inference evidence %j", change => {
      expect(() => verifyCompletion({ ok: true, run: { ...run, ...change }, output })).toThrow();
    }
  );
});

describe("offline chat against same-run Windows installer", () => {
  it("uses external fixture executables only in the disposable Windows profile", async () => {
    const source = async (file: string) => readFile(new URL(file, import.meta.url), "utf8");
    const parent = await source("../.github/scripts/windows-installer-standard-user.ps1");
    const worker = await source("../.github/scripts/windows-installer-probe.ps1");
    const chat = await source("./verify-windows-installed-chat.mjs");
    for (const file of ["windows-provider-fixture.cs", "windows-provider-fixture.mjs", "verify-windows-installed-chat.mjs"]) {
      expect(parent).toContain(file);
    }
    expect(worker.indexOf("foreach ($attempt in 1, 2)")).toBeLessThan(worker.indexOf("fixture-compile"));
    expect(worker).toContain("Join-Path $private 'fixture-bin'");
    expect(chat).toContain("PATH: bin");
    expect(chat).toContain("synthetic: true, liveInference: false, uiCovered: false");
    expect(chat).not.toMatch(/VDT_CLI_SESSION_CANARY|VDT_CURSOR_SESSION_CANARY|\.\.\.process\.env/);
  });

  it("uses a compact proposal in each transport and rejects unrelated prompts", () => {
    const offer = { protocolVersion: "vdt-checkpoint-turn-v1", request: prompt,
      action: { batch: { calls: [{ toolName: "vdt.propose_input_values" }] } } };
    const calls = (agent: string) => JSON.parse(reply(JSON.stringify(offer), agent)).action.batch.calls;
    const proposal = { report: [101, 202, 303] };
    expect(calls("claude")[0].args).toEqual(proposal);
    expect(JSON.parse(calls("codex")[0].argsJson)).toEqual(proposal);
    expect(() => reply(JSON.stringify({ ...offer, request: "unrelated" }), "claude")).toThrow();
  });

  it("requires a saved revision with the selected provider, original reserve and three grounded inputs", () => {
    const activeProject = initialTree();
    const head = { commitGeneration: 2 };
    const saved = { activeProject, head, revisions: [{}, {}] };
    const snapshot = { status: "succeeded", workspaceRevision: { head }, appliedMutationHistory: [{}],
      finishOutcome: { state: "final_persisted", rootValue: 646 },
      executionSummary: { backendId: "codex_subscription", modelId: "gpt-5.4" } };
    const check = () => verifyEdit(snapshot, saved, "codex");
    expect(check).toThrow();
    for (const i of [1, 2, 3]) {
      Object.assign(activeProject.graph.nodes[i]!, { baselineValue: i * 101,
        valueSource: { sourceTier: "user_input", note: "to " + i * 101 } });
    }
    expect(check).not.toThrow();
    expect(() => verifyEdit(snapshot, saved, "claude")).toThrow();
    snapshot.finishOutcome.rootValue = 645;
    expect(check).toThrow();
    snapshot.finishOutcome.rootValue = 646;
    saved.revisions.push({});
    expect(check).toThrow();
    saved.revisions.pop();
    Object.assign(activeProject.graph.nodes[4]!, { baselineValue: 41 });
    expect(check).toThrow();
  });
});

describe("Windows installer smoke", () => {
  it("compares the downloaded bytes to this build and keeps qualification open", async () => {
    const directory = await fixture();
    await expect(verifyInstallerDownload(directory, identity)).resolves.toEqual({
      ...identity, fileName, addonSha256: report.storageAddon.sha256, validationOnly: true, releaseReady: false
    });
  });

  it.each([
    ["wrong installer digest", { installerSha256: "e".repeat(64) }],
    ["missing executable digest", { applicationSha256: "" }],
    ["different commit", { sourceCommit: "f".repeat(40) }],
    ["different version", { version: "0.1.0-alpha.22" }],
    ["path in version", { version: "../fixture" }]
  ] as const)("refuses %s in build job inputs", async (_, change) => {
    await expect(verifyInstallerDownload(await fixture(), { ...identity, ...change })).rejects.toThrow();
  });

  it.each([
    [fileName, "truncated"],
    ["second.exe", "other installer"],
    ["SOURCE_COMMIT", "d".repeat(40)],
    ["SHA256SUMS", `${installerSha256}  ${fileName}\nextra`],
    ["windows-package.json", JSON.stringify({ ...metadata, architecture: "arm64" })],
    ["windows-package.json", JSON.stringify({ ...metadata, dirty: true })],
    ["windows-package.json", JSON.stringify({ ...metadata, validationOnly: false })],
    ["native-artifact-verification.json", JSON.stringify({ ...report, storageAddon: undefined })],
    ["native-artifact-verification.json", JSON.stringify({ ...report, artifactIntegrity: "failed" })],
    ["native-artifact-verification.json", JSON.stringify({ ...report, releaseReady: true })]
  ])("refuses invalid %s", async (name, value) => {
    await expect(verifyInstallerDownload(await fixture({ [name]: value }), identity)).rejects.toThrow();
  });

  it("requires a fresh x64 runner and a same-run download after a successful Windows build", async () => {
    const workflow = load(await readFile(new URL("../.github/workflows/package-desktop.yml", import.meta.url), "utf8"));
    const candidate = workflow.jobs["windows-candidate"];
    const smoke = workflow.jobs["windows-installer-smoke"];
    expect(candidate.outputs).toEqual({
      installer_sha256: "${{ steps.identity.outputs.installer_sha256 }}",
      application_sha256: "${{ steps.identity.outputs.application_sha256 }}"
    });
    expect(smoke.needs).toBe("windows-candidate");
    expect(smoke.if).toBeUndefined();
    expect(smoke["runs-on"]).toBe("windows-latest");
    const steps = smoke.steps;
    const download = steps.findIndex((step: { uses?: string }) => step.uses === "actions/download-artifact@v4");
    const check = steps.findIndex((step: { run?: string }) => step.run?.startsWith("./.github/scripts/windows-installer-standard-user.ps1 "));
    expect(download).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(download);
    expect(steps[download].with).toEqual({
      name: "native-windows-validation-${{ github.sha }}", path: "output/installer-smoke/input"
    });
    expect(steps[check].env).toEqual({
      INSTALLER_SHA256: "${{ needs.windows-candidate.outputs.installer_sha256 }}",
      APPLICATION_SHA256: "${{ needs.windows-candidate.outputs.application_sha256 }}"
    });
    expect(steps[check].if).toBeUndefined();
    expect(steps[check]["continue-on-error"]).toBeUndefined();
    expect(steps.at(-1)).toMatchObject({ if: "always()", uses: "actions/upload-artifact@v4",
      with: { path: "output/installer-smoke/evidence/*.json", "if-no-files-found": "error" } });
  });
});
