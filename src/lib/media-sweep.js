/**
 * The media store's sweep: the full images no session needs any more
 * let go. A tool's image kept by reference is a thumbnail in its run
 * record and the full image in the store's media store (`store.media`),
 * outside every session's history; nothing else removes it.
 *
 * A session needs what agex's `mediaInUse` names at its head: the
 * images the model may still be sent (those no fold covers), and those
 * of its last `runs` runs, the reach of an undo that keeps them whole.
 * Every session in the store counts, delegates' included, and so does
 * each commit an undo left behind for redo to check out again. What no
 * one needs, and was put longer ago than the minimum age, goes; past
 * that, a run shows its thumbnails.
 *
 * The sweep reads each session's runs, which in an old session hold
 * their images inline, so it reads nothing while nothing is old enough
 * to go, and keeps what it read by commit: a commit's runs never
 * change.
 */

import { MEDIA_MIN_AGE } from "@agex-ts/world";
import { MEDIA_RUNS, mediaInUse } from "agex-ts";

/** How long after a turn or a fold ends the sweep waits, in ms: a turn
 *  that follows at once goes first. */
export const SWEEP_DELAY = 30_000;

/** The most runs a horizon may keep. */
const RUNS_MAX = 1000;

/**
 * The horizon `value` asks for, as a number of runs: a whole number,
 * at least 1 (an undo of the last turn keeps its images whole), else
 * the default.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function horizonOf(value) {
    const n = typeof value === "number" ? Math.floor(value) : Number.NaN;
    return Number.isFinite(n) && n >= 1 ? Math.min(n, RUNS_MAX) : MEDIA_RUNS;
}

/** @typedef {Map<string, ReadonlySet<string>>} InUseCache what was in use at each commit, by `<commit>:<runs>` */

/**
 * The full images the store's sessions need: what `mediaInUse` names
 * for each session at its head, and at each of `extra` (`<session>@<commit>`,
 * an undo's redo point).
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {{ runs?: number, extra?: Iterable<string>, cache?: InUseCache }} [opts]
 *   `cache` is read and replaced by what this call found, so it holds
 *   only commits in use now.
 * @returns {Promise<Set<string>>}
 * @throws whatever a session's reading throws: nothing can be let go
 *   while what a session needs isn't known
 */
export async function mediaKept(store, { runs = MEDIA_RUNS, extra = [], cache = new Map() } = {}) {
    const keep = new Set();
    /** @type {InUseCache} */
    const found = new Map();
    for (const ref of [...(await store.sessions()), ...extra]) {
        const ws = await store.resolve(ref);
        try {
            const key = `${ws.head}:${runs}`;
            let inUse = found.get(key) ?? cache.get(key);
            if (inUse === undefined) inUse = await mediaInUse(ws, { runs });
            found.set(key, inUse);
            for (const sha256 of inUse) keep.add(sha256);
        } finally {
            await ws.close();
        }
    }
    cache.clear();
    for (const [key, inUse] of found) cache.set(key, inUse);
    return keep;
}

/**
 * Let go of the full images no session needs (`mediaKept`) that were
 * put more than `minAge` seconds ago; how many went. With none that
 * old, it reads no session and lets none go.
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {{ runs?: number, extra?: Iterable<string>, cache?: InUseCache, minAge?: number, now?: () => number }} [opts]
 *   `now` is the clock in seconds, as the store's.
 * @returns {Promise<number>}
 */
export async function sweepMedia(store, { minAge = MEDIA_MIN_AGE, now = () => Date.now() / 1000, ...opts } = {}) {
    const cutoff = now() - minAge;
    let due = false;
    for await (const { at } of store.media.list()) {
        if (at < cutoff) {
            due = true;
            break;
        }
    }
    if (!due) return 0;
    return store.media.sweep(await mediaKept(store, opts), { minAge });
}

/**
 * The sweep, run a while after each turn or fold ends, once nothing in
 * the page is running: `soon` starts the wait again, so a run of turns
 * sweeps once after the last. A sweep that fails lets nothing go, and
 * the next one tries again.
 */
export class MediaSweeper {
    /** @type {ReturnType<typeof setTimeout> | null} */
    #timer = null;
    /** @type {Promise<number | null> | null} */
    #running = null;
    /** @type {InUseCache} */
    #cache = new Map();
    #opts;

    /**
     * @param {{
     *   store: () => Promise<import("@agex-ts/world").Store>,
     *   idle: () => boolean,
     *   runs: () => number,
     *   extra?: () => Iterable<string>,
     *   delay?: number,
     *   minAge?: number,
     *   onError?: (e: unknown) => void,
     * }} opts `idle`: whether nothing in the page is running (a turn, a
     *   fold, a delegate); `extra`: the redo points to keep, as
     *   `<session>@<commit>`.
     */
    constructor(opts) {
        this.#opts = opts;
    }

    /** Sweep after the delay, waiting it out again on each call. */
    soon() {
        if (this.#timer !== null) clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
            this.#timer = null;
            void this.now();
        }, this.#opts.delay ?? SWEEP_DELAY);
    }

    /** Sweep now, unless something is running (then after the delay) or
     *  a sweep is; how many went, or null when it didn't run or failed. */
    now() {
        if (this.#running !== null) return this.#running;
        if (!this.#opts.idle()) {
            this.soon();
            return Promise.resolve(null);
        }
        const { store, runs, extra = () => [], minAge, onError = (e) => console.warn("the media sweep failed:", e) } = this.#opts;
        this.#running = (async () => {
            try {
                return await sweepMedia(await store(), { runs: runs(), extra: [...extra()], cache: this.#cache, ...(minAge !== undefined && { minAge }) });
            } catch (e) {
                onError(e);
                return null;
            } finally {
                this.#running = null;
            }
        })();
        return this.#running;
    }

    /** Stop a sweep that is waiting. */
    stop() {
        if (this.#timer !== null) clearTimeout(this.#timer);
        this.#timer = null;
    }
}
