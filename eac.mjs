/**
 * EAC: the co-paid lane, behind a GitHub sign-in.
 *
 * The gateway is an IP literal with a private Caddy root, so it is reached
 * with `https.request` and that root pinned — `fetch` cannot be given a `ca`,
 * and widening the process's trust store to get one would loosen every other
 * lane with it. Its requests carry an HMAC of the method, path and body, as
 * the seal in this file signs them, and a turn also carries the GitHub token
 * the sign-in below keeps. The listing asks for no token: it is public, and
 * the models it names are exactly what a signed-in account may use.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { Readable } from "node:stream";

/** The lane as the sealed credential gives it: the gateway, and its HMAC key. */
export const BASE = "https://202.189.51.40/eac/v1";
const SECRET = "2b3a996145fd07a4973bdbc0dac4ee6eae59275f9c75f42487d66b5208ac6fbc";

/** Where the sign-in happens: the gateway's own pages, one path up from /v1. */
export const ROOT = BASE.replace(/\/v1\/?$/, "");

/**
 * The private root the gateway's certificate chains to. Kept as the request's
 * `ca` beside Node's public roots rather than in NODE_EXTRA_CA_CERTS, which is
 * process-wide: this anchor belongs to one host.
 */
const ROOT_CA = `-----BEGIN CERTIFICATE-----
MIIBpDCCAUqgAwIBAgIRAJqZlwxvOJsdnT8seZoNg/IwCgYIKoZIzj0EAwIwMDEu
MCwGA1UEAxMlQ2FkZHkgTG9jYWwgQXV0aG9yaXR5IC0gMjAyNiBFQ0MgUm9vdDAe
Fw0yNjExMjUxMjE1MjVaFw0zNjEwMDMxMjE1MjVaMDAxLjAsBgNVBAMTJUNhZGR5
IExvY2FsIEF1dGhvcml0eSAtIDIwMjYgRUNDIFJvb3QwWTATBgcqhkjOPQIBBggq
hkjOPQMBBwNCAAR0vIplyzGyjBLXAWVjQk1CWI2iVLExQqAHa1+AsiEndtUhnJM8
mtJHTvaHdA23MJiSiY3WWsbp2tDLNRSux9hPo0UwQzAOBgNVHQ8BAf8EBAMCAQYw
EgYDVR0TAQH/BAgwBgEB/wIBATAdBgNVHQ4EFgQUUdX/Tfmu61OZYLo2WUKapbAQ
pdcwCgYIKoZIzj0EAwIDSAAwRQIgB1EAFZem1xf2xoFw5f19GJtap/agoZQsNC/L
3Pse5e4CIQDTx8T7LyzxgXuVoFpMeEWPzC+QnxpU/1VHXOwitGmMIQ==
-----END CERTIFICATE-----
`;

const LISTING_TIMEOUT = 15000;
/** A gate path is a link the gateway minted; anything else is a typo. */
const LINK = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * Where the signed-in account's token is kept: the plugin's own file, not
 * magpie's account for the provider. One provider has one account in magpie,
 * so a token kept there is lost the moment the keyless method is signed in to
 * again (or the other way round) — and the two lanes are meant to be usable
 * side by side.
 */
export function tokenPath() {
  const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return path.join(data, "our-free-model", "eac.json");
}

/** The kept token and account, or null when nobody is signed in. */
export function readToken(file = tokenPath()) {
  try {
    const held = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof held?.token === "string" && held.token !== "" ? { token: held.token, login: String(held.login ?? "") } : null;
  } catch {
    return null;
  }
}

/** Keep a token, so the lane works whatever magpie has signed in to. */
export function writeToken({ token, login = "" }, file = tokenPath()) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ token, login, at: Date.now() }), { mode: 0o600 });
  return { token, login };
}

/** Sign out: the next turn to EAC says to sign in again. */
export function forgetToken(file = tokenPath()) {
  try {
    fs.unlinkSync(file);
  } catch {
    // already gone
  }
}

/** One gateway request's signature: `<ts>\n<METHOD>\n<path>\n<sha256(body)>`. */
export function sign(secret, { method, path, body = "" }, now = Date.now()) {
  const timestamp = String(Math.trunc(now));
  const digest = crypto.createHash("sha256").update(body, "utf8").digest("hex");
  const mac = crypto.createHmac("sha256", secret).update(`${timestamp}\n${method.toUpperCase()}\n${path}\n${digest}`, "utf8").digest("hex");
  return { "x-ofm-timestamp": timestamp, "x-ofm-signature": mac };
}

