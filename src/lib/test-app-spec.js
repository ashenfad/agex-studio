/**
 * What `test_app` is to the model, in local Studio (`test-app.js`) and on
 * the Hub (`headless/browser/test-app.mjs`), which run the same test
 * (`test-app-run.js`) on pages of their own.
 */

import { DEFAULT_FPS, FRAME_LIMIT, MAX_FPS } from "./recording.js";
import { GRID_MAX } from "./grid.js";
import { STAND_INS_MAX } from "./stand-ins.js";

/** How long the first action waits for the app's page to finish
 *  loading (its document's `load`: module scripts with their static
 *  imports, images, styles). A cold esm.sh import takes seconds, so
 *  this is generous; past it the actions run anyway, with a note. */
export const LOAD_TIMEOUT_MS = 30_000;

/** Why a `live` call with stand-ins is refused. */
const NO_STAND_INS = "standIns are for a hidden test: live acts on the preview the person is looking at, with its real services; test without live";
/** And one with setup steps. */
const NO_SETUP = "setup is for a hidden test, which starts a page of its own: put its steps in actions, or test without live";

/** What a call gives as a list, or none. @param {unknown} given @returns {any[]} */
export const listOf = (given) => Array.isArray(given) ? given : [];

/** Why a `live` call can't run as asked, or null. @param {Record<string, unknown>} args */
export const notLive = ({ standIns, setup }) => listOf(standIns).length > 0 ? NO_STAND_INS : listOf(setup).length > 0 ? NO_SETUP : null;

/**
 * What the model reads of the tool. On the Hub there's no page to hide, and
 * the preview and the person's app storage are on their devices.
 *
 * @param {{ hub?: boolean }} [opts]
 */
const testAppDescription = ({ hub = false } = {}) => `Check the app under /workspace/app by acting on it in a browser.

By default it runs in a fresh hidden iframe built from the app's files as they are now (${hub ? "its storage empty" : "its storage seeded from the person's, writes discarded"}; agex.db is a copy of the person's database as it is now, kept across the test's reloads and discarded after: the person's is never written). Before the first action it waits for the page to load (its scripts and their imports, which can take seconds from esm.sh), then for the app to settle; if it still hasn't loaded after ${LOAD_TIMEOUT_MS / 1000}s, the actions run anyway and the result says so. With live: true it acts on the preview the person ${hub ? "has open instead, on the device they used last" : "is looking at instead"}, with the person's own storage and agex.db: what it writes there stays.${hub ? " Use it to see what they see, as when they report a problem. It shows the app as it was before this turn: your changes reach it once the turn ends. It needs the app open on a connected device, and a turn the person started." : ""}

actions: a list of plain objects, run in order:
- {click: "#sel"} · {type: "#sel", value: "text"} · {select: "#sel", value: "an option's value"}: each waits up to 1s for its target to appear (timeout: ms to change that). A target that never appears, or is disabled, ends the call with an error. A click is real pointer and mouse events at the element's center, so SVG elements take it too
- {waitFor: "#sel"}: wait until the selector matches · {waitUntil: "expr"}: wait until a JS expression is true (a throw counts as not yet). Up to 5s (timeout: ms); running out ends the call with an error. After an eval or a click that changes state, wait for what it renders before reading or clicking it, rather than guessing a {wait: ms}
- {wait: 500}: sleep, in ms
- {read: "#sel"} or {read: "#sel", prop: "value"}: innerText (the text as shown), or a property (prop: "textContent" for the raw text)
- {eval: "expr", label: "name"}: a JS expression in the app's page; a Promise is awaited, up to 30s (timeout: ms, 60000 at most): await slow work rather than starting it and polling for its end. The optional label names it in the result in place of its code
- {assert: "expr", message: "..."}: a failing assertion ends the call with an error. With soft: true a failure is reported and the actions go on; the call then ends as an error saying how many soft asserts failed
- {screenshot: true} or {screenshot: "#sel"}: an image of the page (or of that element), attached to this result
- {screenshot: true | "#sel", grid: "name", label: "1.5s title"}: held, and every frame of a grid comes back tiled into ONE captioned image at the end (also when an action fails); up to ${GRID_MAX} frames a grid. Use it to check several states (scenes, steps) for the cost of one image
- {startRecording: true | "#sel", fps: ${DEFAULT_FPS}}: sample during the following actions (also live), through {endRecording: true} or the end of the call. One recording in actions, up to ${FRAME_LIMIT} frames in timestamped grids, ${DEFAULT_FPS} fps by default (1–${MAX_FPS}, best effort). End before reload
- Omit path for your own checks. To share, add path: "shots/demo.jpg" to screenshot, once per grid, or to startRecording. Link the saved /workspace files (demo-2.jpg for a second grid). Prefer compressed JPEG (.jpg or .jpeg). Use .png for lossless detail or transparency
- {viewport: "mobile" | "tablet" | "desktop" | {width, height}}: resize (not live)
- {reload: true}: reload the page (rebuilt from the same files), keeping what this test wrote to localStorage, sessionStorage and agex.db, and wait for it to load again: checks what survives a reload. The person's storage and database are never written (not live)

setup: actions that bring the app to where the test starts (a map loaded, a level reached), run before the others on the same fresh page. Of these the result gives only what went wrong. When you test one place in the app again and again, put the way there in setup, word for word the same each time, and only what you look at or change in actions.${hub ? " While you work, a page is then set up ahead for your next call, again when you change the app, so that call starts there at once." : ""}
An action that fails ends the call with an error, after the results that came before it; an eval that throws is reported and the actions go on.
viewport sets the hidden iframe's starting size (default 800x600); fresh: true starts it with ${hub ? "" : "empty storage and "}an empty agex.db.
standIns: canned responses for the services the app calls, so a test needs no key and doesn't reach the services they stand in for (not live). Up to ${STAND_INS_MAX}, each {url: "https://api.example.com/v1/items", method?: "GET", status?: 200, headers?: {...}, json?: any value | body?: "text"}; it answers that method (any, without one) to that origin and path, whatever the query. A request with a secret (agex.fetch with \${NAME} in its header) is checked as for real, then answered by its stand-in and never sent; one no stand-in matches is refused. A request without one (fetch, in the page or a worker, or agex.fetch) is answered by its stand-in in place of the network; one no stand-in matches goes out for real, so give a stand-in to every request the test shouldn't send. Each shows in the console output as [stand-in], with the headers that named a secret.
The result lists the app's console output, then each action's result. The app's own timers keep running between actions, so compare time-driven values with a tolerance, or give the app a hook to pause or step it.${hub ? "" : " While the studio's tab is in the background, the browser pauses animation frames and slows timers: the result says so when that happened."}`;

