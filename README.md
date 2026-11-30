# magpie-our-free-model

Our Free Model: one [Magpie](https://github.com/yetone/magpie) provider with two keyless lanes behind it — no account, no card, no key. OpenCode's public gateway and Kilo's free pool. A Magpie port of [Ebony-Vinyl/dsh-our-free-model](https://github.com/Ebony-Vinyl/dsh-our-free-model) (MIT), cut down to the two lanes that need no vendor account.

## Install

```sh
magpie plugin add github:xspeed1989/magpie-our-free-model
```

Then **Providers → Our Free Model → Sign in**: the free method asks for nothing and is done at once. One provider, `our-free-model`, serves both lanes; each model names its lane in its id, `kilo/kilo-auto/free` or `opencode/big-pickle`.

## The settings page

**Plugins → Our Free Model** (`page/index.html`) is the whole configuration — no config file, no JSON by hand:

| | |
| --- | --- |
| OpenCode | on/off, its base address, the client version, *send OpenCode's own tool set*, *follow the newest client version* |
| Kilo | on/off, its base address |
| Shared | one turn's timeout, how many turns at once |

Saving writes this plugin's options and reloads the provider, so the next turn goes by what the page says. A lane switched off is not listed and not sent to; the provider keeps the other lane's models.

## What each lane serves

| Lane | Today | How |
| --- | --- | --- |
| `kilo/…` | 12 models Kilo marks `isFree`, incl. `kilo-auto/free` | plain OpenAI-compatible, no fingerprint |
| `opencode/…` | 11 models OpenCode prices at 0, incl. `big-pickle`, `beam-free` | OpenCode's own client shape |

Kilo says its free pool may be logged and used to improve the model, so nothing sensitive belongs there; those models carry a `may log prompts` tag.

## The OpenCode lane's client shape

OpenCode's free tier fingerprints requests and answers anything else with `429 FreeUsageLimitError`, which reads exactly like a spent quota. So the lane sends its own client's:

- User-Agent `opencode/latest/<version>/cli`, `authorization: Bearer public`, `x-opencode-client: cli`;
- a `ses_…` session id in the client's own format (`~((ms << 12) | counter)` in hex plus 14 base62), a project id, B3 and W3C trace headers;
- the official system prompt and the 13 official tool definitions, byte for byte — generated from `sst/opencode` v2.2.3 (MIT) and pinned in `prompt.txt` / `tools.json`.

*Send OpenCode's own tool set* replaces your agent's tools with the official 13 while it is on; your agent then sees tool names it can't call (`read`, `shell`, …). Turn it off to send your agent's tools and let the upstream decide.

**As of 2026-11-30 the OpenCode lane answers 429 from the machine this was built on**, with or without the official tools, session ids and headers, on every free model — the fingerprint has moved. The Kilo lane is unaffected and serves the same kind of models keyless, which is why both lanes live behind one provider. A fix belongs in `opencode.mjs`, and a note back here.

## Provenance

`prompt.txt` and `tools.json` are copied verbatim from `dsh-our-free-model`'s `src/o2a/assets/` (MIT, © Ebony-Vinyl), which generates them from `sst/opencode` v2.2.3 (MIT). The request shape, session-id format and trace headers follow that project's `src/o2a/`; the Kilo lane follows its `src/kilo.js`. Do not hand-edit the two assets.

## Test

```sh
node --test
```
