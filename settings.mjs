/**
 * What the settings page keeps, and what the lanes read.
 *
 * The page saves an object of its own (JSON, under the plugin's Options in
 * Magpie's plugins.json), which Magpie hands the plugin as `fn(input, options)`.
 * A provider plugin's options save reloads the host, so a save is obeyed by the
 * next turn. This module is the one place that decides which keys exist and what
 * a saved value has to look like, so the page and the lanes never disagree.
 */
export const PROVIDER = "our-free-model";

export const BASE = {
  opencodeBase: "https://opencode.ai",
  kiloBase: "https://ai-gateway.kilo.ai/api/v1",
  opencodeVersion: "2.2.5",
  timeoutMs: 300000,
  maxConcurrency: 2,
};

/** The EAC lane's own switch, read here so a page can show whether a token is kept. */
export const SWITCHES = ["opencodeOn", "kiloOn", "eacOn", "tools", "latestVersion"];

/** What is in force with nothing saved: both lanes on, OpenCode's own client shape. */
export function defaults() {
  return { ...BASE, opencodeOn: true, kiloOn: true, eacOn: true, tools: true, latestVersion: true };
}

const boolean = (value) => (typeof value === "boolean" ? value : undefined);
const number = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};
const text = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
const address = (value) => {
  const found = text(value);
  if (!found) return undefined;
  try {
    const url = new URL(found);
    return url.protocol === "https:" || url.protocol === "http:" ? found.replace(/\/+$/, "") : undefined;
  } catch {
    return undefined;
  }
};

/** `raw` over the defaults, each key checked, an unknown key dropped. */
export function clean(raw) {
  const out = defaults();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of SWITCHES) {
    const value = boolean(raw[key]);
    if (value !== undefined) out[key] = value;
  }
  for (const key of ["opencodeBase", "kiloBase"]) {
    const value = address(raw[key]);
    if (value !== undefined) out[key] = value;
  }
  const version = text(raw.opencodeVersion);
  if (version !== undefined && /^\d+\.\d+\.\d+$/.test(version)) out.opencodeVersion = version;
  for (const key of ["timeoutMs", "maxConcurrency"]) {
    const value = number(raw[key]);
    if (value !== undefined) out[key] = Math.round(value);
  }
  return out;
}
