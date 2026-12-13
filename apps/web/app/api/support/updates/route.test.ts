import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const host = "http://127.0.0.1:37541";
const local = host + "/api/support/updates";
const api = "https://api.github.com/repos/aleksandrsafiullin/VDT-Studio/releases?per_page=100&page=";
const headers = { origin: host, "x-vdt-update-check": "manual" };
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const originalArch = Object.getOwnPropertyDescriptor(process, "arch")!;
const outbound = vi.fn<typeof fetch>();

function platform(os: string, architecture: string) {
  Object.defineProperty(process, "platform", { ...originalPlatform, value: os });
  Object.defineProperty(process, "arch", { ...originalArch, value: architecture });
}

function request(url = local, extra: Record<string, string> = {}) {
  return new Request(url, { method: "POST", headers: { ...headers, ...extra } });
}

beforeEach(() => {
  platform("darwin", "arm64");
  vi.stubEnv("VDT_APP_MODE", "desktop");
  vi.stubEnv("NEXT_PUBLIC_VDT_BUILD_VERSION", "0.1.0-alpha.9");
  vi.stubGlobal("fetch", outbound.mockReset());
});
afterEach(() => {
  Object.defineProperty(process, "platform", originalPlatform);
  Object.defineProperty(process, "arch", originalArch);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("manual desktop update check", () => {
  it.each([["darwin", "arm64"], ["win32", "x64"]])("checks public releases from %s/%s using only fixed request fields", async (os, arch) => {
    platform(os, arch);
    vi.stubEnv("GITHUB_TOKEN", "private-host-token");
    const base = "https://github.com/aleksandrsafiullin/VDT-Studio/releases";
    const assets = ["arm64.dmg", "x64-setup.exe"].map(suffix => {
      const name = `VDT-Studio-0.1.0-alpha.10-${suffix}`;
      return { name, state: "uploaded", size: 20, browser_download_url: `${base}/download/v0.1.0-alpha.10/${name}` };
    });
    outbound.mockResolvedValueOnce(Response.json([{
      draft: false, prerelease: true, published_at: "2026-12-13T00:00:00Z", tag_name: "v0.1.0-alpha.10",
      html_url: base + "/tag/v0.1.0-alpha.10", body: "Minor fixes", author: { id: "private" }, assets
    }]));
    const response = await POST(request(local, { authorization: "Bearer private", cookie: "session=secret", "x-project": "private-tree" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "available", tag: "v0.1.0-alpha.10", notes: "Minor fixes" });
    expect(outbound.mock.calls).toEqual([[api + 1, {
      method: "GET", redirect: "error", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { Accept: "application/vnd.github+json", "User-Agent": "VDT-Studio" }, signal: expect.any(AbortSignal)
    }]]);
  });

  it("rejects remote, cross-origin, nonmanual and configurable destinations before making a request", async () => {
    for (const invalid of [
      new Request(local, { headers }), request("https://remote.example/api/support/updates"),
      request(local, { origin: "http://127.0.0.1:37542" }), request(local, { "sec-fetch-site": "cross-site" }),
      request(local, { "x-vdt-update-check": "" }), request(local, { host: "remote.example" }),
      request(local + "?url=https://untrusted.example")
    ]) expect((await POST(invalid)).status).toBe(403);
    for (const mode of ["hosted_web", "development_web"]) {
      vi.stubEnv("VDT_APP_MODE", mode);
      expect((await POST(request())).status).toBe(403);
    }
    expect(outbound).not.toHaveBeenCalled();
  });

  it("avoids network traffic if the installed build is unsupported or unidentified", async () => {
    platform("darwin", "x64");
    expect(await (await POST(request())).json()).toEqual({ status: "unsupported" });
    platform("win32", "x64");
    vi.stubEnv("NEXT_PUBLIC_VDT_BUILD_VERSION", "not-a-version");
    expect(await (await POST(request())).json()).toEqual({ status: "unsupported" });
    expect(outbound).not.toHaveBeenCalled();
  });

  it.each([403, 429, 302, 503])("does not follow redirects, retry or expose GitHub error bodies (%i)", async status => {
    outbound.mockResolvedValueOnce(new Response("private diagnostic", { status, headers: { location: "https://wrong.example/" } }));
    const response = await POST(request());
    expect(await response.json()).toEqual({ status: [403, 429].includes(status) ? "limited" : "unavailable" });
    expect(outbound).toHaveBeenCalledTimes(1);
  });

  it("handles offline, malformed and oversized responses without reporting a successful check", async () => {
    outbound.mockRejectedValueOnce(new Error("private offline details"))
      .mockResolvedValueOnce(new Response("{"))
      .mockResolvedValueOnce(Response.json({ download: "https://wrong.example/" }))
      .mockResolvedValueOnce(new Response("[]", { headers: { "content-length": "4000000" } }));
    for (const status of ["unavailable", "invalid", "invalid", "unavailable"]) {
      const response = await POST(request());
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({ status });
    }
  });

  it("cancels unfinished checks without another network request", async () => {
    const controller = new AbortController();
    outbound.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("cancelled");
    });
    const response = await POST(new Request(local, { method: "POST", headers, signal: controller.signal }));
    expect(await response.json()).toEqual({ status: "unavailable" });
    expect(outbound).toHaveBeenCalledTimes(1);
    expect(outbound.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("never follows supplied pagination URLs or treats an incomplete listing as current", async () => {
    outbound.mockImplementation(async () => Response.json([], { headers: { link: '<https://wrong.example>; rel="next"' } }));
    expect(await (await POST(request())).json()).toEqual({ status: "invalid" });
    expect(outbound.mock.calls.map(([url]) => url)).toEqual([api + 1, api + 2, api + 3]);
  });
});