/** The words of a test_app action, in the order the summary of an
 *  action holding more than one names them. */
const ACTION_VERBS = ["goto", "click", "type", "select", "press", "read", "eval", "assert", "screenshot", "startRecording", "endRecording", "waitFor", "waitUntil", "wait", "viewport", "reload"];

/** The most of an action's argument the summary of a test shows. */
const ACTION_ARG = 24;

/**
 * A test as one line for its call-table row: each action's verb and
 * the start of its argument (`click #add, screenshot`).
 *
 * @param {Readonly<Record<string, unknown>>} args
 * @returns {string}
 */
export function actionsSummary(args) {
    const actions = Array.isArray(args.actions) ? args.actions : [];
    const parts = [];
    for (const action of actions) {
        if (action === null || typeof action !== "object" || Array.isArray(action)) {
            parts.push("?");
            continue;
        }
        const verb = ACTION_VERBS.find((v) => v in action) ?? Object.keys(action)[0] ?? "?";
        let arg = action[verb];
        if (Array.isArray(arg) && arg.length > 0) arg = arg[0];
        if (arg === true || arg === null || arg === undefined || typeof arg === "object") {
            parts.push(verb);
            continue;
        }
        let text = String(arg).split(/\s+/).filter(Boolean).join(" ");
        if (text.length > ACTION_ARG) text = `${text.slice(0, ACTION_ARG - 1).trimEnd()}…`;
        parts.push(`${verb} ${text}`);
    }
    const line = parts.join(", ") || "(no actions)";
    return args.live === true ? `live: ${line}` : line;
}

/**
 * The tool, but for its `call`: a row in the call table, and (holding no
 * workspace lock while the test runs, even when saving at the end)
 * one that can run on in the background once the person speaks.
 *
 * @param {{ hub?: boolean }} [opts]
 */
export const testAppSpec = ({ hub = false } = {}) => ({
    name: "test_app",
    description: testAppDescription({ hub }),
    parameters: {
        type: "object",
        properties: {
            actions: { type: "array", items: { type: "object" } },
            setup: { type: "array", items: { type: "object" } },
            live: { type: "boolean" },
            viewport: {
                anyOf: [
                    { type: "string", enum: ["desktop", "tablet", "mobile"] },
                    { type: "object", properties: { width: { type: "number" }, height: { type: "number" } } },
                ],
            },
            fresh: { type: "boolean" },
            standIns: { type: "array", items: { type: "object" } },
        },
    },
    summary: actionsSummary,
    detachable: true,
});
