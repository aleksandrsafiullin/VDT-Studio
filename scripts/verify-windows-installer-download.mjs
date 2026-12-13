import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sha256 = /^[a-f0-9]{64}$/;
const alpha = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-alpha\.(?:0|[1-9]\d*)$/;

async function checkedFile(directory, name, limit = Infinity) {
  const path = join(directory, name);
  const stat = await lstat(path);
  if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error(`Invalid downloaded file: ${name}`);
  return path;
}

// The ordinary installation smoke uses the same run's build outputs. The
// manual connection diagnostic replays one reviewed archive independently.
export const providerCandidate = Object.freeze({
  sourceCommit: "76a43b33cf03ce44e960144ca0424754a23dd95e",
  version: "0.1.0-alpha.3",
  installerSha256: "96895b4a091324c7e2014d823524baf1bdcf4009d072339805e791b3aba6fda2",
  applicationSha256: "6096c3afae0a24527f7b92e88068d98c48ce34d2dab250f22d05c8fea5895ac0"
});

export async function verifyInstallerDownload(directory, { sourceCommit, version, installerSha256, applicationSha256 }) {
  if (!/^[a-f0-9]{40}$/.test(sourceCommit) || !alpha.test(version)
    || !sha256.test(installerSha256) || !sha256.test(applicationSha256)) {
    throw new Error("Expected a reviewed commit, alpha version and two build job digests.");
  }
  const text = async name => (await readFile(await checkedFile(directory, name, 512 * 1024), "utf8")).replace(/\r?\n$/, "");
  const fileName = `VDT-Studio-${version}-x64-setup.exe`;
  const installers = (await readdir(directory)).filter(name => /\.exe$/i.test(name));
  if (installers.length !== 1 || installers[0] !== fileName) throw new Error("Expected one matching Windows installer.");
  const metadata = JSON.parse(await text("windows-package.json"));
  const receipt = JSON.parse(await text("native-artifact-verification.json"));
  if (await text("SOURCE_COMMIT") !== sourceCommit || await text("SHA256SUMS") !== `${installerSha256}  ${fileName}`
    || ![metadata, receipt].every(record => record.schemaVersion === 1 && record.sourceCommit === sourceCommit
      && record.version === version && record.platform === "win32" && record.architecture === "x64"
      && record.installer?.fileName === fileName && record.installer.sha256 === installerSha256)
    || metadata.dirty !== false || metadata.signed !== false || metadata.validationOnly !== true
    || receipt.artifactIntegrity !== "passed" || receipt.distributionTrust !== "unverified-validation-only"
    || receipt.releaseReady !== false || !sha256.test(receipt.storageAddon?.sha256)) {
    throw new Error("Downloaded candidate metadata or verification report does not match this validation build.");
  }
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(await checkedFile(directory, fileName))) hash.update(chunk);
  if (hash.digest("hex") !== installerSha256) throw new Error("Downloaded Windows installer checksum mismatch.");
  return { sourceCommit, version, fileName, installerSha256, applicationSha256,
    addonSha256: receipt.storageAddon.sha256, validationOnly: true, releaseReady: false };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const result = await verifyInstallerDownload(process.argv[2], process.argv[3] === "--provider-candidate" ? providerCandidate :
    { version, sourceCommit: process.env.GITHUB_SHA,
    installerSha256: process.env.INSTALLER_SHA256, applicationSha256: process.env.APPLICATION_SHA256 });
  console.log(JSON.stringify(result));
}
