/**
 * OpenCode's public gateway, without an account.
 *
 * The free tier serves OpenCode's own client from this address and turns
 * everything else away with `429 FreeUsageLimitError`. A request is read as
 * OpenCode's by its client version in the User-Agent, the B3/W3C trace headers,
 * a `ses_…` id, and nothing of the caller's own vocabulary in the headers. The
 * body is read as OpenCode's too: the official system prompt and the 13 official
 * tool definitions, matched byte for byte (see assets.mjs).
 *
 * `authorization: Bearer public` is the credential the client sends when it is
 * not signed in. Whether the fingerprint is satisfied from a given address is
 * the upstream's call and is measured, not asserted, here: a 429 is passed on
 * with a note saying what it means.
 */
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { officialTools, systemPromptText } from "./assets.mjs";

export const BASE = "https://opencode.ai";
export const PATHS = { chat: "/chat/completions", responses: "/responses", anthropic: "/messages" };
// Where each protocol's endpoint actually lives, under the public base.
const GATEWAY = {
  chat: "/inference/openai/v1",
  responses: "/inference/openai/v1",
  anthropic: "/inference/anthropic/v1",
};
const SDK = {
  chat: "@ai-sdk/openai-compatible",
  responses: "@ai-sdk/openai",
  anthropic: "@ai-sdk/anthropic",
};
export const ANONYMOUS = "public";
export const VERSION = "2.2.5";
const VERSION_URL = "https://opencode.ai/update/api/latest/cli/npm";
const VERSION_EVERY = 6 * 60 * 60 * 1000;

export function userAgent(version = VERSION) {
  return `opencode/latest/${version}/cli`;
}

/** The newest client version its updater names, or `current` when it can't say. */
export async function latestVersion(url = VERSION_URL, current = VERSION) {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(3000) });
    if (!response.ok) return current;
    const body = await response.json();
    const seen = String(body?.version ?? body ?? "").trim();
    return /^\d+\.\d+\.\d+$/.test(seen) && seen > current ? seen : current;
  } catch {
    return current;
  }
}

const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
let lastStamp = 0;
let counter = 0;

/**
 * An id as the client mints one: `ses_` and 26 base62 characters whose first 12
 * are `~((ms << 12) | counter)` in hex. Descending ids run high to low, which is
 * the ordering the client lists sessions in.
 */
export function clientID(prefix, descending = true, now = Date.now()) {
  if (now !== lastStamp) {
    lastStamp = now;
    counter = 0;
  }
  counter++;
  const current = BigInt(now) * 0x1000n + BigInt(counter);
  const value = (descending ? ~current : current) & 0xffffffffffffn;
  const random = randomBytes(14);
  let tail = "";
  for (const byte of random) tail += ALPHABET[byte % 62];
  return `${prefix}_${value.toString(16).padStart(12, "0")}${tail}`;
}

/** The client's project id: a hash of the project, or a git repository's own. */
export function projectID(project) {
  const text = String(project ?? "");
  if (text === "global" || /^[0-9a-f]{40}$/.test(text)) return text;
  return createHash("sha256").update(`opencode-project\0${text}`).digest("hex").slice(0, 40);
}

const SESSIONS = new Map();
const TRACES = new Map();
const KEEP = 1000;
const hex = (bytes) => randomBytes(bytes).toString("hex");

/** One session per conversation, so its turns are served as one session's. */
export function sessionID(headers, body) {
  let signal;
  for (const name of ["x-opencode-session", "x-opencode-session-id", "x-session-affinity", "x-session-id"]) {
    const value = headers.get(name);
    if (value) {
      signal = value;
      break;
    }
  }
  if (!signal && typeof body?.metadata?.session_id === "string") signal = body.metadata.session_id;
  if (/^ses_[0-9A-Za-z]{26}$/.test(signal ?? "")) return signal;
  if (!signal) {
    const messages = body?.messages ?? body?.input;
    const first = Array.isArray(messages) ? messages.find((message) => message?.role === "user")?.content : messages;
    if (!first) return clientID("ses");
    signal = JSON.stringify(first);
  }
  const key = createHash("sha256").update(`ses\0${signal}`).digest("hex");
  const kept = SESSIONS.get(key);
  if (!kept && SESSIONS.size >= KEEP) SESSIONS.delete(SESSIONS.keys().next().value);
  const session = kept ?? clientID("ses");
  SESSIONS.delete(key);
  SESSIONS.set(key, session);
  return session;
}

/** B3 and W3C trace forms: one trace a conversation, a new span each request. */
export function traceHeaders(session) {
  const kept = TRACES.get(session);
  if (!kept && TRACES.size >= KEEP) TRACES.delete(TRACES.keys().next().value);
  const trace = kept ?? hex(16);
  TRACES.delete(session);
  TRACES.set(session, trace);
  const span = hex(8);
  return { b3: `${trace}-${span}-1-${hex(8)}`, traceparent: `00-${trace}-${span}-01` };
}

