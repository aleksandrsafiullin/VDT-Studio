import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyDesktopReleasePair } from "./verify-desktop-release-pair.mjs";

const script = fileURLToPath(new URL("./verify-desktop-release-pair.mjs", import.meta.url));
const version = "0.1.0-alpha.2";
const sourceCommit = "a".repeat(40);
const reviewed = { version, sourceCommit };
const native = "native-artifact-verification.json";
const macName = `VDT-Studio-${version}-arm64.dmg`;
const winName = `VDT-Studio-${version}-x64-setup.exe`;
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
let root: string;
let mac: string;
let win: string;

function writePlatform(directory: string, windows: boolean) {
  mkdirSync(directory);
  const fileName = windows ? winName : macName;
  const bytes = Buffer.alloc(256 * 1024 + 43, windows ? 23 : 19);
  const identity = {
    schemaVersion: 1, version, sourceCommit, nodeVersion: "24.22.2",
    platform: windows ? "win32" : "darwin", architecture: windows ? "x64" : "arm64",
    cursorIsolation: windows ? { activation: sha("windows"), worker: sha("worker"), preload: sha("preload") } : { activation: sha("mac") },
    ...(windows ? { cursorWorkerPolicyHash: `sha256:${sha("policy")}` } : {})
  };
  const installer = { fileName, sha256: sha(bytes) };
  const signature = { status: "Valid", thumbprint: "b".repeat(40) };
  const pkg = {
    ...identity, signed: true, qualification: "unverified",
    installer: { ...installer, signatureStatus: windows ? "Valid" : "developer-id" },
    ...(windows ? { dirty: false, validationOnly: false, applicationSignature: signature, nodeSignature: signature }
      : { notarized: true })
  };
  const report = {
    ...identity, installer, artifactIntegrity: "passed", distributionTrust: "passed",
    releaseReady: false, installedApplicationQualification: "unverified", liveProviderQualification: "unverified",
    sidecarSha256: sha("sidecar"), skillLibrarySha256: sha("skills"), parserWorkerSha256: sha("parser"),
    thirdPartyNoticeInventorySha256: sha("notices"), thirdPartyNoticeTextCount: 2,
    imageOptimization: "disabled", unusedNativeImageResources: "absent",
    ...(windows ? { storageAddon: { schemaVersion: 1, fileName: "windows-storage.node", architecture: "x64",
      nodeVersion: identity.nodeVersion, nodeApiVersion: 8, sha256: sha("addon") } } : {})
  };
  const newline = windows ? "\r\n" : "\n";
  writeFileSync(join(directory, fileName), bytes);
  writeFileSync(join(directory, windows ? "windows-package.json" : "macos-package.json"), JSON.stringify(pkg));
  writeFileSync(join(directory, native), JSON.stringify(report));
  writeFileSync(join(directory, "SOURCE_COMMIT"), sourceCommit + newline);
  writeFileSync(join(directory, "SHA256SUMS"), installer.sha256 + "  " + fileName + newline);
}