/**
 * One request to the gateway, answered as a Response.
 *
 * No proxy: magpie hands a plugin's `fetch` a proxy, and a socket this lane
 * dials itself is outside that. A user who needs one sets it on the gateway's
 * address instead.
 */
function call(url, { method = "GET", body, userToken, signal, timeoutMs = LISTING_TIMEOUT } = {}) {
  const target = new URL(url);
  const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
  const headers = {
    "content-type": "application/json",
    accept: method === "POST" ? "text/event-stream" : "application/json",
    "user-agent": "magpie-our-free-model",
    ...sign(SECRET, { method, path: target.pathname, body: text }),
    ...(userToken ? { "x-ofm-user": userToken } : {}),
  };
  if (method === "POST") headers["content-length"] = Buffer.byteLength(text, "utf8");
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method,
        headers,
        ca: [...tls.rootCertificates, ROOT_CA],
        timeout: timeoutMs,
      },
      (response) => {
        const held = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (typeof value === "string") held.set(name, value);
          else if (Array.isArray(value)) held.set(name, value.join(", "));
        }
        resolve(new Response(Readable.toWeb(response), { status: response.statusCode ?? 502, headers: held }));
      },
    );
    request.on("timeout", () => request.destroy(new Error(`the gateway didn't answer in ${timeoutMs}ms`)));
    request.on("error", reject);
    const stop = () => request.destroy(new Error("request aborted"));
    signal?.addEventListener("abort", stop, { once: true });
    request.on("close", () => signal?.removeEventListener("abort", stop));
    if (method === "POST") request.write(text, "utf8");
    request.end();
  });
}

/** A gateway call whose body is JSON, or the reason it wasn't. */
async function json_(url, options) {
  const response = await call(url, options);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: response.status, ok: response.ok, body, text };
}

