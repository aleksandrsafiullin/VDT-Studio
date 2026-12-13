import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const COMMIT = /^[a-f0-9]{40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const ALPHA = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-alpha\.(?:0|[1-9]\d*)$/;
const PLATFORMS = [
  { name: "macOS", platform: "darwin", architecture: "arm64", metadata: "macos-package.json", suffix: "arm64.dmg" },
  { name: "Windows", platform: "win32", architecture: "x64", metadata: "windows-package.json", suffix: "x64-setup.exe" }
];

class PairError extends Error {}
const digest = value => typeof value === "string" && SHA256.test(value);

// Only fixed filenames within each native output are read. Hash the installer
// in chunks, without executing it, mounting it or loading it into memory.
function readArtifact(root, name, maxTextBytes = 0) {
  const target = join(root, name);
  let fd;
  try {
    const before = lstatSync(target);
    if (!before.isFile() || before.isSymbolicLink() || !Number.isSafeInteger(before.size) || before.size <= 0
      || (maxTextBytes && before.size > maxTextBytes)) throw new PairError(`invalid or oversized ${name}`);
    fd = openSync(target, "r");
    const stat = fstatSync(fd);
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) throw new PairError(`${name} changed during verification`);
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(maxTextBytes ? stat.size : 256 * 1024);
    let size = 0;
    while (size < stat.size) {
      const offset = maxTextBytes ? size : 0;
      const count = readSync(fd, buffer, offset, Math.min(stat.size - size, buffer.length - offset));
      if (!count) throw new PairError(`truncated ${name}`);
      hash.update(buffer.subarray(offset, offset + count));
      size += count;
    }
    const after = lstatSync(target);
    if (after.size !== size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino || after.dev !== before.dev) {
      throw new PairError(`${name} changed during verification`);
    }
    return { size, sha256: hash.digest("hex"), text: maxTextBytes ? buffer.toString("utf8").replace(/\r?\n$/, "") : "" };
  } catch (error) {
    if (error instanceof PairError) throw error;
    throw new PairError(`missing or unreadable ${name}`);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function report(root, name) {
  const { text, sha256 } = readArtifact(root, name, 512 * 1024);
  let value;
  try { value = JSON.parse(text); } catch { throw new PairError(`malformed ${name}`); }
  if (value?.schemaVersion !== 1) throw new PairError(`unsupported ${name} schema`);
  return { value, sha256 };
}

function checkNativeOutput(root, target, sourceCommit, version, problems) {
  const { platform, architecture, suffix } = target;
  const check = (ok, message) => { if (!ok) problems.push(`${target.name}: ${message}`); };
  const fileName = `VDT-Studio-${version}-${suffix}`;
  const installers = readdirSync(root).filter(name => /\.(dmg|exe)$/i.test(name));
  check(installers.length === 1 && installers[0] === fileName, "expected a single versioned installer");
  const { value: pkg, sha256: metadataSha256 } = report(root, target.metadata);
  const { value: native, sha256: nativeReportSha256 } = report(root, "native-artifact-verification.json");
  check(readArtifact(root, "SOURCE_COMMIT", 128).text === sourceCommit
    && pkg.sourceCommit === sourceCommit && native.sourceCommit === sourceCommit, "source commit mismatch");
  check([pkg, native].every(value => value.version === version && value.platform === platform
    && value.architecture === architecture && value.installer?.fileName === fileName), "version, platform, architecture or filename mismatch");
  check(pkg.qualification === "unverified" && pkg.dirty !== true && pkg.validationOnly !== true
    && pkg.signed === true && native.artifactIntegrity === "passed" && native.distributionTrust === "passed",
    "strict signed native verification is absent or failed");
  check(native.releaseReady === false && native.installedApplicationQualification === "unverified"
    && native.liveProviderQualification === "unverified", "unexpected native qualification claims");
  check(typeof pkg.nodeVersion === "string" && /^24\.\d+\.\d+$/.test(pkg.nodeVersion) && pkg.nodeVersion === native.nodeVersion
    && [native.sidecarSha256, native.parserWorkerSha256, native.skillLibrarySha256, native.thirdPartyNoticeInventorySha256]
      .every(digest)
    && Number.isSafeInteger(native.thirdPartyNoticeTextCount) && native.thirdPartyNoticeTextCount > 0
    && native.imageOptimization === "disabled" && native.unusedNativeImageResources === "absent"
    && isDeepStrictEqual(pkg.cursorIsolation, native.cursorIsolation), "native runtime or resource evidence mismatch");
  if (native.cursorIsolation !== undefined) {
    const keys = platform === "darwin" ? ["activation"] : ["activation", "preload", "worker"];
    check(native.cursorIsolation && isDeepStrictEqual(Object.keys(native.cursorIsolation).sort(), keys)
      && keys.every(key => digest(native.cursorIsolation[key])), "Cursor resource hashes missing or invalid");
  }
  if (platform === "darwin") {
    check(pkg.notarized === true && pkg.installer?.signatureStatus === "developer-id", "Developer ID or notarization missing");
  } else {
    check(pkg.validationOnly === false && pkg.dirty === false && pkg.installer?.signatureStatus === "Valid"
      && [pkg.applicationSignature, pkg.nodeSignature].every(signature =>
        signature?.status === "Valid" && typeof signature.thumbprint === "string"
        && /^[0-9a-f]{40}$/i.test(signature.thumbprint)), "Authenticode evidence missing or inconsistent");
    const addon = native.storageAddon;
    check(addon?.schemaVersion === 1 && addon.fileName === "windows-storage.node" && addon.nodeVersion === pkg.nodeVersion
      && addon.architecture === architecture && addon.nodeApiVersion === 8 && digest(addon.sha256)
      && (!native.cursorIsolation || /^sha256:[a-f0-9]{64}$/.test(native.cursorWorkerPolicyHash))
      && pkg.cursorWorkerPolicyHash === native.cursorWorkerPolicyHash, "Windows native resource evidence mismatch");
  }
  const { size, sha256 } = readArtifact(root, fileName);
  check(pkg.installer?.sha256 === sha256 && native.installer?.sha256 === sha256
    && readArtifact(root, "SHA256SUMS", 4096).text === `${sha256}  ${fileName}`, "installer SHA-256 mismatch");
  return { platform, architecture, fileName, size, sha256, metadataSha256, nativeReportSha256 };
}

/** Compare trusted reports from each native host to the exact staged bytes.
 * The reports themselves need independent provenance. This cannot attest OS
 * trust on another host or approve installed behavior, publication or signing. */
export function verifyDesktopReleasePair(macDirectory, windowsDirectory, { sourceCommit, version } = {}) {
  if (typeof sourceCommit !== "string" || !COMMIT.test(sourceCommit)) throw new PairError("expected a full reviewed source commit");
  if (typeof version !== "string" || version.length > 128 || !ALPHA.test(version)) throw new PairError("expected an exact alpha version");
  const problems = [], roots = new Set(), installers = [];
  for (const [index, target] of PLATFORMS.entries()) {
    try {
      const directory = index === 0 ? macDirectory : windowsDirectory;
      if (!lstatSync(directory).isDirectory()) throw new PairError("expected a regular output directory");
      const root = realpathSync(directory);
      if (roots.has(root)) throw new PairError("platform outputs must be distinct");
      roots.add(root);
      installers.push(checkNativeOutput(root, target, sourceCommit, version, problems));
    } catch (error) {
      problems.push(`${target.name}: ${error instanceof PairError ? error.message : "cannot read native output"}`);
    }
  }
  if (problems.length) throw new PairError(problems.join("\n"));
  return {
    schemaVersion: 1, sourceCommit, version, installers, pairConsistency: "passed",
    installedApplicationQualification: "unverified", liveProviderQualification: "unverified", releaseReady: false
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mac, windows, commitFlag, sourceCommit, versionFlag, version, ...other] = process.argv.slice(2);
  try {
    if (!mac || !windows || commitFlag !== "--source-commit" || versionFlag !== "--version" || !version || other.length) {
      throw new PairError("Usage: node scripts/verify-desktop-release-pair.mjs MAC_OUTPUT WINDOWS_OUTPUT --source-commit FULL_SHA --version VERSION");
    }
    const result = verifyDesktopReleasePair(mac, windows, { sourceCommit, version });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(JSON.stringify({ pairConsistency: "failed", releaseReady: false,
      error: error instanceof PairError ? error.message : "verification failed" }, null, 2) + "\n");
    process.exitCode = 1;
  }
}
