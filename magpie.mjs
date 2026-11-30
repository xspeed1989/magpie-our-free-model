/**
 * Our Free Model: one provider, two keyless lanes behind it.
 *
 * OpenCode's public gateway and Kilo's free pool both serve free models to
 * anyone with no account, and both are reached from here as one Magpie provider,
 * `our-free-model`. A model carries the lane it is served from as its id prefix
 * (`opencode/…`, `kilo/…`), so a request says which lane to send it to without
 * asking Magpie to route by anything else.
 *
 * The addresses, the client version and the switches all come from the plugin's
 * settings page (`page/index.html`), which saves them as this plugin's options
 * (settings.mjs). A save reloads the provider, so the next turn obeys it.
 */
import { kiloLane, model as kiloModel, notFree } from "./kilo.mjs";
import { opencodeLane, model as opencodeModel } from "./opencode.mjs";
import { clean } from "./settings.mjs";

export const PROVIDER = "our-free-model";
export const LANES = ["opencode", "kilo"];
const SEP = "/";

const SDK = "@ai-sdk/openai-compatible";

/** A model id as Magpie knows it: the lane, then the vendor's own id. */
export const keyOf = (lane, id) => `${lane}${SEP}${id}`;

/** The lane and the vendor's id a Magpie model id names. */
export function laneOf(key, fallback) {
  const text = String(key ?? "");
  const at = text.indexOf(SEP);
  if (at < 0) return { lane: fallback, id: text };
  const lane = text.slice(0, at);
  return LANES.includes(lane) ? { lane, id: text.slice(at + 1) } : { lane: fallback, id: text };
}

const json = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

/** The lanes, with the settings in force. */
const lanesOf = (settings) => ({ opencode: opencodeLane(settings), kilo: kiloLane(settings) });

/**
 * The listing, as Magpie model entries.
 *
 * A lane that can't be reached is left out and the other still lists: a spent
 * OpenCode allowance must not take the Kilo models off the provider with it.
 */
export async function models(settings = {}, signal) {
  const current = clean(settings);
  const lanes = lanesOf(current);
  const wanted = LANES.filter((lane) => current[`${lane}On`]);
  const listed = await Promise.allSettled(wanted.map((lane) => lanes[lane].models({ signal })));
  const out = {};
  wanted.forEach((lane, at) => {
    const got = listed[at];
    if (got.status !== "fulfilled") return;
    for (const [id, row] of got.value) {
      const entry = lane === "kilo" ? kiloModel(row, PROVIDER) : opencodeModel(row, PROVIDER);
      if (!entry) continue;
      entry.api.id = keyOf(lane, id);
      out[entry.api.id] = entry;
    }
  });
  return out;
}

/** The provider, as Magpie loads it: `fn(input, options)`, options from the settings page. */
export default async function OurFreeModel(input = {}, options = {}) {
  const settings = clean(options);

  return {
    id: PROVIDER,
    async config(config) {
      config.provider ??= {};
      config.provider[PROVIDER] ??= {
        name: "Our Free Model",
        npm: SDK,
        api: `${settings.opencodeBase}/inference/openai/v1`,
        models: {},
      };
    },
    auth: {
      provider: PROVIDER,
      icon: "https://opencode.ai/favicon-v3.ico",
      maxConcurrency: settings.maxConcurrency,
      methods: [
        {
          type: "api",
          keyless: true,
          label: "免密免费（无 Key，直接启用）",
          labels: { zh: "免密免费（无 Key，直接启用）", "zh-TW": "免密免費（無 Key，直接啟用）", ja: "無鍵無料（キー不要）", de: "Kostenlos, ohne Schlüssel" },
          placeholder: "public",
          // Nothing to ask for: the lanes answer without a key.
          async authorize() {
            return { type: "success", key: "public" };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        if (auth.type !== "api") throw new Error("Sign in to Our Free Model again.");
        const lanes = lanesOf(settings);
        return {
          baseURL: `${settings.opencodeBase}/inference/openai/v1`,
          apiKey: "public",
          async fetch(request, init) {
            const signal = init?.signal ?? undefined;
            if ((init?.method ?? "GET").toUpperCase() !== "POST") {
              return json(405, { message: "Only chat completions are sent from here.", type: "invalid_request_error" });
            }
            signal?.throwIfAborted();
            let body;
            try {
              body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
            } catch {
              body = undefined;
            }
            if (!body || typeof body !== "object" || Array.isArray(body)) return json(400, { message: "Expected a JSON request object.", type: "invalid_request_error" });
            const { lane, id } = laneOf(body.model, "kilo");
            if (!settings[`${lane}On`]) {
              return json(400, { message: `The ${lane} lane is switched off on the plugin's settings page.`, type: "invalid_request_error" });
            }
            body.model = id;
            if (lane === "opencode") return lanes.opencode.send(body, { signal, directory: input?.directory });
            const free = await lanes.kilo.models({ signal }).catch(() => new Map());
            if (free.size && !free.has(id)) return notFree(id, free);
            return lanes.kilo.send(body, { signal });
          },
        };
      },
      async usage() {
        return { plan: "Our Free Model (keyless)", windows: [] };
      },
    },
    provider: {
      id: PROVIDER,
      async models(provider, { signal } = {}) {
        const listed = await models(settings, signal);
        return Object.keys(listed).length ? listed : provider.models;
      },
    },
  };
}
