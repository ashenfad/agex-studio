import { listModels } from "../../src/lib/model-catalog.js";

const FRESH_MS = 24 * 60 * 60 * 1000;
/** How long before a list that couldn't be had is asked for again. */
const RETRY_MS = 60_000;
const WAIT_MS = 10_000;

/** Each provider's models, asked for when someone looks and kept a day.
 *  An old list stands in for one that can't be had. */
export function createCatalog(lists, { fetch, now = Date.now }) {
    const kept = new Map();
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
