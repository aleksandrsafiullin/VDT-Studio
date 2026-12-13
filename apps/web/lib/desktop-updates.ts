/** Fixed release origin. Never follow URLs supplied in a release or a request. */
const repository = "aleksandrsafiullin/VDT-Studio";
const releases = `https://github.com/${repository}/releases`;
export const DESKTOP_RELEASES_API = `https://api.github.com/repos/${repository}/releases`;

export type DesktopUpdate =
  | { status: "available"; tag: string; notes: string }
  | { status: "current" | "no_release" | "incomplete" | "unsupported" | "limited" | "unavailable" | "invalid" };

interface Version {
  text: string;
  core: string[];
  pre: string[];
}

/** Build metadata is validated but never affects precedence. */
export function desktopVersion(value: unknown): Version | undefined {
  if (typeof value !== "string" || value.length > 128) return;
  const match = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(value);
  if (!match) return;
  const pre = match[2]?.split(".") ?? [];
  if (pre.some(id => /^0\d+$/.test(id))) return;
  return { text: value, core: match[1]!.split("."), pre };
}

/** Compare numeric identifiers as decimal strings so large identifiers stay exact. */
function identifiers(left: string[], right: string[]) {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const a = left[i]!, b = right[i]!;
    if (a === b) continue;
    const numericA = /^\d+$/.test(a), numericB = /^\d+$/.test(b);
    if (numericA !== numericB) return numericA ? -1 : 1;
    if (numericA && a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : 1;
  }
  return left.length - right.length;
}

function compare(left: Version, right: Version) {
  const base = identifiers(left.core, right.core);
  if (base) return base;
  if (!left.pre.length) return right.pre.length ? 1 : 0;
  if (!right.pre.length) return -1;
  return identifiers(left.pre, right.pre);
}

export function supportedDesktop(platform: string, architecture: string) {
  return (platform === "darwin" && architecture === "arm64") || (platform === "win32" && architecture === "x64");
}

function tagVersion(tag: unknown) {
  return typeof tag === "string" ? desktopVersion(tag.replace(/^v/, "")) : undefined;
}

/** Revalidate the tag and channel before making a clipboard address in the UI. */
export function desktopUpdateLink(installed: unknown, tag: unknown) {
  const current = desktopVersion(installed), candidate = tagVersion(tag);
  if (!current || !candidate || (!current.pre.length && candidate.pre.length) || compare(candidate, current) <= 0) return;
  return { version: candidate.text, address: `${releases}/tag/${encodeURIComponent(String(tag))}` };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function notes(body: unknown) {
  if (typeof body !== "string") return "";
  const plain = body.slice(0, 4096)
    .replace(/<!--[\s\S]*?-->|<[^>]*>/g, "")
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/(?:https?:\/\/|www\.)\S+/gi, "")
    .split("\n").map(line => line.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().replace(/^#+\s+/, ""))
    .filter(Boolean).join("\n");
  return plain.length > 800 ? plain.slice(0, 799).trimEnd() + "…" : plain;
}

function installerPair(assets: unknown[], tag: string, version: string) {
  for (const suffix of ["arm64.dmg", "x64-setup.exe"]) {
    const name = `VDT-Studio-${version}-${suffix}`;
    const matches = assets.filter(asset => record(asset) && asset.name === name);
    const asset = matches[0];
    if (!record(asset) || matches.length !== 1 || asset.state !== "uploaded"
      || typeof asset.size !== "number" || !Number.isSafeInteger(asset.size) || asset.size <= 0) return false;
    const expected = `${releases}/download/${tag}/${name}`;
    if (asset.browser_download_url !== expected && asset.browser_download_url !== expected.replaceAll("+", "%2B")) return false;
  }
  return true;
}

/** GitHub order is not SemVer order. Evaluate the complete bounded list before offering a version. */
export function selectDesktopUpdate(installed: string, entries: unknown[]): DesktopUpdate {
  const current = desktopVersion(installed);
  if (!current) return { status: "unsupported" };
  let best: { version: Version; tag: string; body: unknown } | undefined;
  let invalid = false, incomplete = false;
  for (const entry of entries) {
    if (record(entry) && entry.draft === true) continue;
    if (!record(entry) || entry.draft !== false || typeof entry.tag_name !== "string"
      || typeof entry.prerelease !== "boolean" || !Array.isArray(entry.assets)
      || typeof entry.published_at !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(entry.published_at)
      || !Number.isFinite(Date.parse(entry.published_at))) {
      invalid = true;
      continue;
    }
    const tag = entry.tag_name, version = tagVersion(tag);
    if (!version || Boolean(version.pre.length) !== entry.prerelease
      || (entry.html_url !== `${releases}/tag/${tag}` && entry.html_url !== `${releases}/tag/${encodeURIComponent(tag)}`)) {
      invalid = true;
      continue;
    }
    if (entry.prerelease && !current.pre.length) continue;
    if (!installerPair(entry.assets, tag, version.text)) {
      if (compare(version, current) > 0) incomplete = true;
      continue;
    }
    if (!best || compare(version, best.version) > 0) best = { tag, version, body: entry.body };
  }
  if (best && compare(best.version, current) > 0) return { status: "available", tag: best.tag, notes: notes(best.body) };
  if (incomplete) return { status: "incomplete" };
  if (invalid) return { status: "invalid" };
  return { status: best ? "current" : "no_release" };
}
