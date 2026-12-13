import { describe, expect, it } from "vitest";
import { desktopUpdateLink, desktopVersion, selectDesktopUpdate, supportedDesktop } from "./desktop-updates";

const base = "https://github.com/aleksandrsafiullin/VDT-Studio/releases";

function release(version: string, body = "Improved chart labels.") {
  const tag = "v" + version;
  const assets = ["arm64.dmg", "x64-setup.exe"].map(suffix => {
    const name = `VDT-Studio-${version}-${suffix}`;
    return { name, state: "uploaded", size: 123, browser_download_url: `${base}/download/${tag}/${name}` };
  });
  return {
    tag_name: tag, draft: false, prerelease: version.split("+")[0]!.includes("-"),
    html_url: `${base}/tag/${tag}`, published_at: "2026-12-13T10:00:00.000Z", assets, body
  };
}

describe("desktop release selection", () => {
  it.each([
    ["darwin", "arm64", true], ["win32", "x64", true], ["darwin", "x64", false],
    ["win32", "arm64", false], ["linux", "x64", false], ["unknown", "unknown", false]
  ] as const)("matches packaged runtime %s %s", (os, arch, allowed) => {
    expect(supportedDesktop(os, arch)).toBe(allowed);
  });

  it("orders numeric and nonnumeric prereleases and ignores build metadata", () => {
    const order = [
      "0.1.0-alpha", "0.1.0-alpha.9", "0.1.0-alpha.10", "0.1.0-alpha.999999999999999999999",
      "0.1.0-alpha.beta", "0.1.0-beta", "0.1.0-beta.11", "0.1.0-rc.1", "0.1.0", "0.1.1", "0.10.0", "1.0.0"
    ];
    for (const [index, value] of order.entries()) {
      for (const [other, tag] of order.entries()) {
        expect(Boolean(desktopUpdateLink(value + "+build.123", "v" + tag + "+build.456"))).toBe(other > index);
      }
    }
    expect(desktopUpdateLink("0.1.0-alpha.9", "v0.1.0-alpha.10+build.9")).toEqual({
      version: "0.1.0-alpha.10+build.9", address: base + "/tag/v0.1.0-alpha.10%2Bbuild.9"
    });
  });

  it.each(["1.0", "01.0.0", "1.01.0", "1.0.0-alpha.01", "1.0.0-a..b", "1.0.0+ab..1",
    "1.0.0?redirect=https://wrong.example", "1.0.0/../../other", "1.0.0\n", "1.0.0%2Ffile",
    "https://wrong.example", "2.0.0-" + "a".repeat(200), null])("rejects invalid versions and clipboard destinations %j", value => {
    expect(desktopVersion(value)).toBeUndefined();
    expect(desktopUpdateLink("0.1.0-alpha.1", value)).toBeUndefined();
  });

  it("selects the highest qualifying release independently of listing order, including alpha.9 to alpha.10", () => {
    const pair = release("0.1.0-alpha.10");
    const newer = release("0.1.0-alpha.11");
    expect(selectDesktopUpdate("0.1.0-alpha.9", [
      { ...release("2.0.0"), draft: true }, { ...newer, assets: newer.assets.slice(1) },
      pair, release("0.1.0-alpha.8")
    ])).toEqual({ status: "available", tag: pair.tag_name, notes: pair.body });
    expect(selectDesktopUpdate("0.1.0-alpha.9", [release("0.1.0"), pair])).toMatchObject({ tag: "v0.1.0" });
  });

  it("keeps stable versions on the stable channel and never offers a downgrade", () => {
    expect(selectDesktopUpdate("1.0.0", [release("2.0.0-alpha.1")])).toEqual({ status: "no_release" });
    expect(desktopUpdateLink("1.0.0", "v2.0.0-alpha.1")).toBeUndefined();
    expect(selectDesktopUpdate("1.0.0", [release("1.0.0")])).toEqual({ status: "current" });
    expect(selectDesktopUpdate("1.0.0", [release("0.2.1")])).toEqual({ status: "current" });
    expect(selectDesktopUpdate("1.0.0", [])).toEqual({ status: "no_release" });
    expect(selectDesktopUpdate("1.0.0", [{ ...release("2.0.0"), draft: true }])).toEqual({ status: "no_release" });
  });

  it("requires one nonempty uploaded installer of each exact architecture and version under the same tag", () => {
    const entry = release("1.1.0");
    const [mac, windows] = entry.assets;
    for (const assets of [
      [], [mac], [windows], [mac, mac, windows], [mac, release("1.2.0").assets[1]],
      [mac, { ...windows, size: 0 }], [{ ...mac, state: "new" }, windows],
      [mac, { ...windows, browser_download_url: "https://wrong.example/installer.exe" }],
      [mac, { ...windows, name: "VDT-Studio-1.1.0-arm64-setup.exe" }]
    ]) expect(selectDesktopUpdate("1.0.0", [{ ...entry, assets }])).toEqual({ status: "incomplete" });
  });

  it("withholds links for untrusted, mismatched or unpublished records", () => {
    const entry = release("1.1.0");
    for (const record of [
      null, {}, { ...entry, published_at: null }, { ...entry, published_at: "1" }, { ...entry, draft: undefined },
      { ...entry, prerelease: true }, { ...entry, tag_name: "v1.1.0#payload" },
      { ...entry, html_url: "https://github.com.evil.example/tag/v1.1.0" },
      { ...entry, html_url: base + "/tag/v2.1.0" }, { ...entry, html_url: "javascript:alert(1)" }
    ]) expect(selectDesktopUpdate("1.0.0", [record])).toEqual({ status: "invalid" });
  });

  it("returns bounded plain notes without HTML, image requests, control characters or supplied links", () => {
    const body = "## Changes\n<!-- private -->\n- [Faster loading](https://example.org)\n<img src='https://tracker.test'>\u202e" + "x".repeat(900);
    const result = selectDesktopUpdate("1.0.0", [release("1.1.0", body)]);
    expect(result).toMatchObject({ status: "available", notes: expect.stringMatching(/^Changes\n- Faster loading\n/) });
    if (result.status !== "available") throw new Error("Missing release.");
    expect(result.notes.length).toBeLessThanOrEqual(800);
    expect(result.notes).not.toMatch(/<|https|tracker|private|\u202e/);
  });
});
