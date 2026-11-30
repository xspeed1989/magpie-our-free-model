/**
 * Kilo's public gateway free pool, without an account.
 *
 * Kilo's gateway serves its free pool to anyone: no key, no session, no client
 * fingerprint. `GET /models` marks the pool with `isFree: true`, and those are
 * the models offered here. The lane sends what the caller sent and passes the
 * answer straight back, streamed or whole.
 *
 * Kilo says every free-pool model may be logged by the upstream provider and
 * used to improve it (`mayTrainOnYourPrompts`), so nothing sensitive belongs on
 * this lane — the README says so too.
 */
export const BASE = "https://ai-gateway.kilo.ai/api/v1";
export const ATTRIBUTION = { "http-referer": "https://kilo.ai/", "x-title": "Magpie Our Free Model" };
const UA = "magpie-our-free-model";
const LISTING_TIMEOUT = 15000;
const RELIST_AFTER = 60_000;

const FREE = (row) =>
  row?.isFree === true &&
  typeof row?.id === "string" &&
  row.id.trim() !== "" &&
  row.id !== "__proto__";

/** The free rows of Kilo's listing, as a Map id → row (never throws). */
export async function freeListing(base = BASE, { signal } = {}) {
  const timeout = AbortSignal.timeout(LISTING_TIMEOUT);
  const response = await fetch(`${base}/models`, {
    headers: { "user-agent": UA, ...ATTRIBUTION },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Kilo's model list answered HTTP ${response.status}`);
  }
  const body = await response.json();
  const rows = new Map();
  for (const row of Array.isArray(body?.data) ? body.data : []) if (FREE(row)) rows.set(row.id, row);
  return rows;
}

/** One Kilo row as a Magpie model entry. */
export function model(row, base = BASE, providerID) {
  const inputs = row.architecture?.input_modalities ?? ["text"];
  const outputs = row.architecture?.output_modalities ?? ["text"];
  const modalities = (values) =>
    Object.fromEntries(["text", "image", "audio", "video", "pdf"].map((name) => [name, values.includes(name)]));
  const context = Number(row.context_length ?? row.top_provider?.context_length ?? 0) || 32768;
  const output = Number(row.top_provider?.max_completion_tokens ?? row.max_completion_tokens ?? 0) || 8192;
  return {
    id: row.id,
    providerID,
    name: row.name ?? row.id,
    api: { id: row.id, url: base, npm: "@ai-sdk/openai-compatible" },
    limit: { context, output },
    capabilities: {
      temperature: true,
      reasoning: (row.supported_parameters ?? []).includes("reasoning"),
      attachment: inputs.some((name) => name !== "text"),
      toolcall: (row.supported_parameters ?? []).includes("tools"),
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
    // Kilo's own warning, carried as the model's tag beside the load badge.
    tag: row.mayTrainOnYourPrompts === true ? "may log prompts" : "",
  };
}

/**
 * A model Kilo doesn't serve from its free pool, said as a model that isn't
 * served — not as a broken account, whose other free models are fine.
 */
function notFree(id, free) {
  const known = [...free.keys()].sort().join(", ");
  return new Response(
    JSON.stringify({
      error: {
        message: `Model ${id} is not on Kilo's free pool now. Free models: ${known || "none"}.`,
        type: "not_found_error",
      },
    }),
    { status: 404, headers: { "content-type": "application/json" } },
  );
}

/** What Kilo's refusal means, in words a reader can act on. */
export async function saidElsewhere(response, model) {
  if (response.ok) return response;
  const text = await response.text();
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  const as = (body) => new Response(body, { status: response.status, statusText: response.statusText, headers });
  if (!/PAID_MODEL_AUTH_REQUIRED|moderation|flagged|filtered/i.test(text)) return as(text);
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return as(text);
  }
  const message = value?.error?.message ?? value?.message;
  if (typeof message !== "string") return as(text);
  value.error = { ...(typeof value.error === "object" ? value.error : {}), message: `${model}: ${message}` };
  return as(JSON.stringify(value));
}

export const PROVIDER = "our-free-model-kilo";

export function kiloLane({ options = {} } = {}) {
  const base = String(options.kiloBase ?? BASE).replace(/\/+$/, "");
  const timeoutMs = Number(options.timeoutMs ?? 300000);
  let known = new Map();
  let listedAt = 0;
  let listing;

  async function free(signal) {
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
  }

  return {
    id: PROVIDER,
    async config(config) {
      config.provider ??= {};
      config.provider[PROVIDER] ??= {
        name: "Kilo Free Pool (keyless)",
        npm: "@ai-sdk/openai-compatible",
        api: base,
        models: {},
      };
    },
    auth: {
      provider: PROVIDER,
      icon: "https://kilo.ai/favicon.ico",
      maxConcurrency: 3,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "Kilo 免费池（无 Key，直接启用）",
          labels: { zh: "Kilo 免费池（无 Key，直接启用）", "zh-TW": "Kilo 免費池（無 Key，直接啟用）", ja: "Kilo 無料プール（キー不要）", de: "Kilo Gratis-Pool, ohne Schlüssel" },
          placeholder: "none",
          async authorize() {
            return { type: "success", key: "none" };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        return {
          baseURL: base,
          apiKey: "none",
          async fetch(request, init) {
            const outgoing = new Request(request, init);
            if (outgoing.method !== "POST" || !outgoing.url.endsWith("/chat/completions"))
              throw new Error("Unsupported Kilo endpoint or method");
            outgoing.signal.throwIfAborted();
            const body = await outgoing.json();
            if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON request object");
            const rows = await free(outgoing.signal);
            if (typeof body.model === "string" && !rows.has(body.model)) return notFree(body.model, rows);
            const signal = AbortSignal.any([outgoing.signal, AbortSignal.timeout(timeoutMs)]);
            const response = await fetch(`${base}/chat/completions`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: body.stream === true ? "text/event-stream" : "application/json",
                "user-agent": UA,
                ...ATTRIBUTION,
              },
              body: JSON.stringify(body),
              signal,
              redirect: "error",
            });
            return saidElsewhere(response, body.model);
          },
        };
      },
      async usage() {
        return { plan: "Kilo Free Pool (keyless)", windows: [] };
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider) {
        try {
          const rows = await free();
          if (!rows.size) return provider.models;
          return Object.fromEntries([...rows.values()].map((row) => [row.id, model(row, base, PROVIDER)]));
        } catch {
          // Kilo unreachable: keep what was last read rather than empty the list.
          return provider.models;
        }
      },
    },
  };
}

export default kiloLane;
