/**
 * A `test_app` call, on a page: local Studio's (`test-app.js`), or one
 * the Hub opens for it (`hub/test-page.js`). Each gives what the app may
 * reach.
 */

import { buildAppPage, reseedAppPage } from "./app-html.js";
import { hasApp } from "./app-files.js";
import { runTestApp } from "./app-control.js";
import { errorText } from "./errors.js";
import { formatResults } from "./capture-results.js";
import { parseStandIns } from "./stand-ins.js";
import { listOf } from "./test-app-spec.js";

/** @param {string} text */
const failed = (text) => ({ text, images: [], isError: true });

/**
 * What `run`'s results come to, as the model reads them. A failed action
 * ends the call, after what came before it. A `signal` that aborts stops
 * the test, its page going at once, and this throws the signal's reason.
 *
 * @param {() => Promise<any[]>} run
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<import("./capture-files.js").TestOutput>}
 */
export async function resultOf(run, signal = null) {
    try {
        return await formatResults(await run());
    } catch (e) {
        // a stopped test ends as stopped, not as a failed one
        if (signal?.aborted) throw e;
        const message = errorText(e);
        const before = /** @type {any} */ (e)?.results;
        if (!Array.isArray(before) || before.length === 0) return failed(message);
        const out = await formatResults(before);
        return { ...out, text: `${out.text}\n${message}`, isError: true };
    }
}

/**
 * Test `app` in a hidden iframe on this page.
 *
 * @param {Record<string, unknown>} args the call's
 * @param {import("./app-files.js").AppFiles} app
 * @param {Pick<Parameters<typeof runTestApp>[0], "appStorageSeed" | "cacheHandler" | "taskHandler" | "modelHandler" | "grantFor" | "fetchHandler" | "dbHandler" | "signal">
 *   & { variables: () => Record<string, string>, actions?: () => Promise<any[]> }} reach what the app is given,
 *   and the call's actions, where they come later than its setup
 */
export async function testApp(args, app, { variables, actions, ...reach }) {
    const { standIns, errors } = parseStandIns(args.standIns);
    if (errors.length > 0) return failed(errors.join("\n"));
    if (!hasApp(app)) return failed("there is no app yet: write /workspace/app/index.html (or app/main.js) first");
    return resultOf(() => runTestApp({
        ...reach,
        appFiles: app.files,
        appBinaries: app.binaries,
        setup: listOf(args.setup),
        actions: actions ?? listOf(args.actions),
        // the page has its session's variables as window.env
        buildAppPage: (/** @type {Record<string, string>} */ files, /** @type {any} */ opts) => buildAppPage(files, { ...opts, variables: variables() }),
        reseedAppPage,
        standIns,
        viewport: /** @type {any} */ (args.viewport) ?? undefined,
    }), reach.signal);
}
