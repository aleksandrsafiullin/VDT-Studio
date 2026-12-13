import test from "node:test";
import assert from "node:assert/strict";
import { get } from "node:http";
import { createHash } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { probe } from "./probe.mjs";
import { browserCommand } from "./cli.mjs";

globalThis.fetch = () => { throw new Error("Real fetch forbidden in this suite."); };
const auth = "https://auth.openai.com";
const api = "https://api.openai.com/v1";
const config = {
  issuer: auth, authorization_endpoint: auth + "/api/accounts/authorize",
  token_endpoint: auth + "/api/accounts/oauth/token", revocation_endpoint: auth + "/api/accounts/oauth/revoke",
  jwks_uri: auth + "/.well-known/jwks.json"
};
const grant = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const hostId = "urn:uuid:36b5a217-81ed-4685-aced-123456789abc";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const key = { ...await exportJWK(publicKey), kid: "test", alg: "RS256", use: "sig" };
const next = "data: " + JSON.stringify({ type: "response.completed", response: { status: "completed" } }) + "\r\n\r\n";

// The sole real socket is a one-use listener on the test process's loopback address.
function visit(raw, headers = {}) {
  const url = new URL(raw);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(url.port);
  return new Promise((resolve, reject) => {
    get(url, { headers, agent: false }, res => {
      res.resume();
      resolve(res);
    }).on("error", reject);
  });
}

async function fixture(options = {}) {
  const calls = [], logs = [], visits = [];
  let login;
  const signal = AbortSignal.timeout(3000);
  const openBrowser = async start => {
    const page = await visit(start);
    login = new URL(page.headers.location);
    const params = login.searchParams;
    const callback = new URL(params.get("redirect_uri"));
    callback.search = new URLSearchParams({
      state: params.get("state"), code: "secret-code", client_id: "oaiapp_test", scope: grant
    });
    if (options.checkLoopback) {
      visits.push((await visit(start)).statusCode);
      visits.push((await visit(callback, { Host: "other.invalid" })).statusCode);
      const wrong = new URL(callback);
      wrong.searchParams.set("state", "wrong-state");
      visits.push((await visit(wrong)).statusCode);
      wrong.searchParams.append("state", params.get("state"));
      visits.push((await visit(wrong)).statusCode);
    }
    options.callback?.(callback.searchParams);
    await visit(callback);
  };
  async function request(url, init) {
    calls.push({ url, ...init });
    if (url === auth + "/.well-known/openid-configuration") return Response.json({ ...config, ...options.discovery });
    if (url === config.token_endpoint) {
      const now = Math.floor(Date.now() / 1000);
      const id = await new SignJWT({ iss: auth, aud: "oaiapp_test", sub: "secret-profile", nonce: login.searchParams.get("nonce"),
        exp: now + 120, iat: now, ...options.claims }).setProtectedHeader({ kid: "test", alg: "RS256" }).sign(privateKey);
      return Response.json({
        id_token: options.broken ? id.slice(0, -8) + "wrongkey" : id, access_token: "secret-access", token_type: "Bearer",
        expires_in: 3600, refresh_token: "secret-refresh", scope: options.scope ?? grant
      });
    }
    if (url === config.jwks_uri) return Response.json({ keys: [key] });
    if (url === api + "/models") return Response.json({ models: [
      { slug: "first", display_name: "First", visibility: "list" },
      { slug: "hidden", visibility: "hidden" }, { slug: "second", visibility: "list" }
    ] });
    if (url === api + "/responses") {
      const data = options.stream ?? next;
      const body = new ReadableStream({ start(controller) {
        for (const part of [data.slice(0, 4), data.slice(4, -1), data.slice(-1)]) controller.enqueue(Buffer.from(part));
        controller.close();
      } });
      return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    }
    if (url === config.revocation_endpoint) return new Response(null, { status: options.revocation ?? 200 });
    throw new Error("Unrecognized mock URL.");
  }
  const ok = await probe({ hostId: options.hostId ?? hostId, signal, openBrowser, request,
    chooseModel: options.model ? async () => options.model : undefined, log: text => logs.push(text) });
  assert.doesNotMatch(logs.join("\n"), /secret-|oaiapp_|eyJ|hidden|127\.0\.0\.1/);
  for (const call of calls) {
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    if (!call.url.startsWith(api)) assert.equal(call.headers?.Authorization, undefined);
  }
  return { ok, calls, visits, login, logs: logs.join("\n"), urls: calls.map(call => call.url) };
}

test("system URL handlers accept only a local launch ticket, including Windows without a shell", () => {
  const url = "http://127.0.0.1:52123/start/" + "A".repeat(43);
  assert.deepEqual(browserCommand("win32", "C:\\Windows", url), [
    "C:\\Windows\\System32\\rundll32.exe", ["C:\\Windows\\System32\\url.dll,FileProtocolHandler", url]
  ]);
  assert.deepEqual(browserCommand("darwin", undefined, url), ["/usr/bin/open", [url]]);
  assert.deepEqual(browserCommand("linux", undefined, url), ["/usr/bin/xdg-open", [url]]);
  for (const root of [undefined, ".\\Windows", "\\\\host\\Windows", "C:\\Windows\\..\\Windows"]) {
    assert.throws(() => browserCommand("win32", root, url));
  }
  for (const unsafe of [url + "?code=fake", url.replace("127.0.0.1", "localhost"), url.replace("52123", "99999"),
    url.replace("/start/", "/auth/callback/"), "https://other.invalid", config.authorization_endpoint]) {
    assert.throws(() => browserCommand("win32", "C:\\Windows", unsafe));
  }
});

