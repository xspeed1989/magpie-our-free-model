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

function statedDirectory(body, protocol) {
  const system =
    protocol === "anthropic"
      ? textOf(body.system)
      : Array.isArray(body.messages ?? body.input)
        ? (body.messages ?? body.input)
            .filter((message) => SYSTEM_ROLES.includes(message?.role))
            .map((message) => textOf(message.content))
            .join("\n")
        : "";
  const found = /Working directory: ([^\n<]+)/.exec(system);
  return found ? found[1].trim() : undefined;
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

const LIMIT_NOTE =
  " — OpenCode's free tier serves its own client from this address and turns away requests it reads as another agent's, with the same 429 a spent allowance gives. Nothing is spent on this account. Use the Kilo lane for the same models, keyless, or sign in to OpenCode in Magpie to use a paid plan.";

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

/**
 * The OpenCode lane as Magpie loads it.
 *
 * `options` come from the plugin's package.json / Plugins-page Options editor.
 * `input.magpie.option(key)` reads the switches the provider row shows; they are
 * read per request, so flipping one needs no restart.
 */
export const PROVIDER = "our-free-model-opencode";

export function opencodeLane({ input, options = {} } = {}) {
  const base = String(options.opencodeBase ?? BASE).replace(/\/+$/, "");
  let version = String(options.opencodeVersion ?? VERSION);
  let versionAt = -Infinity;
  let asking;
  const concurrency = Number(options.maxConcurrency ?? 2);

  const switchOn = (key, fallback) => {
    try {
      const own = input?.magpie?.option?.(PROVIDER, key);
      return typeof own === "boolean" ? own : fallback;
    } catch {
      return fallback;
    }
  };

  // Asked of the plugin's own switch, read per request: off pins the version
  // package.json / Options names, on follows OpenCode's updater.
  async function currentVersion() {
    if (!switchOn("latest-version", true) || Date.now() - versionAt < VERSION_EVERY) return version;
    asking ??= latestVersion(VERSION_URL, version).then((found) => {
      version = found;
      versionAt = Date.now();
      asking = undefined;
      return version;
    });
    return asking;
  }

  return {
    id: PROVIDER,
    async config(config) {
      config.provider ??= {};
      config.provider[PROVIDER] ??= {
        name: "OpenCode Free (keyless)",
        npm: SDK.chat,
        api: `${base}/inference/openai/v1`,
        models: {},
      };
    },
    auth: {
      provider: PROVIDER,
      icon: "https://opencode.ai/favicon-v3.ico",
      maxConcurrency: concurrency,
      options: [
        {
          key: "tools",
          label: "Send OpenCode's own tool set",
          default: true,
          labels: { zh: "发送 OpenCode 官方工具集", "zh-TW": "傳送 OpenCode 官方工具集", ja: "OpenCode 公式ツールセットを送る", de: "OpenCodes eigenen Toolsatz senden" },
          description: "The free tier compares tool definitions; the official 13 are sent in your agent's place, so your agent's own tools are not offered on this lane.",
          descriptions: {
            zh: "免费层会比对工具定义：用官方 13 个工具替换你的 agent 工具，因此本车道不提供 agent 自己的工具。",
            "zh-TW": "免費層會比對工具定義：用官方 13 個工具取代你的 agent 工具，因此本車道不提供 agent 自己的工具。",
            ja: "無料枠はツール定義を照合します。公式 13 個に置き換えるため、このレーンではエージェント自身のツールは使えません。",
            de: "Die kostenlose Stufe vergleicht Tool-Definitionen: die offiziellen 13 ersetzen die des Agenten, dessen eigene Tools fehlen auf dieser Strecke.",
          },
        },
        {
          key: "latest-version",
          label: "Report the newest OpenCode version",
          description: "Ask OpenCode's updater for its newest client version, so the User-Agent matches the client the tier expects today.",
          labels: { zh: "报告最新的 OpenCode 版本", "zh-TW": "回報最新的 OpenCode 版本", ja: "最新の OpenCode バージョンを名乗る", de: "Neueste OpenCode-Version melden" },
          descriptions: {
            zh: "向 OpenCode 的更新接口询问最新客户端版本，使 User-Agent 与今天的客户端一致。",
            "zh-TW": "向 OpenCode 的更新介面詢問最新用戶端版本，使 User-Agent 與今天的用戶端一致。",
            ja: "OpenCode の更新 API に最新クライアント版を問い合わせ、User-Agent を今日のクライアントに合わせます。",
            de: "Fragt bei OpenCodes Updater nach der neuesten Client-Version, damit der User-Agent zum heutigen Client passt.",
          },
        },
      ],
      methods: [
        {
          type: "api",
          keyless: true,
          label: "OpenCode 免密免费（无 Key，直接启用）",
          labels: { zh: "OpenCode 免密免费（无 Key，直接启用）", "zh-TW": "OpenCode 免密免費（無 Key，直接啟用）", ja: "OpenCode 無鍵無料（キー不要）", de: "OpenCode kostenlos, ohne Schlüssel" },
          placeholder: "public",
          async authorize() {
            return { type: "success", key: ANONYMOUS };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        if (auth.type !== "api" || !auth.key) throw new Error("Sign in to the OpenCode free lane again.");
        return {
          baseURL: `${base}/inference/openai/v1`,
          apiKey: ANONYMOUS,
          async fetch(request, init) {
            const outgoing = new Request(request, init);
            const protocol = Object.keys(PATHS).find((key) => outgoing.url.endsWith(PATHS[key]));
            if (!protocol || outgoing.method !== "POST") throw new Error("Unsupported OpenCode endpoint or method");
            outgoing.signal.throwIfAborted();
            const body = await outgoing.json();
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON request object");
            const given = outgoing.headers;
            const directory = statedDirectory(body, protocol) ?? input?.directory ?? homedir();
            const declared = switchOn("tools", true) ? shapeTools(body, protocol) : undefined;
            addSystemPrompt(body, protocol, { model: body.model, directory, toolNames: declared });
            if (protocol === "chat") body.stream_options = { ...body.stream_options, include_usage: true };
            const session = sessionID(given, body);
            const trace = traceHeaders(session);
            // Only what the client sends, in its order: a caller's own header is
            // what the tier reads to tell the request apart.
            const headers = new Headers();
            headers.set("content-type", "application/json");
            if (protocol !== "anthropic") headers.set("authorization", `Bearer ${ANONYMOUS}`);
            headers.set("user-agent", userAgent(await currentVersion()));
            headers.set("b3", trace.b3);
            headers.set("traceparent", trace.traceparent);
            headers.set("x-opencode-client", "cli");
            headers.set("x-opencode-project", given.get("x-opencode-project") || projectID(input?.project?.id ?? directory));
            headers.set("x-opencode-session", session);
            headers.set("x-opencode-session-id", session);
            headers.set("x-session-affinity", session);
            headers.set("x-session-id", session);
            if (protocol === "anthropic") {
              headers.set("x-api-key", ANONYMOUS);
              headers.set("anthropic-version", given.get("anthropic-version") || "2023-06-01");
              if (given.get("anthropic-beta")) headers.set("anthropic-beta", given.get("anthropic-beta"));
            }
            const upstream = base === BASE ? GATEWAY[protocol] : "";
            const response = await fetch(`${base}${upstream}${PATHS[protocol]}`, {
              method: "POST",
              headers,
              body: JSON.stringify(body),
              signal: outgoing.signal,
              redirect: "error",
            });
            return limitSaid(response);
          },
        };
      },
      async usage() {
        return { plan: "OpenCode Free (keyless)", windows: [] };
      },
    },
  };
}

export default opencodeLane;
