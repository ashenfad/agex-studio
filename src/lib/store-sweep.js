import { Debouncer } from "./debounce.js";
import { TURN_LOCK } from "./gate.js";

/** How long after the last ask a sweep runs. */
export const SWEEP_DELAY = 60_000;

/** The longest a sweep waits while asks keep coming. */
const SWEEP_MAX_WAIT = 10 * 60_000;

/**
 * How long after a sweep it sweeps again: past the hour a sweep keeps
 * what went, by kvgit's default `minAge`.
 */
export const SWEEP_AGAIN = 61 * 60_000;

/** How long a sweep that found something running waits to look again. */
export const IDLE_RETRY = 15_000;

/**
 * Whether no page or worker of this browser holds a session's turn lock:
 * no turn or fold runs, and no sync is taking in what it pulled. Without
 * Web Locks, or when they can't be read, true.
 *
 * @param {{ query(): Promise<{ held?: { name?: string }[] }> } | undefined} [locks]
 */
export async function noTurnsRunning(locks = globalThis.navigator?.locks) {
    if (locks === undefined) return true;
    try {
        const { held = [] } = await locks.query();
        return !held.some((lock) => lock.name?.startsWith(TURN_LOCK));
    } catch {
        return true;
    }
}

/**
 * Sweeps of the store (kvgit's `gc`), asked for when something went
 * from it (a session deleted, a database's older epochs, a deleted
 * database): one a while after the last ask rather than one per ask,
 * since a sweep reads every commit in the store and every commit waits
 * while it runs. So a sweep due starts only while `idle` says nothing
 * is running that would commit, looking again every `retry` until then.
 * What was written less than an hour before stays at a sweep (undo's
 * redo still reaches it), so each one asked for is followed by one more
 * an hour on, which takes what that one kept. A page closed first
 * leaves it for a later sweep.
 */
export class Sweeper {
    #asks = new Debouncer(SWEEP_MAX_WAIT);
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #again;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #waiting;

    /**
     * @param {() => Promise<unknown>} sweep
     * @param {{ delay?: number, again?: number, idle?: () => boolean | Promise<boolean>, retry?: number }} [timing]
     *   `idle`: whether a sweep may start now (always, by default)
     */
    constructor(sweep, { delay = SWEEP_DELAY, again = SWEEP_AGAIN, idle = () => true, retry = IDLE_RETRY } = {}) {
        this.sweep = sweep;
        this.delay = delay;
        this.again = again;
        this.idle = idle;
        this.retry = retry;
    }

    /** Sweep a while from now, and again an hour after. */
    request() {
        this.#asks.schedule("sweep", this.delay, () => {
            this.#run();
            clearTimeout(this.#again);
            this.#again = setTimeout(() => this.#run(), this.again);
        });
    }

    /** Sweep once nothing is running: at once when `idle` says so then. */
    #run() {
        clearTimeout(this.#waiting);
        this.#waiting = undefined;
        const decide = (/** @type {boolean} */ idle) => {
            if (idle) void this.sweep().catch((e) => console.warn("sweeping the store failed:", e));
            else this.#waiting = setTimeout(() => this.#run(), this.retry);
        };
        const idle = this.idle();
        if (typeof idle === "boolean") decide(idle);
        else idle.then(decide, (e) => console.warn("sweeping the store failed:", e));
    }

    /** Drop the sweeps asked for. */
    clear() {
        this.#asks.clear();
        clearTimeout(this.#again);
        clearTimeout(this.#waiting);
        this.#waiting = undefined;
    }
}
