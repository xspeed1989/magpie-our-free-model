/**
 * Kilo's public gateway free pool, without an account.
 *
 * Kilo's gateway serves its free pool to anyone: no key, no session, no client
 * fingerprint. `GET /models` marks the pool with `isFree: true`, and those are
 * the models offered here. A turn is forwarded as it came, streamed or whole.
 *
 * Kilo says every free-pool model may be logged by the upstream provider and
 * used to improve it (`mayTrainOnYourPrompts`), so nothing sensitive belongs on
 * this lane — the settings page says so too.
 */
export const BASE = "https://ai-gateway.kilo.ai/api/v1";
export const ATTRIBUTION = { "http-referer": "https://kilo.ai/", "x-title": "Magpie Our Free Model" };
const UA = "magpie-our-free-model";
const LISTING_TIMEOUT = 15000;

const FREE = (row) =>
  row?.isFree === true &&
  typeof row?.id === "string" &&
  row.id.trim() !== "" &&
  row.id !== "__proto__";

/** The free rows of Kilo's listing, as a Map id → row (never throws alone). */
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
export function model(row, providerID) {
  const inputs = row.architecture?.input_modalities ?? ["text"];
  const outputs = row.architecture?.output_modalities ?? ["text"];
  const modalities = (values) =>
    Object.fromEntries(["text", "image", "audio", "video", "pdf"].map((name) => [name, values.includes(name)]));
  const context = Number(row.context_length ?? row.top_provider?.context_length ?? 0) || 32768;
  const output = Number(row.top_provider?.max_completion_tokens ?? row.max_completion_tokens ?? 0) || 8192;
  const params = row.supported_parameters ?? [];
  return {
    id: row.id,
    providerID,
    name: row.name ?? row.id,
    api: { id: row.id, npm: "@ai-sdk/openai-compatible" },
    limit: { context, output },
    capabilities: {
      temperature: true,
      reasoning: params.includes("reasoning"),
      attachment: inputs.some((name) => name !== "text"),
      toolcall: params.includes("tools"),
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
    // Kilo's own warning, carried as the model's tag beside its load
    tag: row.mayTrainOnYourPrompts === true ? "may log prompts" : "",
  };
}

/** What Kilo's refusal means, in words a reader can act on. */
async function saidElsewhere(response, name) {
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
  value.error = { ...(typeof value.error === "object" ? value.error : {}), message: `${name}: ${message}` };
  return as(JSON.stringify(value));
}

/** A model Kilo doesn't serve from its free pool, said as a model not served. */
export function notFree(id, free) {
  const known = [...free.keys()].sort().join(", ");
  return new Response(
    JSON.stringify({
      error: { message: `Model ${id} is not on Kilo's free pool now. Free models: ${known || "none"}.`, type: "not_found_error" },
    }),
    { status: 404, headers: { "content-type": "application/json" } },
  );
}

/** The Kilo lane: its model list, and one turn sent as it came. */
export function kiloLane(options = {}) {
  const base = String(options.kiloBase ?? BASE).replace(/\/+$/, "");
  const timeoutMs = Number(options.timeoutMs ?? 300000);
  return {
    id: "kilo",
    base,
    async models({ signal } = {}) {
      return freeListing(base, { signal });
    },
    async send(body, { signal } = {}) {
      const limit = AbortSignal.timeout(timeoutMs);
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: body.stream === true ? "text/event-stream" : "application/json",
          "user-agent": UA,
          ...ATTRIBUTION,
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, limit]) : limit,
        redirect: "error",
      });
      return saidElsewhere(response, body.model);
    },
  };
}