function change(directory: string, name: string, changes: object) {
  const file = join(directory, name);
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...changes }));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vdt-release-pair-"));
  mac = join(root, "mac");
  win = join(root, "win");
  writePlatform(mac, false);
  writePlatform(win, true);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("joint desktop release evidence", () => {
  const verify = () => verifyDesktopReleasePair(mac, win, reviewed);

  it("emits a path-free inventory of the exact staged bytes without writing or granting release approval", () => {
    const snapshot = () => [mac, win].map(directory =>
      readdirSync(directory).map(name => [name, sha(readFileSync(join(directory, name)))]));
    const before = snapshot();
    const pair = verify();
    expect(pair).toMatchObject({
      ...reviewed, pairConsistency: "passed", releaseReady: false,
      installedApplicationQualification: "unverified", liveProviderQualification: "unverified"
    });
    for (const [index, directory] of [mac, win].entries()) {
      const fileName = index ? winName : macName;
      const bytes = readFileSync(join(directory, fileName));
      expect(pair.installers[index]).toEqual({
        platform: index ? "win32" : "darwin", architecture: index ? "x64" : "arm64", fileName,
        size: bytes.length, sha256: sha(bytes), nativeReportSha256: sha(readFileSync(join(directory, native))),
        metadataSha256: sha(readFileSync(join(directory, index ? "windows-package.json" : "macos-package.json")))
      });
    }
    expect(JSON.stringify(pair)).not.toContain(root);
    expect(snapshot()).toEqual(before);
  });

  it("rejects two internally consistent outputs from different commits and reports both trust gaps", () => {
    const other = "b".repeat(40);
    change(win, native, { sourceCommit: other, distributionTrust: "unverified-validation-only" });
    change(win, "windows-package.json", { sourceCommit: other, signed: false, validationOnly: true });
    writeFileSync(join(win, "SOURCE_COMMIT"), other);
    change(mac, "macos-package.json", { signed: false, notarized: false });
    expect(verify).toThrow(/macOS:.*signed[\s\S]*Windows: source commit mismatch[\s\S]*Windows:.*signed/);
  });

  it.each([
    ["macos-package.json", { signed: false }], ["macos-package.json", { notarized: false }],
    ["macos-package.json", { qualification: "app-intents-validation-only" }],
    ["macos-package.json", { version: "0.1.0-alpha.3" }],
    [native, { installer: { fileName: macName, sha256: sha("other") } }],
    [native, { releaseReady: true }], [native, { artifactIntegrity: "failed" }],
    [native, { distributionTrust: "unverified-validation-only" }],
    [native, { parserWorkerSha256: null }], [native, { sourceCommit: "c".repeat(40) }],
    [native, { platform: "win32" }], [native, { nodeVersion: "24.0.0" }], [native, { cursorIsolation: {} }]
  ] as const)("requires strict provenance in the Mac %s (%j)", (file, values) => {
    change(mac, file, values);
    expect(verify).toThrow(/macOS:/);
  });

  it.each([
    ["windows-package.json", { validationOnly: true }], ["windows-package.json", { dirty: true }],
    ["windows-package.json", { applicationSignature: { status: "NotSigned" } }],
    ["windows-package.json", { nodeSignature: { status: "UnknownError" } }],
    ["windows-package.json", { architecture: "arm64" }], ["windows-package.json", { signed: false }],
    [native, { storageAddon: undefined }], [native, { cursorWorkerPolicyHash: "unexpected" }],
    [native, { distributionTrust: "unverified-validation-only" }]
  ] as const)("requires strict provenance in the Windows %s (%j)", (file, values) => {
    change(win, file, values);
    expect(verify).toThrow(/Windows:/);
  });

  it("rejects a changed installer even if someone replaced the checksum and package metadata", () => {
    const replacement = "different installer";
    const sha256 = sha(replacement);
    writeFileSync(join(win, winName), replacement);
    writeFileSync(join(win, "SHA256SUMS"), `${sha256}  ${winName}\n`);
    change(win, "windows-package.json", { installer: { fileName: winName, sha256, signatureStatus: "Valid" } });
    expect(verify).toThrow(/SHA-256 mismatch/);
  });

  it("rejects additional installer files and duplicate checksum lines", () => {
    writeFileSync(join(mac, "old.DMG"), "old");
    const sums = join(win, "SHA256SUMS");
    writeFileSync(sums, readFileSync(sums, "utf8").repeat(2));
    expect(verify).toThrow(/single versioned installer[\s\S]*SHA-256 mismatch/);
  });

  it("rejects missing, malformed or oversized evidence without echoing private data", () => {
    writeFileSync(join(mac, native), "{private diagnostic");
    writeFileSync(join(win, "windows-package.json"), "x".repeat(512 * 1024 + 1));
    expect(verify).toThrow(/malformed.*\nWindows: invalid or oversized/);
    expect(verify).not.toThrow(/private diagnostic/);
    expect(() => verifyDesktopReleasePair(join(root, "missing"), win, reviewed)).toThrow(/cannot read native output/);
  });

  it.skipIf(process.platform === "win32")("does not follow linked installers", () => {
    const outside = join(root, "other.dmg");
    renameSync(join(mac, macName), outside);
    symlinkSync(outside, join(mac, macName));
    expect(verify).toThrow(/invalid or oversized/);
  });

  it("requires distinct directories and independently supplied full revision and alpha version", () => {
    expect(() => verifyDesktopReleasePair(mac, mac, reviewed)).toThrow(/distinct/);
    expect(() => verifyDesktopReleasePair(mac, win, { ...reviewed, sourceCommit: "1234567" })).toThrow(/full reviewed/);
    expect(() => verifyDesktopReleasePair(mac, win, { ...reviewed, version: "../other" })).toThrow(/exact alpha/);
  });

  it("offers no CLI bypass for unsigned validation artifacts", () => {
    const result = spawnSync(process.execPath, [script, mac, win, "--source-commit", sourceCommit,
      "--version", version, "--allow-unsigned-validation"], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toMatchObject({ pairConsistency: "failed", releaseReady: false });
  });
});
