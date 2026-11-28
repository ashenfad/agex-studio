/**
 * The services calls can be made on (`calls.js`), and the one the
 * settings choose.
 */

import { liveService } from "./live-channel.js";
import { nuanceService } from "./nuance-channel.js";
import { openaiService } from "./openai-channel.js";

/** @type {import("./calls.js").CallService[]} */
export const SERVICES = [nuanceService, liveService, openaiService];

/**
 * The service the settings choose; the first, for one this studio
 * doesn't know.
 *
 * @param {import("./settings.js").Settings} settings
 */
export function serviceOf(settings) {
    return SERVICES.find((service) => service.id === settings.callService) ?? SERVICES[0];
}
