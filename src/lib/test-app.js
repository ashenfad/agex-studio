/**
 * The `test_app` tool: the agent checks its app by acting on it, in a
 * hidden test iframe built from the files under `app/` now, or (`live`)
 * in the preview the person is looking at.
 *
 * A screenshot comes back as an image in the same result, so a model
 * that sees images looks at it on its next call.
 */

import { readApp } from "./app-files.js";
import { appDbs } from "./app-db-clients.js";
import { NEEDS_PATH, parseNeeds } from "./app-needs.js";
import { read as readAppStorage } from "./app-storage.js";
import { appAgent } from "./app-tasks.svelte.js";
import { actOnPreview } from "./live-app.js";
import { HIDDEN_NOTE, watchHidden } from "./page-hidden.js";
import { withCaptures } from "./test-app-captures.js";
import { testApp } from "./test-app-run.js";
import { listOf, notLive, testAppSpec } from "./test-app-spec.js";
import { liveVariables } from "./variables.js";

/**
 * The tool, over `session`: a chat session, or a delegate's workspace
 * (`ws`, and `name` the session whose app storage seeds the test). A
 * delegate's `live` is refused: the preview shows another session's
 * app.
 *
 * @param {{ ws: import("@agex-ts/world").Workspace | null, name: string, delegate?: boolean }} session
 * @returns {import("@agex-ts/world").Tool}
 */
export function testAppTool(session) {
    return {
        ...testAppSpec(),
        async call(args, opts = {}) {
            // a page hidden at any point makes the test's timing suspect: said with the result
            const wasHidden = watchHidden();
            const signal = opts.signal ?? null;
            if (!session.ws) return { text: "the session isn't open", images: [], isError: true };
            const out = await withCaptures(session.ws, args, () => runTest(session, args, signal), signal);
            return wasHidden() ? { ...out, text: `${out.text}\n${HIDDEN_NOTE}` } : out;
        },
    };
}

/**
 * Run a call's actions, in a test iframe or (`live`) the preview, and
 * say what came of them.
 *
 * @param {{ ws: import("@agex-ts/world").Workspace | null, name: string, delegate?: boolean }} session
 * A `signal` that aborts stops the test, its page going at once, and
 * the call throws the signal's reason.
 *
 * @param {Record<string, unknown>} args
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<import("@agex-ts/world").ToolOutput>}
 */
async function runTest(session, args, signal = null) {
    const ws = session.ws;
    if (args.live === true) {
        const refused = notLive(args);
        if (refused !== null) return { text: refused, images: [], isError: true };
        if (session.delegate) {
            return { text: "live: true acts on the preview the person is looking at, which shows the session that asked you, not your app: test without live", images: [], isError: true };
        }
        return actOnPreview(session.name, listOf(args.actions), signal);
    }
    const app = await readApp(ws);
    /** Who the app is, for asking: in a hidden test, nobody is asked. */
    const asker = async () => {
        const { studio } = await import("./studio.svelte.js");
        const ask = (studio.sessions.find((x) => x.name === session.name)?.source ?? null) !== null;
        return { ask, appKey: studio.appKey(session.name), needs: parseNeeds(app.files[NEEDS_PATH] ?? null).needs, prompt: false };
    };
    /** The test's copy of the database, made on the app's first agex.db call. @type {Promise<import("@agex-ts/kvsql/client").DatabaseClient> | null} */
    let testDb = null;
    try {
        return await testApp(args, app, {
            appStorageSeed: args.fresh === true ? {} : readAppStorage(session.name),
            // a delegate's are its top session's
            variables: () => liveVariables(session.name),
            cacheHandler: (key) => ws.cache.get(key),
            // the app's agent tasks run for real, on its session's meter; an
            // app from elsewhere runs only once the person allowed it in the preview
            taskHandler: async (call, opts) => appAgent.call(session.name, /** @type {any} */ (call), { ...(await asker()), ...opts }),
            // and its own agent's model calls, likewise
            modelHandler: async (call, opts) => appAgent.model(session.name, call, { ...(await asker()), ...opts }),
            // its requests with a secret use the keys typed at the
            // preview; one with none fails rather than asks
            grantFor: async (need) => (await import("./app-needs-ask.svelte.js")).needsAsk.keyFor(session.name, need),
            dbHandler: () => (testDb ??= appDbs.testDb(session.name, { empty: args.fresh === true })),
            signal,
        });
    } finally {
        // gone with the test: deleting removes its file
        void testDb?.then((db) => db.delete()).catch((e) => console.warn("agex.db: deleting a test's copy failed:", e));
    }
}
