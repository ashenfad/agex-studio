import { openStore } from "../store.js";

// Local to this Studio store, outside every session, bundle and sync branch.
// M2's ReconnectHost still gets a new ID with each new request ledger.
const KEY = "studio/hub-identity";
export const HUB_NAME_LIMIT = 80;

/** @typedef {{ id: string, name: string }} HubIdentity */

/** @param {string} name */
function validName(name) {
    return typeof name === "string" && !!name.trim() && name.length <= HUB_NAME_LIMIT && !/[\x00-\x1f\x7f]/.test(name);
}

/**
 * First use may race another tab's initialization or rename. Publish
 * the ID and its display name together, retrying with the winning ID.
 * Never silently replace a damaged identity and orphan its installations.
 * @param {import("@agex-ts/world").Store} store
 * @param {string} [name]
 * @returns {Promise<HubIdentity>}
 */
export async function storeIdentity(store, name) {
    if (name !== undefined && !validName(name)) throw new Error(`Enter a Hub name of 1 to ${HUB_NAME_LIMIT} characters on one line.`);
    const kv = store.repo.store;
    for (;;) {
        const prior = await kv.get(KEY);
        let id;
        if (prior === null) {
            id = crypto.randomUUID();
        } else {
            const saved = JSON.parse(new TextDecoder().decode(prior));
            if (typeof saved?.id !== "string" || !saved.id.trim() || !validName(saved.name)) {
                throw new Error("Invalid stored Hub identity");
            }
            id = saved.id;
            if (name === undefined || name === saved.name) return { id, name: saved.name };
        }
        const next = { id, name: name?.trim() ?? `Studio ${id.slice(0, 6)}` };
        if (await kv.cas(KEY, new TextEncoder().encode(JSON.stringify(next)), prior)) return next;
    }
}

/** The durable identity for app installations. */
export async function hubIdentity() {
    return storeIdentity(await openStore());
}

/** Change only the local Hub's display name. @param {string} name */
export async function renameHub(name) {
    if (!validName(name)) throw new Error(`Enter a Hub name of 1 to ${HUB_NAME_LIMIT} characters on one line.`);
    return storeIdentity(await openStore(), name);
}