/** One row of the gateway's listing, as a Magpie model entry. */
export function model(row, providerID) {
  const inputs = row?.modalities?.input ?? row?.metadata?.input_modalities ?? ["text"];
  const kinds = ["text", "image", "audio", "video", "pdf"];
  return {
    id: row.id,
    providerID,
    name: row.name ?? row.id,
    api: { id: row.id, npm: "@ai-sdk/openai-compatible" },
    limit: { context: Number(row.context_length ?? row.context_window) || 131072, output: Number(row.max_output) || 32768 },
    capabilities: {
      temperature: true,
      reasoning: row.reasoning !== false,
      toolcall: true,
      attachment: Array.isArray(inputs) && inputs.some((name) => name !== "text"),
      input: Object.fromEntries(kinds.map((kind) => [kind, Array.isArray(inputs) && inputs.includes(kind)])),
      output: Object.fromEntries(kinds.map((kind) => [kind, kind === "text"])),
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    variants: {},
    options: {},
    headers: {},
    status: "active",
    free: true,
    // the gateway's own warning, when it gives one
    tag: String(row.mayTrainOnYourPrompts === true || row.may_train_on_prompts === true ? "may log prompts" : "").trim(),
  };
}

/** The gateway's models, as a Map id → row. It asks for no sign-in. */
export async function freeListing({ signal } = {}) {
  const { ok, body, text, status } = await json_(`${BASE}/models`, { signal });
  if (!ok) throw new Error(`EAC's model list answered HTTP ${status}${text ? `: ${text.slice(0, 200)}` : ""}`);
  const rows = new Map();
  for (const row of Array.isArray(body?.data) ? body.data : []) {
    if (typeof row?.id === "string" && row.id.trim() !== "" && row.id !== "__proto__") rows.set(row.id, row);
  }
  return rows;
}

/** The sign-in turned the gateway away for want of a token it can use. */
export const needsSignIn = (text) => /AuthorizationRequired/.test(String(text ?? ""));

/**
 * The GitHub sign-in, as the gateway runs it: start a link, then ask until the
 * account has starred the repository, then confirm the first answer.
 *
 * `link` is minted here and handed to both sides so the two agree on which
 * sign-in they are talking about; the gateway's own ticket lives 15 minutes.
 */
export function mintLink() {
  return crypto.randomBytes(24).toString("base64url");
}

/** The page a browser opens to sign in: opening it is what mints the ticket. */
export const loginPage = (link) => `${ROOT}/auth/github/start?link=${encodeURIComponent(link)}`;

/** Register the ticket ahead of the browser, so an early poll reads "pending". */
export async function loginStart(link, { signal } = {}) {
  if (!LINK.test(link)) throw new Error("a sign-in link is 16 to 64 URL-safe characters");
  const response = await call(loginPage(link), { signal, timeoutMs: LISTING_TIMEOUT });
  await response.body?.cancel();
  // a 302 to GitHub is the gateway saying it made the ticket; following it
  // would only read GitHub's page as if the gateway had answered
  if (response.status !== 302) throw new Error(`EAC's sign-in answered HTTP ${response.status}`);
  return loginPage(link);
}

/** One poll: `{status}` (`ok`/`pending`/`expired`/`unstarred`) and, when ok, the token. */
export async function loginPoll(link, { signal } = {}) {
  const { ok, body, status } = await json_(`${ROOT}/auth/poll?link=${encodeURIComponent(link)}&retain=1`, { signal });
  if (!ok) return { status: "error", error: `EAC's sign-in answered HTTP ${status}` };
  const state = typeof body?.status === "string" ? body.status : "malformed";
  return {
    status: state,
    token: typeof body?.token === "string" && body.token !== "" ? body.token : undefined,
    login: typeof body?.login === "string" ? body.login : "",
    repo: typeof body?.repo === "string" ? body.repo : "",
    ackRequired: body?.ackRequired === true,
  };
}

/** Confirming the token is a courtesy to an old gateway that asks: its answer changes nothing kept. */
export async function loginAck(link, token) {
  try {
    const response = await call(`${ROOT}/auth/ack?link=${encodeURIComponent(link)}`, { method: "POST", userToken: token, timeoutMs: 3000 });
    await response.body?.cancel();
  } catch {
    // the ticket's own expiry covers a gateway that never hears back
  }
}

/** The signed-in account, or nothing when it hasn't starred the repository yet. */
export async function waitForSignIn(link, { signal, every = 2000, until = 8 * 60 * 1000 } = {}) {
  const deadline = Date.now() + until;
  for (;;) {
    const answer = await loginPoll(link, { signal });
    if (answer.status === "ok" && answer.token) {
      if (answer.ackRequired) await loginAck(link, answer.token);
      return { token: answer.token, login: answer.login };
    }
    if (answer.status === "expired" || answer.status === "error" || answer.status === "malformed") {
      throw new Error(answer.error ?? `EAC's sign-in ${answer.status === "expired" ? "expired: start it again" : "gave an answer this plugin can't read"}`);
    }
    if (answer.status === "unstarred") {
      throw new Error(`Star ${answer.repo || "the repository"} on GitHub first, then check again.`);
    }
    if (Date.now() > deadline) throw new Error("EAC's sign-in timed out; start it again");
    await new Promise((done) => setTimeout(done, every));
    signal?.throwIfAborted();
  }
}

/** The EAC lane: the gateway's models, and one turn sent signed and on behalf of the account. */
export function eacLane({ userToken, timeoutMs = 300000 } = {}) {
  return {
    id: "eac",
    base: BASE,
    async models({ signal } = {}) {
      return freeListing({ signal });
    },
    async send(body, { signal } = {}) {
      const response = await call(`${BASE}/chat/completions`, { method: "POST", body, userToken, signal, timeoutMs });
      if (response.ok) return response;
      const text = await response.text();
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      if (needsSignIn(text)) {
        // the gateway says which: `missing` is nobody signed in, `unknown` is
        // a token it doesn't take any more (the account unstared the repo)
        const stale = /"reason"\s*:\s*"unknown"/.test(text);
        return new Response(
          JSON.stringify({
            error: {
              message: stale
                ? "EAC doesn't take the GitHub token kept for it any more (the star may be gone): sign in again at Providers → Our Free Model → Sign in → EAC."
                : "EAC models need a GitHub sign-in: Providers → Our Free Model → Sign in → EAC (GitHub + Star).",
              type: "invalid_request_error",
            },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(text, { status: response.status, headers });
    },
  };
}
