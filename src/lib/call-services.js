/**
 * The services calls can be made on (`calls.js`), and the one the
 * settings choose.
 */

import { liveService } from "./live-channel.js";
import { nuanceService } from "./nuance-service.js";
import { phonicService } from "./phonic-service.js";

/** @type {import("./calls.js").CallService[]} */
export const SERVICES = [nuanceService, liveService, phonicService];

/** What each one's key is named in a Hub's .env, by id. @type {Record<string, string>} */
export const KEY_NAMES = { phonic: "PHONIC_API_KEY", "gpt-live": "OPENAI_API_KEY", nuance: "NUANCE_API_KEY" };

/**
 * The service the settings choose; the first, for one this studio
 * doesn't know.
 *
 * @param {import("./settings.js").Settings} settings
 */
export function serviceOf(settings) {
    return SERVICES.find((service) => service.id === settings.callService) ?? SERVICES[0];
}
