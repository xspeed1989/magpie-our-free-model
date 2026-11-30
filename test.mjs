import { test } from "node:test";
import assert from "node:assert/strict";
import { clientID, environment, projectID, sessionID, shapeTools } from "./opencode.mjs";
import { model } from "./kilo.mjs";
import { officialTools, systemPromptText } from "./assets.mjs";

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
  const shell = body.tools.find((tool) => tool.function.name === "shell");
  assert.match(shell.function.description, /Commands run on Linux/);
  assert.equal(body.tools.filter((tool) => tool.function.name === "shell").length, 1);
});

test("the environment block names the model, directory and platform", () => {
  const block = environment("/tmp/work", "big-pickle", "linux");
  assert.match(block, /^Model: big-pickle\n<env>\n  Working directory: \/tmp\/work\n/);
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

test("a Kilo row becomes a free model with its limits and warning", () => {
  const entry = model(
    {
      id: "kilo-auto/free",
      name: "Auto Free",
      context_length: 256000,
      top_provider: { max_completion_tokens: 32768 },
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["tools", "reasoning"],
      mayTrainOnYourPrompts: true,
    },
    "https://example.invalid/v1",
    "our-free-model-kilo",
  );
  assert.equal(entry.cost.input, 0);
  assert.equal(entry.limit.context, 256000);
  assert.equal(entry.limit.output, 32768);
  assert.equal(entry.capabilities.toolcall, true);
  assert.equal(entry.tag, "may log prompts");
});
