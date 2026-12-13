import { createLocalJWKSet, jwtVerify } from "jose";
import { authorize, issuer, resource, scopes } from "./loopback.mjs";

export const usage = "https://chatgpt.com/settings/usage";
const endpoints = {
  issuer,
  authorization_endpoint: issuer + "/api/accounts/authorize",
  token_endpoint: issuer + "/api/accounts/oauth/token",
  revocation_endpoint: issuer + "/api/accounts/oauth/revoke",
  jwks_uri: issuer + "/.well-known/jwks.json"
};

class Stop extends Error {}
function requireCheck(ok, reason) {
  if (!ok) throw new Stop(reason);
}

function streamError(code) {
  if (code === "subscription_sharing_usage_limit_exceeded") throw new Stop("ChatGPT or app usage limit reached. Check " + usage);
  if (code === "subscription_sharing_usage_unavailable") throw new Stop("ChatGPT usage is temporarily unavailable.");
  throw new Stop("The request failed. Usage is unconfirmed.");
}

async function completed(response) {
  if (!response.ok) streamError((await response.json()).error?.code);
  requireCheck(response.headers.get("content-type")?.split(";")[0] === "text/event-stream", "Unexpected stream format.");
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    requireCheck(buffer.length < 1_048_576, "Stream event too large.");
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") continue;
      const event = JSON.parse(data);
      if (event.type === "response.completed") {
        requireCheck(event.response?.status === "completed", "Unverified completion.");
        return;
      }
      if (event.type === "response.incomplete") throw new Stop("Incomplete response. Check usage.");
      if (event.type === "error" || event.type === "response.failed") {
        streamError(event.response?.error?.code ?? event.error?.code ?? event.code);
      }
    }
  }
  throw new Stop("Interrupted stream. Check usage before any retry.");
}

// Network and browser capabilities are supplied only by the interactive entry point.
// No default transport, environment credentials, retries or billing fallback.
export async function probe({ hostId, request, openBrowser, chooseModel, log, signal }) {
  const send = (url, options = {}) => request(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    ...options, redirect: "error", credentials: "omit", cache: "no-store"
  });
  const json = async (url, options) => {
    const reply = await send(url, options);
    requireCheck(reply.status === 200, "OpenAI request rejected.");
    return reply.json();
  };
  let refresh, clientId, success = false;
  try {
    requireCheck(/^urn:uuid:[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(hostId ?? ""),
      "Provide the existing stable host UUIDv4 URI.");
    const config = await json(issuer + "/.well-known/openid-configuration");
    requireCheck(Object.entries(endpoints).every(([key, value]) => config[key] === value),
      "OpenAI discovery metadata changed. Review the protocol.");
    const auth = await authorize({ hostId, openBrowser, signal });
    clientId = auth.clientId;
    const tokens = await json(endpoints.token_endpoint, {
      method: "POST", body: new URLSearchParams({
        grant_type: "authorization_code", client_id: clientId, code: auth.code,
        code_verifier: auth.verifier, redirect_uri: auth.redirect, resource
      })
    });
    refresh = tokens.refresh_token;
    const keys = createLocalJWKSet(await json(endpoints.jwks_uri));
    const { payload, protectedHeader } = await jwtVerify(tokens.id_token, keys, {
      issuer, audience: clientId, algorithms: ["RS256"],
      requiredClaims: ["sub", "exp", "iat", "nonce"], maxTokenAge: "5 min", clockTolerance: 5
    });
    requireCheck(typeof protectedHeader.kid === "string" && !!protectedHeader.kid
      && payload.nonce === auth.nonce && payload.aud === clientId
      && (!("azp" in payload) || payload.azp === clientId) && !!payload.sub?.trim(),
      "ID token validation failed.");
    const grants = new Set(tokens.scope?.split(" "));
    requireCheck(scopes.split(" ").every(scope => grants.has(scope)), "Missing ChatGPT plan permission or identity scope.");
    requireCheck(tokens.token_type?.toLowerCase() === "bearer" && typeof tokens.access_token === "string"
      && tokens.access_token.length > 0 && Number.isSafeInteger(tokens.expires_in) && tokens.expires_in > 0
      && typeof refresh === "string" && !!refresh, "Incomplete credential response.");
    log("ID token and ChatGPT plan permission verified.");
    const headers = { Authorization: "Bearer " + tokens.access_token };
    const catalog = await json(resource + "/models", { headers });
    const models = catalog.models.filter(item => item.visibility === "list"
      && typeof item.slug === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(item.slug));
    requireCheck(models.length, "No visible model available.");
    for (const model of models) {
      const label = typeof model.display_name === "string" && /^[\p{L}\p{N} ().:+_-]{1,100}$/u.test(model.display_name)
        ? model.display_name : "Model";
      log(label + " (" + model.slug + ")");
    }
    if (chooseModel) {
      log("Using ChatGPT plan or credits. Review usage before and after at " + usage);
      const model = await chooseModel();
      requireCheck(models.some(item => item.slug === model), "No listed model confirmed. No inference sent.");
      await completed(await send(resource + "/responses", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: [{ role: "user", content: "Reply only OK." }], store: false, stream: true }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)])
      }));
      log("Response completed. Verify the actual usage change at " + usage);
    } else log("Catalog only. No inference sent.");
    success = true;
  } catch (error) {
    log(error instanceof Stop ? error.message : "Verification stopped. No retry. Check ChatGPT settings.");
  } finally {
    if (typeof refresh === "string" && refresh) {
      try {
        const revoked = await send(endpoints.revocation_endpoint, {
          method: "POST", signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({ token: refresh, token_type_hint: "refresh_token", client_id: clientId })
        });
        if (revoked.status !== 200 || await revoked.text() !== "") throw new Error();
        log("Refresh session revocation acknowledged.");
      } catch {
        success = false;
        log("Revocation unconfirmed. Review this app in ChatGPT settings.");
      }
    } else if (clientId) log("No renewable session confirmed. Review ChatGPT access manually.");
  }
  return success;
}
