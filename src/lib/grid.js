/**
 * Screenshot grids: the frames a `test_app` or `browser` call took under one grid
 * name, tiled into one captioned image, so checking a video's scenes
 * (or an app's states) costs the model one image rather than one per
 * frame.
 */

import { bytesToBase64 } from "./bytes.js";

/** @typedef {{ data: string, label: string, format?: "jpeg" | "png" }} GridFrame */

/** @param {Pick<GridFrame, "data" | "format">} frame */
async function decode({ data, format = "png" }) {
    return createImageBitmap(await (await fetch(`data:image/${format};base64,${data}`)).blob());
}

/** The most frames one grid holds. */
export const GRID_MAX = 12;
/** The widest a grid image gets: past this, providers scale it down. */
const MAX_WIDTH = 1600;
/** The widest one frame gets in a grid. */
const CELL = 640;
/** The band under each frame its label is written in. */
const CAPTION = 34;
const GAP = 8;

/**
 * Where each frame goes: columns by count (1, 2 up to 4 frames, 3 up to
 * 9, else 4), every frame scaled by one factor, the one that fits the
 * widest to a column (and never up), so frames keep their sizes against
 * each other: a phone beside a desktop is the narrower. Rows are as tall
 * as their tallest frame, with a caption band under each, as wide as
 * its column.
 *
 * @param {readonly { width: number, height: number }[]} sizes
 * @returns {{ width: number, height: number, cells: { x: number, y: number, width: number, height: number, captionY: number, captionWidth: number }[] }}
 */
export function gridLayout(sizes) {
    const n = sizes.length;
    const columns = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
    const room = Math.min(CELL, Math.floor((MAX_WIDTH - GAP * (columns + 1)) / columns));
    const widest = Math.max(1, ...sizes.map((s) => s.width));
    const scale = Math.min(1, room / widest);
    const cell = Math.max(1, Math.round(widest * scale));
    const scaled = sizes.map((s) => ({
        width: Math.max(1, Math.round(s.width * scale)),
        height: Math.max(1, Math.round(s.height * scale)),
    }));
    /** @type {{ x: number, y: number, width: number, height: number, captionY: number, captionWidth: number }[]} */
    const cells = [];
    let y = GAP;
    for (let row = 0; row * columns < n; row++) {
        const inRow = scaled.slice(row * columns, row * columns + columns);
        const tallest = Math.max(...inRow.map((s) => s.height));
        inRow.forEach((s, i) => {
            cells.push({ x: GAP + i * (cell + GAP), y, width: s.width, height: s.height, captionY: y + tallest, captionWidth: cell });
        });
        y += tallest + CAPTION + GAP;
    }
    return { width: GAP + columns * (cell + GAP), height: y, cells };
}

/**
 * The frames tiled into one image, each with its label under it; base64,
 * no data-URL prefix (as screenshots come). Needs a browser: it decodes
 * and draws with `createImageBitmap` and an `OffscreenCanvas`.
 *
 * @param {readonly GridFrame[]} frames base64 PNGs or JPEGs
 * @param {"png" | "jpeg"} [format]
 * @returns {Promise<string>}
 */
export async function tileGrid(frames, format = "png") {
    const bitmaps = await Promise.all(frames.map(decode));
    const layout = gridLayout(bitmaps.map((b) => ({ width: b.width, height: b.height })));
    const canvas = new OffscreenCanvas(layout.width, layout.height);
    const g = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext("2d"));
    g.fillStyle = "#16161d";
    g.fillRect(0, 0, layout.width, layout.height);
    g.font = "600 18px system-ui, sans-serif";
    g.textBaseline = "middle";
    layout.cells.forEach((cell, i) => {
        const bitmap = /** @type {ImageBitmap} */ (bitmaps[i]);
        g.drawImage(bitmap, cell.x, cell.y, cell.width, cell.height);
        bitmap.close();
        const label = `${i + 1}${frames[i]?.label ? `  ${frames[i]?.label}` : ""}`;
        g.fillStyle = "#e8e8ee";
        g.fillText(fit(g, label, cell.captionWidth - 8), cell.x + 4, cell.captionY + CAPTION / 2);
    });
    const blob = await canvas.convertToBlob({ type: `image/${format}`, quality: 0.8 });
    if (blob.type !== `image/${format}`) throw new Error(`could not encode a ${format} grid`);
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

/** `text` cut to fit `width` in the canvas's font, with an ellipsis.
 *  @param {OffscreenCanvasRenderingContext2D} g @param {string} text @param {number} width */
function fit(g, text, width) {
    if (g.measureText(text).width <= width) return text;
    let cut = text;
    while (cut.length > 1 && g.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
    return `${cut}…`;
}