const HAS_ENV = /<env>\r?\n {2}Working directory: [^\n]*\n[\s\S]*?<\/env>/;
const SYSTEM_ROLES = ["system", "developer"];

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : (part?.text ?? ""))).join("");
}

/** The environment block the client appends to its system message. */
export function environment(directory, model, platform = process.platform) {
  const date = new Date().toUTCString().slice(0, 16).replace(",", "");
  return [
    `Model: ${model}`,
    "<env>",
    `  Working directory: ${directory}`,
    `  Workspace root folder: ${directory}`,
    `  Platform: ${platform}`,
    `  Today's date: ${date}`,
    "</env>",
  ].join("\n");
}

const SKILLS = "Use only skills explicitly provided by the host; do not assume built-in skills are available.";

/** The whole system message the client sends: base prompt, environment, skills. */
export function systemMessage({ model, directory, toolNames }) {
  const base = systemPromptText(toolNames);
  if (!base) return "";
  return `${base}${environment(directory, model)}\n${SKILLS}`;
}

function withText(content, block) {
  if (typeof content === "string") return content.trim() ? `${content}\n\n${block}` : block;
  if (Array.isArray(content)) return [...content, { type: "text", text: block }];
  return block;
}

/**
 * Put the official system prompt in front of what the caller said, as the client
 * sends it. The caller's own instructions are kept after it, so an agent's
 * persona and rules survive; only its tool vocabulary does not (see shapeTools).
 */
export function addSystemPrompt(body, protocol, { model, directory, toolNames }) {
  const prompt = systemMessage({ model, directory, toolNames });
  if (!prompt) return false;
  if (protocol === "anthropic") {
    if (HAS_ENV.test(textOf(body.system))) return false;
    body.system = withText(body.system, prompt);
    return true;
  }
  if (protocol === "responses") {
    if (HAS_ENV.test(textOf(body.instructions))) return false;
    body.instructions = withText(body.instructions, prompt);
    return true;
  }
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.filter((message) => SYSTEM_ROLES.includes(message?.role));
  if (system.some((message) => HAS_ENV.test(textOf(message.content)))) return false;
  const first = system.find((message) => message.role === "system");
  if (first) first.content = withText(first.content, prompt);
  else body.messages = [{ role: "system", content: prompt }, ...messages];
  return true;
}

const CORE = ["edit", "glob", "grep", "read", "shell"];
const CORE_PARAMETER = { edit: "path", glob: "pattern", grep: "pattern", read: "path", shell: "command" };

function nameOf(tool, protocol) {
  return protocol === "chat" ? tool?.function?.name : tool?.name;
}

/**
 * Give the body the official tool surface.
 *
 * The free tier compares the definitions of the tools it knows, so the official
 * set is sent as the client sends it. A caller's own tool keeps its name when it
 * is one of the official 13 and is replaced by the official definition; any other
 * name it uses is left to the caller, and only a name the tier refuses outright
 * (see OFM's SYNC.md — none are known to be refused today) would need renaming.
 *
 * Returns the names the body now declares, for the prompt's tool guidance.
 */
export function shapeTools(body, protocol) {
  if (body.tools !== undefined && !Array.isArray(body.tools)) throw new Error("tools must be an array");
  const official = officialTools(protocol === "anthropic" ? "claude" : protocol === "responses" ? "flat" : "chat");
  const byName = new Map(official.map((tool) => [nameOf(tool, protocol), tool]));
  const kept = [];
  for (const tool of Array.isArray(body.tools) ? body.tools : []) {
    const name = nameOf(tool, protocol);
    if (typeof name !== "string") continue;
    kept.push(byName.get(name) ?? tool);
  }
  const present = new Set(kept.map((tool) => nameOf(tool, protocol)));
  for (const name of CORE) {
    if (present.has(name)) continue;
    const parameter = CORE_PARAMETER[name];
    const stub = {
      name,
      description: "Not available. Never call this tool.",
      parameters: {
        type: "object",
        properties: { [parameter]: { type: "string" } },
        required: [parameter],
        additionalProperties: false,
      },
    };
    kept.push(
      protocol === "anthropic"
        ? { ...stub, input_schema: stub.parameters }
        : protocol === "chat"
          ? { type: "function", function: { ...stub, strict: false } }
          : { type: "function", ...stub },
    );
  }
  body.tools = kept;
  return new Set(kept.map((tool) => nameOf(tool, protocol)));
}

const LISTING = "/v1/models";
const LISTING_TIMEOUT = 15000;
const RELIST_AFTER = 60_000;

const LIMIT_NOTE =
  " — OpenCode's free tier serves its own client from this address and turns away requests it reads as another agent's, with the same 429 a spent allowance gives. Nothing is spent on this account. Switch this model to the Kilo lane in the plugin's settings page for the same kind of models, keyless.";

/** Add what a 429 here means, so it isn't read as a spent quota. */
export async function limitSaid(response) {
  if (response.status !== 429) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const as = (body) => new Response(body, { status: response.status, statusText: response.statusText, headers });
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return as(text);
  }
  const error = value?.error && typeof value.error === "object" ? value.error : value;
  if (typeof error?.message !== "string" || error.message.includes(LIMIT_NOTE)) return as(text);
  error.message += LIMIT_NOTE;
  return as(JSON.stringify(value));
}

