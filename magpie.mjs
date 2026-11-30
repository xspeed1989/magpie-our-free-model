/**
 * Our Free Model: one provider, three keyless lanes behind it.
 *
 * EAC, Kilo's free pool and OpenCode's public gateway all serve free models,
 * and each is reached from here as one Magpie provider, `our-free-model`. A
 * model carries its lane as its id prefix (`eac/…`, `kilo/…`, `opencode/…`), so
 * a request says which lane to send it to without asking Magpie to route by
 * anything else.
 *
 * EAC is the one that asks for a GitHub sign-in: a star on the repository the
 * gateway names. The other two answer anyone. The addresses, the switches and
 * the client version come from the plugin's settings page (`page/index.html`),
 * which saves them as this plugin's options (settings.mjs); a save reloads the
 * provider, so the next turn obeys it.
 */
import { eacLane, loginPage, loginStart, mintLink, model as eacModel, readToken, waitForSignIn, writeToken } from "./eac.mjs";
import { kiloLane, model as kiloModel, notFree } from "./kilo.mjs";
import { opencodeLane, model as opencodeModel } from "./opencode.mjs";
import { clean } from "./settings.mjs";

export const PROVIDER = "our-free-model";
export const LANES = ["eac", "kilo", "opencode"];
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

/** A lane's row-to-model map, by lane. */
const rowOf = (lane) => (lane === "kilo" ? kiloModel : lane === "eac" ? eacModel : opencodeModel);

/** The lanes, with the settings in force. EAC needs the account's token, when there is one. */
const lanesOf = (settings, userToken) => ({
  eac: eacLane({ userToken, timeoutMs: settings.timeoutMs }),
  kilo: kiloLane(settings),
  opencode: opencodeLane(settings),
});

/**
 * The listing, as Magpie model entries.
 *
 * A lane that can't be reached is left out and the others still list: a spent
 * OpenCode allowance must not take the other lanes' models off the provider
 * with it.
 */
export async function models(settings = {}, signal, userToken) {
  const current = clean(settings);
  const lanes = lanesOf(current, userToken);
  const wanted = LANES.filter((lane) => current[`${lane}On`]);
  const listed = await Promise.allSettled(wanted.map((lane) => lanes[lane].models({ signal })));
  const out = {};
  wanted.forEach((lane, at) => {
    const got = listed[at];
    if (got.status !== "fulfilled") return;
    for (const [id, row] of got.value) {
      const entry = rowOf(lane)(row, PROVIDER);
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
        {
          type: "oauth",
          label: "EAC（GitHub 登录 + Star 解锁）",
          labels: { zh: "EAC（GitHub 登录 + Star 解锁）", "zh-TW": "EAC（GitHub 登入 + Star 解鎖）", ja: "EAC（GitHub ログイン + Star で解除）", de: "EAC (GitHub-Anmeldung + Stern)" },
          /**
           * The page Magpie opens is the gateway's own sign-in start; this
           * waits there until the account has starred the repository, then
           * hands the token over as the account's access and refresh. It is
           * not a token that expires, so the same value renews it.
           */
          async authorize(_inputs, { signal } = {}) {
            const link = mintLink();
            // registered before the page opens, so the first poll of a slow
            // browser reads "pending" rather than "no such link"
            await loginStart(link, { signal });
            return {
              url: loginPage(link),
              instructions: "用 GitHub 登录，并给网关要求的仓库点 Star；登录页停下后回到这里等它自己完成。",
              method: "callback",
              async callback(_code, { signal: waited } = {}) {
                const stop = waited ?? signal;
                const account = await waitForSignIn(link, { signal: stop });
                // Kept in the plugin's own file as well: magpie holds one
                // account per provider, so this sign-in and the keyless one
                // would otherwise replace each other, and the settings page
                // is where both switches live.
                writeToken(account);
                return { type: "success", refresh: account.token, access: account.token, login: account.login, link };
              },
            };
          },
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (!auth) return {};
        if (auth.type !== "api" && auth.type !== "oauth") throw new Error("Sign in to Our Free Model again.");
        // The GitHub token comes from the plugin's own file: magpie's account
        // for the provider is whichever of the two sign-ins came last.
        const userToken = readToken()?.token ?? (auth.type === "oauth" ? (auth.access ?? auth.refresh) : undefined);
        const lanes = lanesOf(settings, userToken);
        return {
          baseURL: `${settings.opencodeBase}/inference/openai/v1`,
          apiKey: auth.type === "api" ? (auth.key ?? "public") : "public",
          // magpie hands the fetch a url, not a Request: the body is the string it built
          async fetch(_url, init) {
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
            if (lane === "eac") return lanes.eac.send(body, { signal });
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
      async models(provider, { signal, auth } = {}) {
        const userToken = readToken()?.token ?? (auth?.type === "oauth" ? (auth.access ?? auth.refresh) : undefined);
        const listed = await models(settings, signal, userToken);
        return Object.keys(listed).length ? listed : provider.models;
      },
    },
  };
}
