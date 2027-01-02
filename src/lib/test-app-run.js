/**
 * A `test_app` call, on a page: local Studio's (`test-app.js`), or one
 * the Hub opens for it (`hub/test-page.js`). Each gives what the app may
 * reach.
 */

import { buildAppPage, reseedAppPage } from "./app-html.js";
import { hasApp } from "./app-files.js";
import { runTestApp } from "./app-control.js";
import { errorText } from "./errors.js";
import { GRID_MAX, tileGrid } from "./grid.js";
import { compactImage } from "./image-compact.js";
import { parseStandIns } from "./stand-ins.js";
import { listOf } from "./test-app-spec.js";

/** What the model reads of a value: JSON, cut at `max` characters. */
const shown = (/** @type {unknown} */ value, max = 4000) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text === undefined ? String(value) : text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text;
};

/** @param {string} text */
const failed = (text) => ({ text, images: [], isError: true });

/**
 * What `run`'s results come to, as the model reads them. A failed action
 * ends the call, after what came before it. A `signal` that aborts stops
 * the test, its page going at once, and this throws the signal's reason.
 *
 * @param {() => Promise<any[]>} run
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<import("./test-app-captures.js").TestOutput>}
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

/** @typedef {import("@agex-ts/world").ToolImage} ToolImage */

/**
 * A screenshot as the turn's record keeps it: re-encoded as WebP when
 * it's large and that's much smaller (`compactImage`), else as it came.
 *
 * @param {ToolImage} image
 * @param {{ reencode?: import("./image-compact.js").Reencode }} [opts]
 * @returns {Promise<ToolImage>}
 */
export async function compactShot(image, opts = {}) {
    const out = await compactImage({ data: image.data, mediaType: `image/${image.format}` }, opts);
    if (out.data === image.data) return image;
    return { data: out.data, format: /** @type {ToolImage["format"]} */ (out.mediaType.slice("image/".length)) };
}

/**
 * The results as the model reads them, screenshots attached as images:
 * each on its own, or a grid's frames tiled into one image at the end
 * (by `tile`; frames past `GRID_MAX` are left out, and said so), each
 * image then as the record keeps it (by `compact`). A screenshot that
 * says its format was encoded by the app's page as the record keeps
 * it, and goes as it came: decoding it here would leave its pixels in
 * the studio's process. Soft asserts that
 * failed are counted at the end, and make the result an error. An eval
 * with a label shows the label in place of its code.
 *
 * @param {any[]} results
 * @param {{ tile?: (frames: { data: string, label: string }[]) => Promise<string>, compact?: (image: ToolImage) => Promise<ToolImage> }} [opts]
 * @returns {Promise<import("./test-app-captures.js").TestOutput>}
 */
export async function formatResults(results, { tile = tileGrid, compact = compactShot } = {}) {
    /** @type {string[]} */
    const lines = [];
    /** @type {ToolImage[]} */
    const images = [];
    /** Whether each image is kept as it came. @type {boolean[]} */
    const settled = [];
    /** The grids' frames, by name, in the order each grid began. */
    /** @type {Map<string | symbol, { name: string, frames: { data: string, label: string }[], save?: number, second?: boolean }>} */
    const grids = new Map();
    /** Original PNGs, before the model's copy is compacted. @type {import("./test-app-captures.js").Capture[]} */
    const captures = [];
    let captureFailed = false;
    let softFailed = 0;
    for (const r of results) {
        const named = r?.type === "eval" && typeof r.label === "string" ? `[${r.label}]` : null;
        if (r?.type === "log") {
            lines.push(`[${r.level}] ${shown(r.message)}`);
        } else if (r?.type === "eval" && r.error) {
            lines.push(`eval ${named ?? shown(r.expr, 200)} threw: ${shown(r.error)}`);
        } else if (r?.type === "eval") {
            lines.push(`eval ${named ?? shown(r.expr, 200)} → ${shown(r.value)}`);
        } else if (r?.type === "assert" && r.soft === true) {
            softFailed += 1;
            lines.push(`soft assert failed: ${shown(r.message)}`);
        } else if (r?.type === "reload") {
            lines.push(String(r.message));
        } else if (r?.type === "read") {
            lines.push(`read ${r.selector} → ${shown(r.value)}`);
        } else if (r?.type === "recording") {
            for (let i = 0; i < r.frames.length; i += GRID_MAX) {
                const name = i === 0 ? "recording" : "recording 2";
                // A named screenshot grid may itself be called "recording".
                grids.set(Symbol(), { name, frames: r.frames.slice(i, i + GRID_MAX), save: r.save, second: i > 0 });
            }
            if (r.truncated) lines.push(`recording truncated at ${r.frames.length} frames`);
            if (r.error) {
                captureFailed = true;
                lines.push(`recording stopped: ${shown(r.error)}`);
            }
        } else if (r?.type === "screenshot" && !(typeof r.data === "string" && r.data !== "")) {
            lines.push(`screenshot failed: ${shown(r.error ?? "no image")}`);
        } else if (r?.type === "screenshot" && typeof r.grid === "string") {
            const grid = grids.get(r.grid) ?? { name: r.grid, frames: [], save: undefined };
            grids.set(r.grid, grid);
            if (r.save !== undefined) grid.save = r.save;
            const { frames } = grid;
            const label = typeof r.label === "string" ? r.label : "";
            if (frames.length < GRID_MAX) {
                frames.push({ data: r.data, label });
                lines.push(`screenshot: grid ${r.grid}, frame ${frames.length}${label ? ` (${label})` : ""}`);
            } else {
                lines.push(`screenshot: grid ${r.grid} is full (${GRID_MAX} frames): this one${label ? ` (${label})` : ""} is left out`);
            }
        } else if (r?.type === "screenshot") {
            const format = r.format === "webp" || r.format === "png" ? r.format : null;
            images.push({ data: r.data, format: format ?? "png" });
            if (r.save !== undefined && format === "png") captures.push({ index: r.save, data: r.data });
            settled.push(format !== null && r.save === undefined);
            lines.push(`screenshot ${images.length}: attached`);
        } else {
            lines.push(shown(r));
        }
    }
    for (const { name, frames, save, second } of grids.values()) {
        const labels = frames.map((f, i) => `${i + 1} ${f.label}`.trim()).join(" · ");
        try {
            const data = await tile(frames);
            if (save !== undefined) captures.push({ index: save, data, second });
            images.push({ data, format: "png" });
            settled.push(false);
            lines.push(`grid ${name}: ${frames.length} frame${frames.length === 1 ? "" : "s"} (${labels}), attached as image ${images.length}`);
        } catch (e) {
            if (save !== undefined) captureFailed = true;
            // a grid that couldn't be drawn still shows its frames, one by one
            for (const f of frames) {
                images.push({ data: f.data, format: "png" });
                settled.push(false);
            }
            lines.push(`grid ${name}: couldn't be tiled (${errorText(e)}): its ${frames.length} frames attached one by one`);
        }
    }
    if (softFailed > 0) {
        lines.push(`${softFailed} soft assert${softFailed === 1 ? "" : "s"} failed`);
    }
    // one at a time: each holds a decoded bitmap and a canvas while it's re-encoded
    /** @type {ToolImage[]} */
    const kept = [];
    for (const [i, image] of images.entries()) kept.push(settled[i] ? image : await compact(image));
    return {
        text: lines.length === 0 ? "(no console output, and no action gave a result)" : lines.join("\n"),
        images: kept,
        isError: softFailed > 0 || captureFailed,
        ...(captures.length && { captures }),
    };
}
