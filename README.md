# magpie-our-free-model

Our Free Model: one [Magpie](https://github.com/yetone/magpie) provider with three free lanes behind it — no card, no key. OpenCode's public gateway, Kilo's free pool, and EAC's co-paid gateway (that last one unlocked by a GitHub sign-in and a star). A Magpie port of [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) (MIT).

## Install

```sh
magpie plugin add github:xspeed1989/magpie-our-free-model
```

Then **Providers → Our Free Model → Sign in**, and pick one:

- **免密免费（无 Key，直接启用）** — asks for nothing, done at once. Kilo and OpenCode answer anyone.
- **EAC（GitHub 登录 + Star 解锁）** — opens the gateway's GitHub sign-in; authorize it, star the repository it names, and the sign-in finishes on its own. EAC's models need this token on every turn.

Both sign-ins can be in use at once: the GitHub token is kept in the plugin's own file (`$XDG_DATA_HOME/our-free-model/eac.json`, mode 600), because magpie keeps one account per provider and either sign-in would replace the other's there. So the keyless method can be signed in to again without losing EAC, and turning EAC off is the switch, not a sign-out.

One provider, `our-free-model`, serves all three; each model names its lane in its id — `eac/moonshotai/kimi-k3.1-pro`, `kilo/kilo-auto/free`, `opencode/big-pickle`.

## The settings page

**Plugins → Our Free Model** (`page/index.html`) is the whole configuration — no config file, no JSON by hand:

| | |
| --- | --- |
| EAC | on/off |
| OpenCode | on/off, its base address, the client version, *send OpenCode's own tool set*, *follow the newest client version* |
| Kilo | on/off, its base address |
| Shared | one turn's timeout, how many turns at once |

Saving writes this plugin's options and reloads the provider, so the next turn goes by what the page says. A lane switched off is not listed and not sent to; the provider keeps the other lane's models.

## What each lane serves

| Lane | Today | How |
| --- | --- | --- |
| `eac/…` | 13 models, incl. `moonshotai/kimi-k3.1-pro`, `mistralai/mistral-large-4-1t-a52b` | HMAC-signed requests, plus the account's GitHub token |
| `kilo/…` | 12 models Kilo marks `isFree`, incl. `kilo-auto/free` | plain OpenAI-compatible, no fingerprint |
| `opencode/…` | 11 models OpenCode prices at 0, incl. `big-pickle`, `beam-free` | OpenCode's own client shape |

Kilo says its free pool may be logged and used to improve the model, so nothing sensitive belongs there; those models carry a `may log prompts` tag.

## The EAC lane

EAC's gateway is an IP literal behind a private Caddy root, so it is reached with `https.request` and that root pinned in `eac.mjs` — `fetch` can't be given a `ca`, and `NODE_EXTRA_CA_CERTS` would widen the trust store for every other lane too. Each request carries an HMAC of the method, path and SHA-256 of its body (`sign()` in `eac.mjs`), keyed by the sealed secret; a turn also carries `x-ofm-user`, the GitHub token the sign-in kept. The listing is public and needs no token, so the models show up before you sign in — a turn without one answers 401 with a note pointing at the sign-in.

The sign-in itself is the gateway's: `GET /auth/github/start?link=…` mints a ticket and redirects to GitHub, `GET /auth/poll?link=…&retain=1` answers `pending` until the account has starred the repository, then `ok` with the token, and `/auth/ack` confirms it once.

## The OpenCode lane's client shape

OpenCode's free tier fingerprints requests and answers anything else with `429 FreeUsageLimitError`, which reads exactly like a spent quota. So the lane sends its own client's:

- User-Agent `opencode/latest/<version>/cli`, `authorization: Bearer public`, `x-opencode-client: cli`;
- a `ses_…` session id in the client's own format (`~((ms << 12) | counter)` in hex plus 14 base62), a project id, B3 and W3C trace headers;
- the official system prompt and the 13 official tool definitions, byte for byte — generated from `sst/opencode` v2.2.3 (MIT) and pinned in `prompt.txt` / `tools.json`.

*Send OpenCode's own tool set* replaces your agent's tools with the official 13 while it is on; your agent then sees tool names it can't call (`read`, `shell`, …). Turn it off to send your agent's tools and let the upstream decide.

**As of 2026-11-30 the OpenCode lane answers 429 from the machine this was built on**, with or without the official tools, session ids and headers, on every free model — the fingerprint has moved. The Kilo lane is unaffected and serves the same kind of models keyless, which is why both lanes live behind one provider. A fix belongs in `opencode.mjs`, and a note back here.

## Provenance

`eac.mjs` carries the sealed credential `dsh-our-free-model` ships (`src/vault.js`'s seal, opened at build time) and its gateway's root CA (`src/eac.js`). `prompt.txt` and `tools.json` are copied verbatim from `dsh-our-free-model`'s `src/o2a/assets/` (MIT, © Ebony-Vinyl), which generates them from `sst/opencode` v2.2.3 (MIT). The request shape, session-id format and trace headers follow that project's `src/o2a/`; the Kilo lane follows its `src/kilo.js`. Do not hand-edit the two assets.

## Test

```sh
node --test
```
