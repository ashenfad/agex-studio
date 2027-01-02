/** One test_app recording. Sample alongside the actions, including their
 * waits for the app to settle. Never queue up captures behind a slow one. */
import { sendControl } from "./send-control.js";
import { GRID_MAX } from "./grid.js";
import { errorText } from "./errors.js";

export const FRAME_LIMIT = 2 * GRID_MAX;
export const DEFAULT_FPS = 4;
export const MAX_FPS = 12;

/**
 * @param {HTMLIFrameElement} iframe
 * @param {{ startRecording: true | string, fps?: number, path?: string }} action
 * @param {number} index
 * @param {AbortSignal | null} signal
 */
export function record(iframe, action, index, signal) {
    const interval = 1000 / (action.fps ?? DEFAULT_FPS);
    const started = performance.now();
    /** @type {{data: string, label: string}[]} */
    const frames = [];
    const result = { type: "recording", frames, error: "", truncated: false,
        ...(action.path !== undefined && { save: index }) };
    let stopped = false;
    let timer;
    async function sample() {
        if (stopped || signal?.aborted) return;
        if (frames.length === FRAME_LIMIT) {
            result.truncated = true;
            return;
        }
        try {
            // As for a named grid, keep the PNG until tiling.
            const shot = await sendControl(iframe, { screenshot: action.startRecording, grid: "recording" });
            if (shot?.type !== "screenshot" || !shot.data) throw new Error(shot?.message ?? "no screenshot");
            const elapsed = performance.now() - started;
            frames.push({ data: shot.data, label: Math.round(elapsed) + "ms" });
            if (stopped || signal?.aborted) return;
            // Skip missed ticks. Drawing a frame takes time too.
            const next = (Math.floor(elapsed / interval) + 1) * interval;
            timer = setTimeout(() => { pending = sample(); }, next - elapsed);
        } catch (error) {
            result.error = errorText(error);
        }
    }
    // Let the first frame finish before the first interaction.
    let pending = sample();
    return {
        first: pending,
        async finish() {
            stopped = true;
            clearTimeout(timer);
            if (!signal?.aborted) await pending;
            return result;
        },
    };
}
