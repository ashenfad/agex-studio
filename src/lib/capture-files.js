/** The workspace end of test_app and browser, shared by local Studio and the Hub.
 * A page (including a remote live preview) returns pixels by action
 * number. Only the original tool call can name a destination. */
import { MAX_FPS } from "./recording.js";
import { base64ToBytes } from "./bytes.js";
import { errorText } from "./errors.js";
import { listOf } from "./test-app-spec.js";
import { inWorkspace } from "./ws-paths.js";

/** @typedef {{ index: number, data: string, second?: boolean }} Capture */
/** @typedef {import("@agex-ts/world").ToolOutput & { captures?: Capture[] }} TestOutput */

/** @param {unknown} path */
export const jpegPath = (path) => typeof path === "string" && /\.jpe?g$/i.test(path.trim());

/** @param {string} path */
const nextPage = (path) => path.replace(/(\.[^.]+)$/, "-2$1");

/** Check the whole script before a live action can change the preview.
 * @param {import("@agex-ts/world").Workspace | null | undefined} ws @param {Record<string, unknown>} args @param {string} tool */
function destinations(ws, args, tool) {
    for (const step of listOf(args.setup)) {
        if (step?.startRecording !== undefined || step?.endRecording !== undefined || step?.path !== undefined) {
            throw new Error("put recordings and screenshot paths in actions, not setup");
        }
    }
    /** @type {Map<number, string>} */
    const paths = new Map();
    const names = new Set();
    const grids = new Set();
    let recording = false;
    let started = false;
    for (const [index, step] of listOf(args.actions).entries()) {
        const { startRecording, endRecording, fps, path, screenshot, grid } = step ?? {};
        if (startRecording !== undefined) {
            if (started) throw new Error(`only one recording per ${tool} call`);
            if (startRecording !== true && !(typeof startRecording === "string" && startRecording.trim())) {
                throw new Error("startRecording takes true or a selector");
            }
            if (fps !== undefined && (!Number.isFinite(fps) || fps < 1 || fps > MAX_FPS)) throw new Error(`fps must be between 1 and ${MAX_FPS}`);
            started = recording = true;
        }
        if (endRecording !== undefined) {
            if (endRecording !== true || !recording || startRecording !== undefined) throw new Error("use {endRecording: true} after startRecording");
            recording = false;
        }
        if (recording && step?.reload !== undefined) throw new Error("endRecording before reloading the page");
        if (path === undefined) continue;
        if (screenshot === undefined && startRecording === undefined) throw new Error("put path on screenshot or startRecording");
        const png = tool === "test_app" && typeof path === "string" && /\.png$/i.test(path.trim());
        if (!jpegPath(path) && !png) {
            throw new Error(`use .jpg or .jpeg for a screenshot or recording${tool === "test_app" ? ", or .png for lossless output" : ""}`);
        }
        if (grid) {
            if (grids.has(grid)) throw new Error("give a grid a path just once");
            grids.add(grid);
        }
        if (!ws) throw new Error("the session isn’t open to save a screenshot");
        const dest = inWorkspace(tool, ws.root, path);
        for (const name of startRecording === undefined ? [dest] : [dest, nextPage(dest)]) {
            if (names.has(name)) throw new Error(`duplicate capture path: ${name}`);
            names.add(name);
        }
        paths.set(index, dest);
    }
    return paths;
}

/**
 * @param {import("@agex-ts/world").Workspace | null | undefined} ws
 * @param {Record<string, unknown>} args
 * @param {() => Promise<TestOutput>} run
 * @param {AbortSignal | null} [signal]
 * @param {"test_app" | "browser"} [tool]
 * @returns {Promise<import("@agex-ts/world").ToolOutput>}
 */
export async function withCaptures(ws, args, run, signal, tool = "test_app") {
    let paths;
    try {
        paths = destinations(ws, args, tool);
    } catch (e) {
        return { text: errorText(e), images: [], isError: true };
    }
    const { captures = [], ...out } = await run();
    const attempted = new Set();
    const lines = [out.text];
    let failed = false;
    for (const { index, data, second } of captures) {
        const dest = paths.get(index);
        if (!dest || (second && listOf(args.actions)[index]?.startRecording === undefined)) continue;
        const path = second ? nextPage(dest) : dest;
        if (attempted.has(path)) continue;
        attempted.add(path);
        signal?.throwIfAborted();
        try {
            if (jpegPath(path)) {
                if (!data.startsWith("/9j/")) throw new Error("expected a JPEG");
            } else if (!data.startsWith("iVBORw0KGgo")) throw new Error("expected a PNG");
            const bytes = base64ToBytes(data);
            // Only queue the write and commit. A long test holds no workspace lock.
            await ws.files.write(path, bytes);
            lines.push(`saved ${path}`);
        } catch (e) {
            lines.push(`couldn't save ${path}: ${errorText(e)}`);
            failed = true;
        }
    }
    if (!out.isError) for (const path of paths.values()) {
        if (attempted.has(path)) continue;
        lines.push(`no image saved to ${path}`);
        failed = true;
    }
    return { ...out, text: lines.join("\n"), isError: failed || out.isError };
}
