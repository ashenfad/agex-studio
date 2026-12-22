import { listModels } from "../../src/lib/model-catalog.js";

/** @typedef {import("../../src/lib/model-catalog.js").ModelList} ModelList */
/** @typedef {import("../../src/lib/model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {{ until: number, models: CatalogModel[] | null, error?: unknown, asking?: Promise<void> | null }} Entry */

const FRESH_MS = 24 * 60 * 60 * 1000;
/** How long before a list that couldn't be had is asked for again. */
const RETRY_MS = 60_000;
const WAIT_MS = 10_000;

/** Each provider's models, asked for when someone looks and kept a day.
 *  An old list stands in for one that can't be had.
 *  @param {Map<string, ModelList>} lists @param {{ fetch: typeof fetch, now?: () => number }} options
 *  @returns {(id: string) => Promise<CatalogModel[]>} */
export function createCatalog(lists, { fetch, now = Date.now }) {
    /** @type {Map<string, Entry>} */
    const kept = new Map();
    /** @param {Entry} entry @param {ModelList} list */
    async function ask(entry, list) {
        try {
            entry.models = await listModels(list, fetch, AbortSignal.timeout(WAIT_MS));
            entry.until = now() + FRESH_MS;
        } catch (error) {
            entry.error = error;
            entry.until = now() + RETRY_MS;
        } finally {
            entry.asking = null;
        }
    }
    return async id => {
        const list = lists.get(id);
        if (!list) return [];
        if (!kept.has(id)) kept.set(id, { until: -Infinity, models: null });
        const entry = kept.get(id);
        if (now() >= entry.until) await (entry.asking ??= ask(entry, list));
        if (!entry.models) throw entry.error;
        return entry.models;
    };
}
