/**
 * What `test_app` does with `live`: act on the preview the person has open,
 * for an agent on this page (`test-app.js`) or on a Hub (`hub/live-port.js`).
 */

import { liveFrame, runLiveApp } from "./app-control.js";
import { layout } from "./layout.svelte.js";
import { resultOf } from "./test-app-run.js";

/** How long a preview out of sight has to get its size, and then its app
 *  to draw at it. */
const LAYOUT_MS = 2000;
const REDRAW_MS = 300;

const nap = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {HTMLIFrameElement} iframe */
async function laidOut(iframe) {
    if (iframe.clientWidth > 0) return;
    const late = Date.now() + LAYOUT_MS;
    while (iframe.clientWidth === 0 && Date.now() < late) await nap(20);
    await nap(REDRAW_MS);
}

/**
 * Run `actions` on the preview of `name`'s app (`AppHost.name`).
 *
 * @param {string} name @param {object[]} actions @param {AbortSignal | null} [signal]
 * @returns {Promise<import("@agex-ts/world").ToolOutput>}
 */
export async function actOnPreview(name, actions, signal = null) {
    layout.previewUses += 1;
    try {
        let size = "";
        const out = await resultOf(async () => {
            const iframe = await liveFrame(name);
            if (iframe === null) throw new Error("the preview isn't open: the person has to show it for live: true; test without live instead");
            await laidOut(iframe);
            signal?.throwIfAborted();
            size = `The preview is ${iframe.clientWidth}×${iframe.clientHeight}.\n`;
            return runLiveApp({ iframe, actions, signal });
        }, signal, () => actions);
        return { ...out, text: size + out.text };
    } finally {
        layout.previewUses -= 1;
    }
}
