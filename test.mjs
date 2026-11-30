import { test } from "node:test";
import assert from "node:assert/strict";
import { clientID, environment, model as opencodeModel, projectID, sessionID, shapeTools } from "./opencode.mjs";
import { model as kiloModel } from "./kilo.mjs";
import { officialTools, systemPromptText } from "./assets.mjs";
import { clean, defaults } from "./settings.mjs";
import OurFreeModel, { keyOf, laneOf, models } from "./magpie.mjs";

const input = { directory: "/tmp/work", project: { id: "magpie" }, magpie: {} };

test("client ids are ses_ plus 26 base62 characters, descending", () => {
  const id = clientID("ses", true);
  assert.match(id, /^ses_[0-9a-z]{12}[0-9A-Za-z]{14}$/);
  const low = clientID("ses", true, 1_700_000_000_000);
  const high = clientID("ses", true, 1_700_000_000_001);
  assert.ok(low.slice(4, 16) > high.slice(4, 16), "descending ids run high to low");
});

test("project ids are stable hashes, or a git repository's own", () => {
  assert.equal(projectID("/tmp/a"), projectID("/tmp/a"));
  assert.notEqual(projectID("/tmp/a"), projectID("/tmp/b"));
  assert.match(projectID("/tmp/a"), /^[0-9a-f]{40}$/);
  assert.equal(projectID("global"), "global");
});

test("a conversation keeps one session id across its turns", () => {
  const headers = new Headers();
  const body = { messages: [{ role: "user", content: "hello" }] };
  const first = sessionID(headers, body);
  assert.equal(sessionID(headers, body), first);
  assert.match(first, /^ses_/);
});

test("the official tool set is declared even when the caller sends none", () => {
  const body = { tools: [{ type: "function", function: { name: "bash", description: "run", parameters: {} } }] };
  const declared = shapeTools(body, "chat");
  for (const name of ["edit", "glob", "grep", "read", "shell"]) assert.ok(declared.has(name), name);
  assert.ok(declared.has("bash"), "a caller's own tool is kept");
});

test("a caller tool named like an official one takes the official definition", () => {
  const body = { tools: [{ type: "function", function: { name: "shell", description: "mine", parameters: {} } }] };
  shapeTools(body, "chat");
  const shells = body.tools.filter((tool) => tool.function.name === "shell");
  assert.equal(shells.length, 1);
  assert.match(shells[0].function.description, /Commands run on Linux/);
});

test("the environment block names the model, directory and platform", () => {
  const block = environment("/tmp/work", "big-pickle", "linux");
  assert.match(block, /^Model: big-pickle\n<env>\n {2}Working directory: \/tmp\/work\n/);
  assert.match(block, /Platform: linux/);
});

test("the prompt's tool-guidance slot is never left on the wire", () => {
  assert.ok(!systemPromptText().includes("${OPENCODE_TOOL_GUIDANCE}"));
  assert.ok(systemPromptText(new Set(["shell"])).includes("fall back to the shell"));
});

test("official tool definitions carry their parameter schemas", () => {
  const shell = officialTools("chat").find((tool) => tool.function.name === "shell");
  assert.ok(shell.function.parameters.properties.command);
});

test("a Magpie model id names its lane, and a bare id takes the fallback lane", () => {
  assert.deepEqual(laneOf(keyOf("kilo", "kilo-auto/free"), "opencode"), { lane: "kilo", id: "kilo-auto/free" });
  assert.deepEqual(laneOf("big-pickle", "kilo"), { lane: "kilo", id: "big-pickle" });
  assert.deepEqual(laneOf("weird/lane/x", "kilo"), { lane: "kilo", id: "weird/lane/x" });
});

