/**
 * Two keyless lanes, one plugin: OpenCode's public gateway and Kilo's free pool.
 *
 * Both are Magpie providers with a keyless sign-in — enable the free login on the
 * provider's row and it works, no account and no key. Switches Magpie shows on
 * that row (boolean, per the plugin API) are read per request; numbers and
 * addresses come from this package's Options in the Plugins page.
 *
 * A module's exports are the plugin functions Magpie loads, so the two lanes are
 * two exports and appear as two providers.
 */
import { kiloLane } from "./kilo.mjs";
import { opencodeLane } from "./opencode.mjs";

export async function OurFreeModelOpencode(input = {}, options = {}) {
  return opencodeLane({ input, options });
}

export async function OurFreeModelKilo(input = {}, options = {}) {
  return kiloLane({ input, options });
}
