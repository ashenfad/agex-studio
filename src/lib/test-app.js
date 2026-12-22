/**
 * The `test_app` tool: the agent checks its app by acting on it, in a
 * hidden test iframe built from the files under `app/` now, or (`live`)
 * in the preview the person is looking at.
 *
 * A screenshot comes back as an image in the same result, so a model
 * that sees images looks at it on its next call.
 */

import { readApp } from "./app-files.js";
import { getLiveIframe, runLiveApp, whenLiveSettled } from "./app-control.js";
import { appDbs } from "./app-db-clients.js";
import { NEEDS_PATH, parseNeeds } from "./app-needs.js";
import { read as readAppStorage } from "./app-storage.js";
import { appAgent } from "./app-tasks.svelte.js";
import { resultOf, testApp } from "./test-app-run.js";
import { testAppSpec } from "./test-app-spec.js";
import { liveVariables } from "./variables.js";

/** The line a result gets when the studio's page was hidden during the call. */
export const HIDDEN_NOTE = "Note: the studio's tab was in the background during this test: animation frames were paused and timers slowed, so timing-based results may be wrong. Keep the studio window at least partly visible while testing.";

/**
 * Watch whether `doc` (the studio's page, which every app frame in it
 * follows) is hidden at any point until the function returned is
 * called, which stops watching and says whether it was. A hidden page
 * gets no animation frames, and its timers are slowed to about one a
 * second, so a test's timing then means little.
 *
 * @param {Document | undefined} [doc]
 * @returns {() => boolean}
 */
export function watchHidden(doc = globalThis.document) {
    if (doc === undefined) return () => false;
    let hidden = false;
    const look = () => {
        if (doc.visibilityState === "hidden") hidden = true;
    };
    look();
    doc.addEventListener("visibilitychange", look);
    return () => {
        look();
        doc.removeEventListener("visibilitychange", look);
        return hidden;
    };
}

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
            const out = await runTest(session, args, opts.signal ?? null);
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
    if (ws === null) return { text: "the session isn't open", images: [], isError: true };
    if (args.live === true) {
        if (Array.isArray(args.standIns) && args.standIns.length > 0) {
            return { text: "standIns are for a hidden test: live acts on the preview the person is looking at, with its real services; test without live", images: [], isError: true };
        }
        if (session.delegate) {
            return { text: "live: true acts on the preview the person is looking at, which shows the session that asked you, not your app: test without live", images: [], isError: true };
        }
        return resultOf(async () => {
            // files just written: the preview rebuilds from them first
            await whenLiveSettled();
            const iframe = getLiveIframe();
            if (iframe === null) throw new Error("the preview isn't open: the person has to show it for live: true; test without live instead");
            return runLiveApp({ iframe, actions: Array.isArray(args.actions) ? args.actions : [], signal });
        }, signal);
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
            // its requests with a secret use the app's grants; one
            // with none fails rather than asks
            grantFor: async (need) => {
                const [{ studio }, { vault }] = await Promise.all([import("./studio.svelte.js"), import("./vault.svelte.js")]);
                return vault.valueFor(studio.appKey(session.name), need);
            },
            dbHandler: () => (testDb ??= appDbs.testDb(session.name, { empty: args.fresh === true })),
            signal,
        });
    } finally {
        // gone with the test: deleting removes its file
        void testDb?.then((db) => db.delete()).catch((e) => console.warn("agex.db: deleting a test's copy failed:", e));
    }
}