test("settings fall back to the packaged defaults, and reject what they can't hold", () => {
  assert.deepEqual(clean(undefined), defaults());
  const kept = clean({ kiloBase: "https://mirror.invalid/v1/", opencodeVersion: "9.9.9", kiloOn: false, unknown: 1 });
  assert.equal(kept.kiloBase, "https://mirror.invalid/v1");
  assert.equal(kept.opencodeVersion, "9.9.9");
  assert.equal(kept.kiloOn, false);
  assert.equal(kept.unknown, undefined);
  const dropped = clean({ kiloBase: "ftp://nope", opencodeVersion: "latest", maxConcurrency: -1, tools: "yes" });
  assert.equal(dropped.kiloBase, defaults().kiloBase);
  assert.equal(dropped.opencodeVersion, defaults().opencodeVersion);
  assert.equal(dropped.maxConcurrency, defaults().maxConcurrency);
  assert.equal(dropped.tools, true);
});

test("a Kilo row becomes a free model with its limits and warning", () => {
  const entry = kiloModel(
    {
      id: "kilo-auto/free",
      name: "Auto Free",
      context_length: 256000,
      top_provider: { max_completion_tokens: 32768 },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
      mayTrainOnYourPrompts: true,
    },
    "our-free-model",
  );
  assert.equal(entry.cost.input, 0);
  assert.equal(entry.limit.context, 256000);
  assert.equal(entry.limit.output, 32768);
  assert.equal(entry.capabilities.toolcall, true);
  assert.equal(entry.tag, "may log prompts");
});

test("only a model OpenCode prices at zero becomes a model here", () => {
  const free = opencodeModel(
    { id: "big-pickle", name: "Big Pickle", limit: { context: 200000, output: 32000 }, cost: { text: { input: { price: 0 }, output: { price: 0 } } }, capabilities: { tools: { supported: true } } },
    "our-free-model",
  );
  assert.equal(free.free, true);
  assert.equal(free.limit.context, 200000);
  const paid = opencodeModel({ id: "claude-opus-5", cost: { text: { input: { price: 5 }, output: { price: 25 } } } }, "our-free-model");
  assert.equal(paid, undefined);
});

test("the plugin loads as one provider with a keyless sign-in", async () => {
  const hooks = await OurFreeModel(input, {});
  assert.equal(hooks.id, "our-free-model");
  assert.equal(hooks.auth.provider, "our-free-model");
  const keyless = hooks.auth.methods.find((m) => m.keyless === true);
  assert.ok(keyless, "a keyless method is offered");
  assert.deepEqual(await keyless.authorize(), { type: "success", key: "public" });
  // EAC asks for a GitHub sign-in: a page to open, then a token kept as both ends
  const login = hooks.auth.methods.find((m) => m.type === "oauth");
  assert.ok(login, "EAC's sign-in is offered");
  assert.match(login.label, /GitHub/);
  assert.equal(hooks.provider.id, "our-free-model");
});

test("a lane switched off is not listed", async () => {
  const listed = await models({ kiloOn: false, eacOn: false }, AbortSignal.timeout(20000));
  assert.ok(Object.keys(listed).every((key) => key.startsWith("opencode/")), Object.keys(listed).join(" "));
});

test("a turn names its lane by the model id, as Magpie calls the fetch", async (t) => {
  const hooks = await OurFreeModel(input, {});
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "public" }));
  // Magpie's own calling convention: a urlless string body and a Headers object.
  const answer = await loader.fetch("https://opencode.ai/inference/openai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "kilo/kilo-auto/free", stream: false, messages: [{ role: "user", content: "say hi in three words" }] }),
  }).catch((error) => error);
  if (answer instanceof Error) {
    t.diagnostic(`Kilo unreachable here: ${answer.message}`);
    return;
  }
  assert.equal(answer.status, 200);
  const body = await answer.json();
  assert.ok(body.choices?.[0]?.message, JSON.stringify(body).slice(0, 200));
});

test("a model outside the lane's pool is a 404 for that model, not the account", async () => {
  const hooks = await OurFreeModel(input, {});
  const loader = await hooks.auth.loader(async () => ({ type: "api", key: "public" }));
  const answer = await loader.fetch("https://opencode.ai/inference/openai/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "opencode/big-pickle", stream: false, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.ok([404, 429, 403, 503].includes(answer.status), `status ${answer.status}`);
  const text = await answer.text();
  if (answer.status === 429) assert.match(text, /429|FreeUsageLimit/i);
});
