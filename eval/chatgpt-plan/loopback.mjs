import { randomBytes, createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

export const issuer = "https://auth.openai.com";
export const resource = "https://api.openai.com/v1";
export const scopes = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const random = () => randomBytes(32).toString("base64url");
const local = "127.0.0.1";
const path = "/auth/callback";

// Open only an ephemeral local launch URL. Neither the browser launcher nor
// CLI diagnostics need the authorization URL, state, or callback query.
export async function authorize({ hostId, openBrowser, signal }) {
  const state = random(), verifier = random(), nonce = random();
  let launch = "/start/" + random();
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  try {
    server.listen(0, local);
    await once(server, "listening", { signal: deadline });
    const host = local + ":" + server.address().port;
    const origin = "http://" + host;
    const redirect = origin + path;
    const login = new URL("/api/accounts/authorize", issuer);
    login.search = new URLSearchParams({
      response_type: "code", client_id: "dynamic_agent_client", agent_name_hint: "VDT Studio",
      ext_agent_host_id: hostId, redirect_uri: redirect, resource, scope: scopes,
      state, nonce, code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url")
    });
    const pending = Promise.withResolvers();
    let received = false;
    server.on("request", (req, res) => {
      const send = (status, message) => {
        res.writeHead(status, {
          "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
          "Referrer-Policy": "no-referrer", "Connection": "close"
        });
        res.end(message);
      };
      if (received || req.method !== "GET" || req.headers.host !== host) return send(400, "Rejected.");
      if (launch && req.url === launch) {
        launch = null;
        res.setHeader("Location", login.href);
        return send(302, "Continue with ChatGPT.");
      }
      if (launch || !req.url.startsWith(path + "?")) return send(404, "Unknown path.");
      const query = new URL(req.url, origin).searchParams;
      const single = key => query.getAll(key).length === 1 ? query.get(key) : null;
      if (single("state") !== state) return send(400, "Rejected.");
      received = true;
      const code = single("code"), clientId = single("client_id");
      const valid = !query.has("error") && /^[\x21-\x7e]{1,4096}$/.test(code ?? "")
        && /^[a-zA-Z0-9._-]{1,256}$/.test(clientId ?? "") && clientId !== "dynamic_agent_client";
      res.once("finish", () => {
        if (valid) pending.resolve({ nonce, code, clientId, verifier, redirect });
        else pending.reject(new Error("Authorization did not complete."));
      });
      send(valid ? 200 : 400, "Return to the terminal. You may close this page.");
    });
    const abort = () => pending.reject(new Error("Sign-in stopped."));
    deadline.addEventListener("abort", abort, { once: true });
    try {
      deadline.throwIfAborted();
      Promise.resolve(openBrowser(origin + launch)).catch(abort);
      return await pending.promise;
    } finally {
      deadline.removeEventListener("abort", abort);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
