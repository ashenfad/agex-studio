/** One test_app or browser recording. Sample alongside the actions,
 * including waits. Never queue up captures behind a slow one. */
import { GRID_MAX } from "./grid.js";
import { errorText } from "./errors.js";

export const FRAME_LIMIT = 2 * GRID_MAX;
export const DEFAULT_FPS = 4;
export const MAX_FPS = 12;

/** @typedef {(interrupt: (reason: string) => void) => () => void} Watch */

/**
 * @param {() => Promise<Omit<import("./grid.js").GridFrame, "label">>} capture
 * @param {{ fps?: number, path?: string }} action
 * @param {number} index
 * @param {AbortSignal | null} signal
 * @param {Watch} [watch] stop on a change of hands, even between frames
 */
export function record(capture, action, index, signal, watch) {
    const interval = 1000 / (action.fps ?? DEFAULT_FPS);
    const started = performance.now();
    /** @type {import("./grid.js").GridFrame[]} */
    const frames = [];
    const result = { type: "recording", frames, error: "", truncated: false,
        ...(action.path !== undefined && { save: index }) };
    let stopped = false;
    let timer;
    function stop() {
        stopped = true;
        clearTimeout(timer);
    }
    const release = watch?.((reason) => {
        // A screenshot sent before takeover can return after it. Drop it.
        result.error = reason;
        stop();
    });
    signal?.addEventListener("abort", stop, { once: true });
    async function sample() {
        if (stopped || signal?.aborted) return;
        if (frames.length === FRAME_LIMIT) {
            result.truncated = true;
            return;
        }
        try {
            const shot = await capture();
            if (result.error || signal?.aborted) return;
            const elapsed = performance.now() - started;
            frames.push({ ...shot, label: Math.round(elapsed) + "ms" });
            if (stopped) return;
            // Skip missed ticks. Drawing a frame takes time too.
            const next = (Math.floor(elapsed / interval) + 1) * interval;
            timer = setTimeout(() => { pending = sample(); }, Math.ceil(next - elapsed));
        } catch (error) {
            result.error ||= errorText(error);
        }
    }
    // Let the first frame finish before the first interaction.
    let pending = sample();
    return {
        first: pending,
        get failed() { return !!result.error; },
        async finish() {
            stop();
            if (!signal?.aborted) await pending;
            signal?.removeEventListener("abort", stop);
            release?.();
            return result;
        },
    };
}
