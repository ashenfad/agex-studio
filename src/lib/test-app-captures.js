/** The workspace end of test_app, shared by local Studio and the Hub.
 * A page (including a remote live preview) returns pixels by action
 * number. Only the original tool call can name a destination. */
import { MAX_FPS } from "./app-recording.js";
import { base64ToBytes } from "./bytes.js";
import { errorText } from "./errors.js";
import { listOf } from "./test-app-spec.js";
import { inWorkspace } from "./ws-paths.js";

/** @typedef {{ index: number, data: string, second?: boolean }} Capture */
/** @typedef {import("@agex-ts/world").ToolOutput & { captures?: Capture[] }} TestOutput */

/** @param {string} path */
const nextPage = (path) => path.slice(0, -4) + "-2.png";

/** Check the whole script before a live action can change the preview.
 * @param {import("@agex-ts/world").Workspace} ws @param {Record<string, unknown>} args */
function destinations(ws, args) {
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
            if (started) throw new Error("only one recording per test_app call");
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
        if (typeof path !== "string" || !/\.png$/i.test(path.trim())) throw new Error("use a .png path for a screenshot or recording");
        if (grid) {
            if (grids.has(grid)) throw new Error("give a grid a path just once");
            grids.add(grid);
        }
        const dest = inWorkspace("test_app", ws.root, path);
        for (const name of startRecording === undefined ? [dest] : [dest, nextPage(dest)]) {
            if (names.has(name)) throw new Error(`duplicate capture path: ${name}`);
            names.add(name);
        }
        paths.set(index, dest);
    }
    return paths;
}

/**
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {Record<string, unknown>} args
 * @param {() => Promise<TestOutput>} run
 * @param {AbortSignal | null} [signal]
 * @returns {Promise<import("@agex-ts/world").ToolOutput>}
 */
export async function withCaptures(ws, args, run, signal) {
    let paths;
    try {
        paths = destinations(ws, args);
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
            if (!data.startsWith("iVBORw0KGgo")) throw new Error("expected a PNG");
            const png = base64ToBytes(data);
            // Only queue the write and commit. A long test holds no workspace lock.
            await ws.files.write(path, png);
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
