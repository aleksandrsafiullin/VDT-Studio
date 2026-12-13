import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsNav } from "./settings-nav";
import { sanitizeSupportBuildInfo } from "@/lib/support-diagnostics";
import { DesktopUpdateCheck, SupportSettings } from "./support-settings";

describe("Help and feedback entry point", () => {
  it.each([["darwin", "arm64"], ["win32", "x64"]])("offers a manual desktop check on %s %s without a prefilled release link", (platform, architecture) => {
    const build = sanitizeSupportBuildInfo({ version: "1.0.0-alpha.9+build.10", platform, architecture });
    const html = renderToStaticMarkup(<DesktopUpdateCheck build={build} />);
    expect(html).toContain("Check for updates");
    expect(html).toContain("Checks GitHub on request.");
    expect(html).not.toContain('disabled=""');
    expect(html).not.toContain("https://");
    expect(html).not.toContain("Copy release link");
  });

  it("disables the manual control if build metadata is missing", () => {
    const html = renderToStaticMarkup(<DesktopUpdateCheck build={sanitizeSupportBuildInfo({})} />);
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>.*?Check for updates/s);
  });

  it("exposes a keyboard-operable Settings navigation button", () => {
    const html = renderToStaticMarkup(<SettingsNav activeSection="support" onSelect={() => {}} />);
    expect(html).toContain('aria-current="page" data-testid="settings-nav-support"');
    expect(html).toContain("Help &amp; feedback");
    expect(html).toContain('<button type="button"');
  });

  it("requires preparing a preview before download and provides native-safe guide/report addresses", () => {
    const html = renderToStaticMarkup(<SupportSettings />);
    expect(html).toContain("Prepare diagnostic report");
    const checkbox = html.match(/<input[^>]+type="checkbox"[^>]*>/)?.[0];
    expect(checkbox).toContain('aria-describedby="support-model-warning"');
    expect(checkbox).not.toContain('checked');
    expect(html).toContain("Include model names");
    expect(html).toContain("may contain private names, paths or domains");
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>.*?Download diagnostics/s);
    expect(html).not.toContain('<textarea');
    expect(html).toContain('aria-label="Setup guide address"');
    expect(html).toContain('aria-label="Report address"');
    expect(html).toContain("No report is sent automatically");
    expect(html).not.toContain("target=\"_blank\"");
  });
});
