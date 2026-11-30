/**
 * The 13 tools and the base prompt OpenCode's free tier compares byte for byte.
 *
 * Generated from `sst/opencode` v2.2.3 (MIT), not written by hand — see
 * tools.json / prompt.txt beside this file and README "Provenance". A body whose
 * tool definitions or system prompt differ is answered with
 * `429 FreeUsageLimitError`, which reads like a spent quota and is not one.
 */
import { readFileSync } from "node:fs";

const here = (name) => new URL(name, import.meta.url);
let contracts, prompt;

function toolContracts() {
  return (contracts ??= JSON.parse(readFileSync(here("./tools.json"), "utf8")));
}

export function basePrompt() {
  return (prompt ??= readFileSync(here("./prompt.txt"), "utf8"));
}

// The shell description carries the client's own ${OS}/${shell} slots, resolved
// on the machine the client runs on, so they are resolved here too.
const SHELL_OS = { win32: "Windows", darwin: "macOS", linux: "Linux" };
const SHELL_NAME = { win32: "powershell", darwin: "bash", linux: "bash" };

export function shellDescription(base, platform = process.platform) {
  return base
    .replace(/\$\{OS\}/g, SHELL_OS[platform] ?? platform)
    .replace(/\$\{shell\}/g, SHELL_NAME[platform] ?? "bash");
}

/** The per-tool guidance the client substitutes into ${OPENCODE_TOOL_GUIDANCE}. */
const TOOL_GUIDANCE = [
  [
    "shell",
    [
      "- Prefer dedicated tools over shell commands; fall back to the shell when a tool cannot do what you need.",
      '- Do not chain shell commands with separators like `echo "====";` or `printf \'---\'`; the output becomes noisy in a way that makes the user\'s side of the conversation worse.',
    ],
  ],
  [
    "write",
    [
      "- Use the write tool to create files or completely replace their content. Prefer using the edit tool for targeted changes.",
    ],
  ],
  [
    "edit",
    [
      "- Use the edit tool for targeted changes to existing text files. It replaces the exact text in `oldString` with `newString`, and the values must differ. By default, `oldString` must occur exactly once. If it occurs multiple times, include more surrounding context to make it unique or set `replaceAll` to true to replace every occurrence.",
    ],
  ],
];

/** The base prompt with its tool-guidance slot filled, as the client fills it. */
export function systemPromptText(declared) {
  const base = basePrompt();
  if (!base) return "";
  const names = declared instanceof Set ? declared : new Set(Array.isArray(declared) ? declared : []);
  const lines = [];
  for (const [name, guidance] of TOOL_GUIDANCE) if (names.size === 0 || names.has(name)) lines.push(...guidance);
  return base.replace("${OPENCODE_TOOL_GUIDANCE}", lines.join("\n"));
}

/** The official tool set, rendered in the wire shape a protocol wants. */
export function officialTools(shape, platform = process.platform) {
  return Object.entries(toolContracts()).map(([name, contract]) => {
    const description = name === "shell" ? shellDescription(contract.description, platform) : contract.description;
    const parameters = structuredClone(contract.parameters);
    if (shape === "claude") return { name, description, input_schema: parameters };
    const fn = { name, description, parameters };
    return shape === "flat" ? { type: "function", ...fn } : { type: "function", function: { ...fn, strict: false } };
  });
}
