// How one session's agent calls another's app here (the world's
// `ws-service`): the app's committed handlers answer in the Hub's Chromium
// with that session's database, and nothing else of the Hub's. No agent wakes.
// And how it tries a command first (`ws-env run`), on databases of its own.
import { pythonCommands } from "./python/command.mjs";

/**
 * @param {{
 *   store: import("@agex-ts/world").Store,
 *   sessions: () => Promise<string[]>,
 *   profile: ReturnType<typeof import("./agent.mjs").hubProfile>,
 *   apps?: Pick<import("./apps/databases.mjs").HubDatabases, "dbHost" | "testCopy" | "testHost" | "testTools">,
 *   python?: import("./python/program.mjs").Python | null,
 * }} options `sessions` are those whose apps answer, as they are at each
 *    call. `profile` is the asking session's.
 * @returns {Pick<import("@agex-ts/world").ToolOptions, "services" | "environment">}
 */
export function serviceOptions({ store, sessions, profile, apps, python }) {
    const { code, commands: { esbuild }, skills, variables } = profile;
    return { ...(apps && { environment: {
        // The databases are copies. What else its agent has would spend, browse
        // or send for real, so a test run goes without.
        profile({ scope, target, route }) {
            const copy = scope.resource(target, () => apps.testCopy(target, { empty: !scope.copyLive }), db => db.close());
            const hostObjects = { db: apps.testHost(copy) };
            return route ? { code, hostObjects } : { code, hostObjects, commands: { esbuild, ...(python && pythonCommands({ python, db: () => apps.testTools(copy), kept: false })) }, skills, ...(variables && { variables }) };
        },
    } }), services: {
        sessions,
        open(ref) {
            const db = apps?.dbHost(ref.split("@")[0]);
            return store.resolve(ref, { profile: { code, hostObjects: db ? { db } : {} } });
        },
        // Its agent is told only that it failed.
        onCall({ caller, source, route, outcome, error, test }) {
            if (outcome !== "ok" && !test) console.warn(`${caller} called ${route} of ${source}: ${outcome}`, error);
        },
    } };
}
