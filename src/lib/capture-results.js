/** Tool output for test_app and browser, rendered on the Studio page
 * or in a disposable Chromium context on the Hub. */
import { errorText } from "./errors.js";
import { GRID_MAX, tileGrid } from "./grid.js";
import { compactImage } from "./image-compact.js";

/** What the model reads of a value: JSON, cut at `max` characters. */
const shown = (/** @type {unknown} */ value, max = 4000) => {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text === undefined ? String(value) : text.length > max ? `${text.slice(0, max)}… (${text.length} chars)` : text;
};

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
 * @param {{ gridFormat?: "png" | "jpeg", tile?: typeof tileGrid, compact?: (image: ToolImage) => Promise<ToolImage> }} [opts]
 * @returns {Promise<import("./capture-files.js").TestOutput>}
 */
export async function formatResults(results, { tile = tileGrid, compact = compactShot, gridFormat = "png" } = {}) {
    /** @type {string[]} */
    const lines = [];
    /** @type {ToolImage[]} */
    const images = [];
    /** Whether each image is kept as it came. @type {boolean[]} */
    const settled = [];
    /** The grids' frames, by name, in the order each grid began. */
    /** @type {Map<string | symbol, { name: string, frames: import("./grid.js").GridFrame[], save?: number, second?: boolean }>} */
    const grids = new Map();
    /** Original images, before the model's copy is compacted. @type {import("./capture-files.js").Capture[]} */
    const captures = [];
    let captureFailed = false;
    let softFailed = 0;
    for (const r of results) {
        // Browser steps already describe themselves, except the pictures.
        if (typeof r === "string") {
            lines.push(r);
            continue;
        }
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
                frames.push({ data: r.data, label, ...(r.format === "jpeg" && { format: "jpeg" }) });
                lines.push(`${r.step ?? "screenshot"}: grid ${r.grid}, frame ${frames.length}${label ? ` (${label})` : ""}`);
            } else {
                lines.push(`${r.step ?? "screenshot"}: grid ${r.grid} is full (${GRID_MAX} frames): this one${label ? ` (${label})` : ""} is left out`);
            }
        } else if (r?.type === "screenshot") {
            const format = r.format === "jpeg" || r.format === "webp" || r.format === "png" ? r.format : null;
            images.push({ data: r.data, format: format ?? "png" });
            if (r.save !== undefined && (format === "png" || format === "jpeg")) captures.push({ index: r.save, data: r.data });
            settled.push(format === "jpeg" || (format !== null && r.save === undefined));
            lines.push(r.step ? `${r.step}: image ${images.length}` : `screenshot ${images.length}: attached`);
        } else {
            lines.push(shown(r));
        }
    }
    for (const { name, frames, save, second } of grids.values()) {
        const labels = frames.map((f, i) => `${i + 1} ${f.label}`.trim()).join(" · ");
        try {
            const data = await tile(frames, gridFormat);
            if (save !== undefined) captures.push({ index: save, data, second });
            images.push({ data, format: gridFormat });
            settled.push(gridFormat === "jpeg");
            lines.push(`grid ${name}: ${frames.length} frame${frames.length === 1 ? "" : "s"} (${labels}), attached as image ${images.length}`);
        } catch (e) {
            // A browser grid may contain a dozen full tab screenshots.
            // Never flood the session with them on a rendering failure.
            if (gridFormat === "jpeg") {
                captureFailed = true;
                lines.push(`grid ${name}: couldn't be tiled (${errorText(e)})`);
                continue;
            }
            if (save !== undefined) captureFailed = true;
            // a grid that couldn't be drawn still shows its frames, one by one
            for (const f of frames) {
                images.push({ data: f.data, format: f.format ?? "png" });
                settled.push(f.format === "jpeg");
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
