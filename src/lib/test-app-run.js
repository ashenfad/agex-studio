/**
 * A `test_app` call, on a page: local Studio's (`test-app.js`), or one
 * the Hub opens for it (`hub/test-page.js`). Each gives what the app may
 * reach.
 */

import { buildAppPage, reseedAppPage } from "./app-html.js";
import { hasApp } from "./app-files.js";
import { runTestApp } from "./app-control.js";
import { errorText } from "./errors.js";
import { jpegPath } from "./capture-files.js";
import { reencode } from "./image-fit.js";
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
 * @param {AbortSignal | null} signal
 * @param {() => any[]} actions Resolved by the time the test returns, including on a prepared Hub page.
 * @returns {Promise<import("./capture-files.js").TestOutput>}
 */
export async function resultOf(run, signal, actions) {
    // Encode only the workspace copy, before returning to the Hub. The
    // model still gets the usual compact image derived from the PNG.
    async function format(results) {
        const out = await formatResults(results);
        if (!out.captures) return out;
        const steps = actions();
        const captures = [];
        const errors = [];
        for (const capture of out.captures) {
            signal?.throwIfAborted();
            const path = steps[capture.index]?.path;
            if (!jpegPath(path)) {
                captures.push(capture);
                continue;
            }
            try {
                const image = await reencode({ data: capture.data, mediaType: "image/png" }, { jpeg: true, quality: 0.8 });
                if (image.mediaType !== "image/jpeg") throw new Error("the browser couldn't encode JPEG");
                captures.push({ ...capture, data: image.data });
            } catch (e) {
                errors.push(`JPEG export failed for ${path}: ${errorText(e)}`);
            }
        }
        return { ...out, captures, text: [out.text, ...errors].join("\n"), isError: out.isError || errors.length > 0 };
    }
    try {
        return await format(await run());
    } catch (e) {
        // a stopped test ends as stopped, not as a failed one
        if (signal?.aborted) throw e;
        const message = errorText(e);
        const before = /** @type {any} */ (e)?.results;
        if (!Array.isArray(before) || before.length === 0) return failed(message);
        const out = await format(before);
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
    let steps = listOf(args.actions);
    return resultOf(() => runTestApp({
        ...reach,
        appFiles: app.files,
        appBinaries: app.binaries,
        setup: listOf(args.setup),
        actions: actions ? async () => (steps = await actions()) : steps,
        // the page has its session's variables as window.env
        buildAppPage: (/** @type {Record<string, string>} */ files, /** @type {any} */ opts) => buildAppPage(files, { ...opts, variables: variables() }),
        reseedAppPage,
        standIns,
        viewport: /** @type {any} */ (args.viewport) ?? undefined,
    }), reach.signal ?? null, () => steps);
}
