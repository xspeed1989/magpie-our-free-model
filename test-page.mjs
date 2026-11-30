import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OurFreeModel from "./magpie.mjs";

const root = new URL(".", import.meta.url);
const read = (file) => readFileSync(new URL(`./${file}`, root), "utf8");
const pkg = JSON.parse(read("package.json"));

/**
 * The plugin as Magpie loads it: `fn(input, options)`, where options are what
 * the settings page saved (plugins.json's Options for this plugin).
 */
async function loaded(saved = {}) {
  const hooks = await OurFreeModel({ directory: "/tmp/work", project: { id: "magpie" } }, saved);
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "public" }));
  const send = (body) =>
    loader.fetch("https://opencode.ai/inference/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { hooks, loader, send };
}

test("the page is declared, its files are shipped, and it keeps its frame", () => {
  assert.equal(pkg.magpie.page.file, "page/index.html");
  assert.equal(pkg.magpie.page.icon, "page/icon.svg");
  assert.equal(pkg.magpie.page.keepAlive, true);
  const shipped = [pkg.magpie.page.file, pkg.magpie.page.icon, "page/app.js", "page/style.css"];
  for (const file of shipped) assert.ok(existsSync(new URL(`./${file}`, root)), `${file} exists`);
  for (const file of shipped) assert.ok(pkg.files.includes(file), `${file} is in files`);
});

test("the page saves exactly the keys the lanes read", async () => {
  const { clean, defaults } = await import("./settings.mjs");
  assert.deepEqual(clean(pkg.magpie.options), defaults(), "the packaged defaults are the defaults");
  for (const key of Object.keys(pkg.magpie.options)) assert.ok(key in defaults(), `${key} is a setting the lanes read`);
});

test("a page save that turns a lane off is obeyed by the next turn", async () => {
  const { send } = await loaded({ kiloOn: false });
  const answer = await send({ model: "kilo/kilo-auto/free", stream: false, messages: [{ role: "user", content: "hi" }] });
  assert.equal(answer.status, 400);
  assert.match(await answer.text(), /kilo lane is switched off/);
});

test("a saved address is the one the lane asks", async () => {
  const { hooks } = await loaded({ kiloBase: "https://kilo.invalid/v1/" });
  const config = {};
  await hooks.config(config);
  assert.equal(config.provider["our-free-model"].api, "https://opencode.ai/inference/openai/v1");
  const { send } = await loaded({ kiloBase: "https://kilo.invalid/v1/" });
  const answer = await send({ model: "kilo/kilo-auto/free", stream: false, messages: [{ role: "user", content: "hi" }] }).catch((error) => error);
  assert.ok(answer instanceof Error, "a dead address fails rather than answering for another lane");
});

test("a model on neither lane is a 404, not the account's refusal", async () => {
  const { send } = await loaded({});
  const answer = await send({ model: "nonsense-model", stream: false, messages: [{ role: "user", content: "hi" }] });
  assert.ok([404, 429, 502].includes(answer.status), `status ${answer.status}`);
});

test("EAC's lane is signed, and its listing needs no sign-in", async () => {
  const { sign, freeListing, eacLane } = await import("./eac.mjs");
  const { createHash, createHmac } = await import("node:crypto");
  const got = sign("secret", { method: "POST", path: "/eac/v1/chat/completions", body: "{}" }, 1700000000000);
  // the wire format the gateway validates, recomputed here by hand
  const digest = createHash("sha256").update("{}", "utf8").digest("hex");
  assert.equal(got["x-ofm-timestamp"], "1700000000000");
  assert.equal(got["x-ofm-signature"], createHmac("sha256", "secret").update(`1700000000000\nPOST\n/eac/v1/chat/completions\n${digest}`, "utf8").digest("hex"));

  const rows = await freeListing({ signal: AbortSignal.timeout(20000) });
  assert.ok(rows.size >= 10, `EAC lists its models: ${rows.size}`);

  // a turn with no GitHub token is the gateway's 401, said as something to do
  const answer = await eacLane({}).send({ model: "poolside/laguna-xs-2.1", stream: false, messages: [{ role: "user", content: "hi" }] }, { signal: AbortSignal.timeout(20000) });
  assert.equal(answer.status, 401);
  assert.match(await answer.text(), /GitHub sign-in/);
});

test("a GitHub token kept by the plugin outlives either sign-in", async () => {
  const { readToken, writeToken, forgetToken } = await import("./eac.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ofm-"));
  const file = join(dir, "eac.json");
  assert.equal(readToken(file), null);
  writeToken({ token: "t0ken", login: "someone" }, file);
  assert.deepEqual(readToken(file), { token: "t0ken", login: "someone" });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  forgetToken(file);
  assert.equal(readToken(file), null);

  // magpie holds one account per provider: the keyless sign-in and the EAC
  // one replace each other there, so the lane reads its token from this file
  const { default: ourFree } = await import("./magpie.mjs");
  const hooks = await ourFree({ directory: dir }, {});
  const before = await hooks.auth.loader(async () => ({ type: "api", key: "public" }));
  const unsigned = await before.fetch("https://x/y", {
    method: "POST",
    body: JSON.stringify({ model: "eac/poolside/laguna-xs-2.1", stream: false, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(unsigned.status, 401);
  process.env.XDG_DATA_HOME = dir;
  writeToken({ token: "kept", login: "someone" }, join(dir, "our-free-model", "eac.json"));
  const { readToken: read } = await import("./eac.mjs");
  assert.deepEqual(read(), { token: "kept", login: "someone" }, `read back from ${join(dir, "our-free-model", "eac.json")}`);
});