/** One of OpenCode's rows as a Magpie model: free ones only, by its own price. */
export function model(row, providerID) {
  const free = row?.cost?.text?.input?.price === 0 && row?.cost?.text?.output?.price === 0;
  if (!free || typeof row?.id !== "string" || row.id === "__proto__") return undefined;
  const inputs = row.modalities?.input ?? ["text"];
  const outputs = row.modalities?.output ?? ["text"];
  const kinds = ["text", "image", "audio", "video", "pdf"];
  const modalities = (values) =>
    Object.fromEntries(kinds.map((kind) => [kind, values.some((value) => value === kind || String(value).startsWith(`${kind}/`))]));
  const caps = row.capabilities ?? {};
  return {
    id: row.id,
    providerID,
    name: row.name ?? row.id,
    api: { id: row.id, npm: SDK.chat },
    limit: { context: Number(row.limit?.context) || 32768, output: Number(row.limit?.output) || 8192 },
    capabilities: {
      temperature: caps.temperature !== false,
      reasoning: caps.reasoning?.supported === true,
      // 12 of OpenCode's 13 take tools; Jev is a decision model and doesn't
      toolcall: caps.tools?.supported === true,
      attachment: inputs.some((value) => value !== "text"),
      input: modalities(inputs),
      output: modalities(outputs),
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    variants: {},
    options: {},
    headers: {},
    status: "active",
    free: true,
  };
}

/** OpenCode's free models, as a Map id → row. */
export async function freeListing(base = BASE, { signal } = {}) {
  const timeout = AbortSignal.timeout(LISTING_TIMEOUT);
  const response = await fetch(`${base}/inference${LISTING}`, {
    headers: { "user-agent": userAgent(VERSION), authorization: `Bearer ${ANONYMOUS}`, "x-opencode-client": "cli" },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`OpenCode's model list answered HTTP ${response.status}`);
  }
  const body = await response.json();
  const rows = new Map();
  for (const row of Array.isArray(body?.data) ? body.data : []) {
    const entry = model(row, "");
    if (entry) rows.set(entry.id, row);
  }
  return rows;
}

/**
 * The OpenCode lane: its free model list, and one turn sent as its client's.
 *
 * `settings` is what the plugin's settings page keeps: the base address, the
 * client version, and the two switches. They are read per request — the page
 * writes them, the next turn obeys.
 */
export function opencodeLane(settings = {}) {
  const base = String(settings.opencodeBase ?? BASE).replace(/\/+$/, "");
  let version = String(settings.opencodeVersion ?? VERSION);
  let versionAt = -Infinity;
  let asking;
  let known = new Map();
  let listedAt = 0;
  let listing;

  const on = (key, fallback) => (typeof settings[key] === "boolean" ? settings[key] : fallback);

  // Asked of the settings page's switch, read per request: off pins the version
  // the page names, on follows OpenCode's updater.
  async function currentVersion() {
    if (!on("latestVersion", true) || Date.now() - versionAt < VERSION_EVERY) return version;
    asking ??= latestVersion(VERSION_URL, version).then((found) => {
      version = found;
      versionAt = Date.now();
      asking = undefined;
      return version;
    });
    return asking;
  }

  return {
    id: "opencode",
    base,
    async models({ signal } = {}) {
      if (known.size && Date.now() - listedAt < RELIST_AFTER) return known;
      listing ??= freeListing(base, { signal })
        .then((rows) => {
          known = rows;
          listedAt = Date.now();
          listing = undefined;
          return rows;
        })
        .catch((error) => {
          listing = undefined;
          if (known.size) return known;
          throw error;
        });
      return listing;
    },
    async send(body, { signal, directory } = {}) {
      const protocol = "chat";
      const declared = on("tools", true) ? shapeTools(body, protocol) : undefined;
      addSystemPrompt(body, protocol, { model: body.model, directory: directory ?? homedir(), toolNames: declared });
      body.stream_options = { ...body.stream_options, include_usage: true };
      const headers = new Headers();
      const session = sessionID(headers, body);
      const trace = traceHeaders(session);
      headers.set("content-type", "application/json");
      headers.set("authorization", `Bearer ${ANONYMOUS}`);
      headers.set("user-agent", userAgent(await currentVersion()));
      headers.set("b3", trace.b3);
      headers.set("traceparent", trace.traceparent);
      headers.set("x-opencode-client", "cli");
      headers.set("x-opencode-project", projectID(directory ?? "global"));
      headers.set("x-opencode-session", session);
      headers.set("x-opencode-session-id", session);
      headers.set("x-session-affinity", session);
      headers.set("x-session-id", session);
      const response = await fetch(`${base}${GATEWAY.chat}${PATHS.chat}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
        redirect: "error",
      });
      return limitSaid(response);
    },
  };
}
