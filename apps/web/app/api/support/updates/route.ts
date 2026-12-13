import { readBoundedText } from "@vdt-studio/ai-harness/browser";
import { resolveVdtAppModeForRequest } from "@/lib/app-mode";
import { hasSameLocalOrigin } from "@/lib/local-request-origin";
import { compiledSupportBuildInfo } from "@/lib/support-diagnostics";
import {
  DESKTOP_RELEASES_API, selectDesktopUpdate, supportedDesktop, type DesktopUpdate
} from "@/lib/desktop-updates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(result: DesktopUpdate, status = 200) {
  return Response.json(result, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  if (request.method !== "POST" || resolveVdtAppModeForRequest(request) !== "desktop" || !hasSameLocalOrigin(request)
    || request.headers.get("x-vdt-update-check") !== "manual" || new URL(request.url).search) {
    return reply({ status: "unsupported" }, 403);
  }
  const { version } = compiledSupportBuildInfo();
  if (!version || !supportedDesktop(process.platform, process.arch)) return reply({ status: "unsupported" });

  // One deadline covers the entire check. The Link header can only request
  // another numeric page of this exact endpoint, never another destination.
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8_000)]);
  const entries: unknown[] = [];
  try {
    for (let page = 1; page <= 3; page++) {
      signal.throwIfAborted();
      const response = await fetch(`${DESKTOP_RELEASES_API}?per_page=100&page=${page}`, {
        method: "GET", cache: "no-store", credentials: "omit", redirect: "error",
        referrerPolicy: "no-referrer", signal,
        headers: { Accept: "application/vnd.github+json", "User-Agent": "VDT-Studio" }
      });
      if (response.status !== 200 || response.redirected) {
        await response.body?.cancel();
        return response.status === 403 || response.status === 429
          ? reply({ status: "limited" }, 429)
          : reply({ status: "unavailable" }, 502);
      }
      const text = await readBoundedText(response, 2 * 1024 * 1024, "GitHub releases", signal);
      const releases: unknown = JSON.parse(text);
      if (!Array.isArray(releases) || releases.length > 100) return reply({ status: "invalid" }, 502);
      entries.push(...releases);
      if (!/\brel="next"/i.test(response.headers.get("link") ?? "")) {
        return reply(selectDesktopUpdate(version, entries));
      }
    }
    return reply({ status: "invalid" }, 502);
  } catch (error) {
    return reply({ status: error instanceof SyntaxError ? "invalid" : "unavailable" }, 502);
  }
}
