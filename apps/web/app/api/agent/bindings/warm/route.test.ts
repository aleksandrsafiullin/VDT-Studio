import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cliSessionModelBindingId } from "../../runs/cli-session-model-binding";
import { isCliSessionCanaryEnabled, selectWarmCliBinding } from "../../runs/runtime";
import { POST } from "./route";

vi.mock("../../runs/runtime", () => ({
  isCliSessionCanaryEnabled: vi.fn(),
  selectWarmCliBinding: vi.fn()
}));

const codex = "codex_session_canary";
const claude = "claude_session_canary";
const validBody = JSON.stringify({ bindingId: codex });

function request(body = validBody, headers: Record<string, string> = {}) {
  return new Request("http://localhost:3000/api/agent/bindings/warm", {
    method: "POST",
    headers: { host: "localhost:3000", origin: "http://localhost:3000", "content-type": "application/json", ...headers },
    body
  });
}

beforeEach(() => {
  vi.stubEnv("VDT_APP_MODE", "development_web");
  vi.mocked(isCliSessionCanaryEnabled).mockReturnValue(true);
  vi.mocked(selectWarmCliBinding).mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("CLI warm binding admission", () => {
  it.each([
    codex, claude, cliSessionModelBindingId(codex, "model-a", "high"), cliSessionModelBindingId(claude, "model-b"), null
  ])("forwards only the selected binding or explicit release (%s)", async (bindingId) => {
    const response = await POST(request(JSON.stringify({ bindingId }).padEnd(512), {
      host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json; charset=utf-8"
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true });
    expect(vi.mocked(selectWarmCliBinding).mock.calls).toEqual([[bindingId]]);
  });

  it("requires both a trusted local application and the CLI session canary", async () => {
    vi.stubEnv("VDT_APP_MODE", "hosted_web");
    expect((await POST(request())).status).toBe(403);
    vi.stubEnv("VDT_APP_MODE", "desktop");
    vi.mocked(isCliSessionCanaryEnabled).mockReturnValue(false);
    expect((await POST(request())).status).toBe(403);
    expect(selectWarmCliBinding).not.toHaveBeenCalled();
  });

  it("requires the direct local origin even for a release", async () => {
    const missingOrigin = request();
    missingOrigin.headers.delete("origin");
    for (const input of [
      missingOrigin,
      request(validBody, { host: "remote.example:3000", origin: "http://remote.example:3000" }),
      request(validBody, { origin: "http://localhost:4000", "x-forwarded-host": "localhost:4000" }),
      request('{"bindingId":null}', { "sec-fetch-site": "cross-site" })
    ]) expect((await POST(input)).status).toBe(403);
    expect(selectWarmCliBinding).not.toHaveBeenCalled();
  });

  it("rejects non-JSON, malformed, oversized and out-of-scope requests before dispatch", async () => {
    expect((await POST(request(validBody, { "content-type": "text/plain" }))).status).toBe(415);
    for (const body of [
      "{", "{}", "null", validBody.padEnd(513),
      JSON.stringify({ bindingId: codex, command: "/private/fixture" }),
      JSON.stringify({ bindingId: null, providerConfig: { apiKey: "private-fixture" } }),
      ...[false, "", "cursor_session_canary", "model_agent_default", codex + "_model_" + "a".repeat(63),
        claude + "_model_" + "z".repeat(64)].map(bindingId => JSON.stringify({ bindingId }))
    ]) {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false });
    }
    expect(selectWarmCliBinding).not.toHaveBeenCalled();
  });

  it("does not substitute a default binding or expose host failure details", async () => {
    const bindingId = cliSessionModelBindingId(claude, "stale");
    vi.mocked(selectWarmCliBinding).mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("private-fixture"));
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await POST(request(JSON.stringify({ bindingId })));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ ok: false });
    }
    expect(vi.mocked(selectWarmCliBinding).mock.calls).toEqual([[bindingId], [bindingId]]);
  });
});