test("catalog only, exact code exchange and one-use callback, fresh PKCE, state and nonce", async () => {
  const result = await fixture({ checkLoopback: true });
  assert.equal(result.ok, true, result.logs);
  assert.deepEqual(result.visits, [404, 400, 400, 400]);
  const query = result.login.searchParams;
  assert.equal(result.login.origin + result.login.pathname, config.authorization_endpoint);
  assert.equal(query.get("client_id"), "dynamic_agent_client");
  assert.equal(query.get("ext_agent_host_id"), hostId);
  assert.equal(query.get("agent_name_hint"), "VDT Studio");
  assert.equal(query.get("scope"), grant);
  assert.equal(query.get("resource"), api);
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.match(query.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  const token = result.calls[1];
  assert.equal(token.url, config.token_endpoint);
  assert.equal(token.method, "POST");
  const verifier = token.body.get("code_verifier");
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), query.get("code_challenge"));
  assert.deepEqual(Object.fromEntries(token.body), { client_id: "oaiapp_test", grant_type: "authorization_code",
    code: "secret-code", code_verifier: verifier, redirect_uri: query.get("redirect_uri"), resource: api });
  assert.equal(result.urls.includes(api + "/responses"), false);
  assert.match(result.logs, /First \(first\)[\s\S]*second/);
  assert.equal(result.calls.at(-1).url, config.revocation_endpoint);
  assert.deepEqual(Object.fromEntries(result.calls.at(-1).body), {
    token: "secret-refresh", token_type_hint: "refresh_token", client_id: "oaiapp_test"
  });
  const other = await fixture();
  for (const name of ["nonce", "state", "code_challenge"]) {
    assert.match(query.get(name), /^[\w-]{43}$/);
    assert.notEqual(query.get(name), other.login.searchParams.get(name));
  }
});

test("rejects unbound host, redirected discovery and invalid callbacks before token exchange", async () => {
  for (const options of [
    { hostId: "not-a-host-id" }, { discovery: { jwks_uri: "https://example.invalid" } },
    { callback: q => q.set("error", "access_denied") }, { callback: q => q.delete("client_id") },
    { callback: q => q.set("client_id", "dynamic_agent_client") }, { callback: q => q.append("code", "secret-other") }
  ]) {
    const result = await fixture(options);
    assert.equal(result.ok, false);
    assert.equal(result.urls.includes(config.token_endpoint), false);
  }
});

test("invalid signature, identity, expiration and missing plan scope block API and still revoke", async () => {
  for (const options of [
    { broken: true }, { claims: { iss: api } }, { claims: { aud: "another" } },
    { claims: { nonce: "wrong" } }, { claims: { exp: 1 } }, { claims: { sub: "" } },
    { scope: grant.replace("chatgpt.tokens.use.direct", "chatgpt.tokens.use.direct.extra") }
  ]) {
    const result = await fixture({ ...options, model: "first" });
    assert.equal(result.ok, false);
    assert.equal(result.urls.some(url => url.startsWith(api)), false);
    assert.equal(result.urls.at(-1), config.revocation_endpoint);
  }
});

test("only explicit visible model receives a single plan request, with no API key or retry", async () => {
  const blocked = await fixture({ model: "hidden" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.urls.includes(api + "/responses"), false);
  const result = await fixture({ model: "second" });
  assert.equal(result.ok, true, result.logs);
  const calls = result.calls.filter(call => call.url.startsWith(api));
  assert.deepEqual(calls.map(call => call.url), [api + "/models", api + "/responses"]);
  for (const call of calls) assert.equal(call.headers.Authorization, "Bearer secret-access");
  assert.deepEqual(JSON.parse(calls[1].body), { model: "second", stream: true, store: false,
    input: [{ role: "user", content: "Reply only OK." }] });
  assert.match(result.logs, /Verify the actual usage change/);
});

test("quota, service failure, interrupted stream and revocation failure are never success", async () => {
  for (const [stream, pattern] of [
    ['data: {"type":"response.failed","response":{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}}\n\n', /limit reached/],
    ['data: {"type":"error","code":"subscription_sharing_usage_unavailable"}\n\n', /temporarily unavailable/],
    ['data: {"type":"response.incomplete"}\n\n', /Incomplete/],
    ['data: {"type":"response.output_text.delta","delta":"secret-response"}\n\ndata: [DONE]\n\n', /Interrupted/]
  ]) {
    const result = await fixture({ model: "first", stream });
    assert.equal(result.ok, false);
    assert.match(result.logs, pattern);
    assert.equal(result.urls.filter(url => url === api + "/responses").length, 1);
    assert.equal(result.urls.at(-1), config.revocation_endpoint);
  }
  const failure = await fixture({ revocation: 503 });
  assert.equal(failure.ok, false);
  assert.match(failure.logs, /Revocation unconfirmed/);
});
