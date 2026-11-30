# magpie-our-free-model

Two free lanes in [Magpie](https://github.com/yetone/magpie), keyless — no account, no card, no key: OpenCode's public gateway and Kilo's free pool. This is a Magpie plugin port of [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) (MIT), cut down to the two lanes that need no vendor account.

## Install

```sh
magpie plugin add github:xspeed1989/magpie-our-free-model
```

Then, in the window: **Providers → the lane's row → Sign in** — the free method asks for nothing. Both lanes appear as their own provider:

| Provider id | Row name | What it serves |
| --- | --- | --- |
| `our-free-model-kilo` | Kilo Free Pool (keyless) | whatever Kilo marks `isFree` in its listing, today 12 models incl. `kilo-auto/free` |
| `our-free-model-opencode` | OpenCode Free (keyless) | OpenCode's public gateway models |

## Configuring it in the window

Two kinds of setting, both editable on the webpage, no config file:

- **Switches on the provider row** — the plugin's `auth.options`, boolean, read per request (no restart):
  - *Send OpenCode's own tool set* (default on) — see "Why the OpenCode lane sends its own tools" below.
  - *Report the newest OpenCode version* — ask OpenCode's updater for its latest client version and use it in the User-Agent.
- **Numbers and addresses** — Plugins → this plugin → **Options** (JSON):

```json
{
  "opencodeBase": "https://opencode.ai",
  "kiloBase": "https://ai-gateway.kilo.ai/api/v1",
  "opencodeVersion": "2.2.5",
  "timeoutMs": 300000
}
```

`opencodeBase`/`kiloBase` point a lane at a relay or a mirror; `timeoutMs` bounds one Kilo turn (Kilo's reasoning models can think for a minute before the first token).

## The two lanes

**Kilo** (`kilo.mjs`) is a plain OpenAI-compatible provider: `GET /models` names the pool with `isFree: true`, those rows become the model list (context, output limit, modalities, and a `may log prompts` tag when Kilo says so), and a turn is forwarded as it came, streamed or whole. A model that isn't on the pool is answered as a model not served (404), so Magpie sets that model aside and not the whole account.

**OpenCode** (`opencode.mjs`) needs its requests to look like OpenCode's own client's — the free tier fingerprints them and answers anything else with `429 FreeUsageLimitError`, which reads exactly like a spent quota:

- User-Agent `opencode/latest/<version>/cli`, `authorization: Bearer public`, `x-opencode-client: cli`;
- a `ses_…` session id (the client's own format: `~((ms << 12) | counter)` in hex plus 14 random base62), a project id, B3 and W3C trace headers;
- the official system prompt and the 13 official tool definitions, byte for byte — generated from `sst/opencode` v2.2.3 (MIT) and pinned in `prompt.txt` / `tools.json`. Rewriting either is read as another agent.

### Why the OpenCode lane sends its own tools

The tier compares tool definitions, so the official 13 replace your agent's while the *Send OpenCode's own tool set* switch is on. Your agent then sees tool names it can't call (`read`, `shell`, …) and its own tools are not offered. Turn that switch off to send your agent's tools instead; the tier's answer to that is the upstream's call, not this plugin's — a 429 says which switch is which in its message.

**As of 2026-11-30 this lane answers 429 from the machine it was built on** (`FreeUsageLimitError`), with or without the official tools, session ids and headers, on every free model. The fingerprint has moved; the Kilo lane is unaffected and serves the same kind of models keyless. If you make the OpenCode lane work again, the fix belongs in `opencode.mjs` — and a note back here.

## Provenance

`prompt.txt` and `tools.json` are copied verbatim from `dsh-our-free-model`'s `src/o2a/assets/` (MIT, © Ebony-Vinyl), which generates them from `sst/opencode` v2.2.3 (MIT). The request shape, session-id format and trace headers follow the same project's `src/o2a/`; the Kilo lane follows its `src/kilo.js`. Do not hand-edit the two assets.

## Test

```sh
node --test
```
