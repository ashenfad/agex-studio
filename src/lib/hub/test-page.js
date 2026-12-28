/**
 * The page the Hub's own browser runs `test_app` on
 * (`headless/browser/test-app.mjs`): local Studio's test, with what the
 * app reaches asked of the Hub. The Hub answers this page alone. The
 * app's frame sees `hubCall` too, and is refused.
 */

import { testApp } from "../test-app-run.js";

/** @typedef {{ value?: any, error?: { message: string } | null }} Answer */

const page = /** @type {any} */ (window);
let serial = 0;
/** What each call hears before its answer, by id. @type {Map<number, (event: any) => void>} */
const listening = new Map();
page.hubEvent = (/** @type {number} */ id, /** @type {unknown} */ event) => listening.get(id)?.(event);

/**
 * @param {string} kind @param {unknown} args
 * @param {{ signal?: AbortSignal, onEvent?: (event: any) => void }} [opts]
 */
async function call(kind, args, { signal, onEvent } = {}) {
    signal?.throwIfAborted();
    const id = ++serial;
    const stop = () => void page.hubCall({ id, kind: "cancel" });
    signal?.addEventListener("abort", stop, { once: true });
    if (onEvent) listening.set(id, onEvent);
    try {
        const { value, error } = /** @type {Answer} */ (await page.hubCall({ id, kind, args }));
        if (!error) return value;
        // Its name, and what says how it failed, as the Hub had them.
        const { message, ...rest } = error;
        throw Object.assign(new Error(message), rest);
    } finally {
        listening.delete(id);
        signal?.removeEventListener("abort", stop);
    }
}

const db = /** @type {any} */ (Object.fromEntries(["query", "transaction", "call"].map((op) =>
    [op, (/** @type {unknown[]} */ ...args) => call("db", { op, args })])));

page.testApp = (/** @type {any} */ { args, app, variables }) => testApp(args, app, {
    variables: () => variables,
    // asked for once the page is set up, which can be before the call
    actions: () => call("actions", null),
    cacheHandler: (key) => call("cache", key),
    taskHandler: (spec, { signal }) => call("task", spec, { signal }),
    modelHandler: async (spec, opts) => void await call("model", spec, opts),
    fetchHandler: (request, signal) => call("fetch", request, { signal }),
    dbHandler: async () => db,
});
