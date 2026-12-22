/**
 * The services calls can be made on (`calls.js`), and which of those a
 * page has a key for the settings choose.
 */

import { liveService } from "./live-channel.js";
import { nuanceService } from "./nuance-service.js";
import { phonicService } from "./phonic-service.js";

/** @type {import("./calls.js").CallService[]} */
export const SERVICES = [nuanceService, liveService, phonicService];

/**
 * A service there is a key for: `setups`, Nuance Live's personas.
 * @typedef {{ id: string, label: string, setups: { name: string, description: string }[] }} Offered
 */

/**
 * Where a page's calls start: on this device (`local-calls.svelte.js`) or
 * a Hub (`hub/hub-calls.svelte.js`).
 *
 * @typedef {object} CallSource
 * @property {readonly Offered[]} services  what it can call with
 * @property {string} why  what keeps a call from starting now, or empty
 * @property {() => Promise<{ id: string, name: string, description: string }[]>} phonicVoices
 */

/** Those this studio knows, named. @param {readonly { id: string, setups?: Offered["setups"] }[]} services @returns {Offered[]} */
export function offered(services) {
    return services.flatMap(({ id, setups = [] }) => {
        const service = SERVICES.find((s) => s.id === id);
        return service ? [{ id, label: service.label, setups }] : [];
    });
}

/** The one the settings choose, or the first.
 *  @param {readonly Offered[]} services @param {import("./settings.js").Settings} settings @returns {Offered | undefined} */
export function chosen(services, settings) {
    return services.find(({ id }) => id === settings.callService) ?? services[0];
}

/** The persona the settings choose of `service`'s, or its first.
 *  @param {Offered | undefined} service @param {import("./settings.js").Settings} settings */
export function setupOf(service, { callSetup }) {
    const setups = service?.setups ?? [];
    return setups.some(({ name }) => name === callSetup) ? callSetup : setups[0]?.name ?? callSetup;
}
