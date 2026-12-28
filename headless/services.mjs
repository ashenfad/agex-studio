// How one session's agent calls another's app here (the world's
// `ws-service`): the app's committed handlers answer in the Hub's Chromium
// with that session's database, and nothing else of the Hub's. No agent wakes.

/**
 * @param {{
 *   store: import("@agex-ts/world").Store,
 *   sessions: () => Promise<string[]>,
 *   code: import("@agex-ts/world").CodeSettings,
 *   apps?: Pick<import("./apps/databases.mjs").HubDatabases, "dbHost">,
 * }} options `sessions` are those whose apps answer, as they are at each
 *    call. `code` is how their agents' code runs.
 * @returns {{ services: import("@agex-ts/world").ServiceOptions }}
 */
export function serviceOptions({ store, sessions, code, apps }) {
    return { services: {
        sessions,
        open(ref) {
            const db = apps?.dbHost(ref.split("@")[0]);
            return store.resolve(ref, { profile: { code, hostObjects: db ? { db } : {} } });
        },
        // Its agent is told only that it failed.
        onCall({ caller, source, route, outcome, error }) {
            if (outcome !== "ok") console.warn(`${caller} called ${route} of ${source}: ${outcome}`, error);
        },
    } };
}
