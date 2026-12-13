import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyInstallerDownload } from "./verify-windows-installer-download.mjs";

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
