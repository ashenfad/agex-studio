/**
 * How many times a session's schedules can start a model with nobody
 * there: ten, regaining one an hour, and full again once the person
 * writes. The Hub counts its automatic turns in it too.
 *
 * Reserving a start is synchronous, so two asks can never spend one twice.
 */

import { readLocalJson, writeLocalJson } from "./local.js";

/** @typedef {{ left: number, nextAt: number | null }} Count `nextAt`: when one more is earned, in epoch milliseconds. */
/** @typedef {{ left: number, capacity: number, nextAt: number | null }} Budget */

export class Allowance {
    #now;
    #capacity;
    #interval;
    #kept;

    /** @param {{ now?: () => number, capacity?: number, interval?: number, kept?: { read: () => unknown, write: (count: Count) => void } }} [options]
     *  `kept`: where the count is, if not in this object. */
    constructor({ now = Date.now, capacity = 10, interval = 3_600_000, kept = inMemory() } = {}) {
        if (!Number.isSafeInteger(capacity) || capacity < 1 ||
            !Number.isSafeInteger(interval) || interval < 1) {
            throw new RangeError("Expected a positive capacity and interval");
        }
        this.#now = now;
        this.#capacity = capacity;
        this.#interval = interval;
        this.#kept = kept;
    }

    /** The count as of `now`. @param {number} now @returns {Count} */
    #count(now) {
        const kept = /** @type {Partial<Count> | null} */ (this.#kept.read());
        const left = kept?.left;
        if (typeof left !== "number" || !Number.isSafeInteger(left) || left < 0 || left >= this.#capacity) {
            return { left: this.#capacity, nextAt: null };
        }
        // Never further off than one interval, were the clock set back.
        const nextAt = Math.min(Number.isFinite(kept?.nextAt) ? Number(kept?.nextAt) : Infinity, now + this.#interval);
        if (now < nextAt) return { left, nextAt };
        const earned = 1 + Math.floor((now - nextAt) / this.#interval);
        return left + earned >= this.#capacity
            ? { left: this.#capacity, nextAt: null }
            : { left: left + earned, nextAt: nextAt + earned * this.#interval };
    }

    /** Spend one: whether there was one. */
    take() {
        const now = this.#now();
        const { left, nextAt } = this.#count(now);
        if (!left) return false;
        this.#kept.write({ left: left - 1, nextAt: nextAt ?? now + this.#interval });
        return true;
    }

    /** Spend one for a scheduled delegate, or fail its ask. */
    spend() {
        if (!this.take()) {
            throw new Error(`Background start allowance exhausted. It regains one start an hour, up to ${this.#capacity}, and refills when the person writes.`);
        }
    }

    heard() {
        this.#kept.write({ left: this.#capacity, nextAt: null });
    }

    /** @returns {Budget} */
    status() {
        return { capacity: this.#capacity, ...this.#count(this.#now()) };
    }
}

function inMemory() {
    /** @type {Count | null} */
    let count = null;
    return { read: () => count, write: (/** @type {Count} */ next) => { count = next; } };
}

const PREFIX = "agex-studio:starts:";

/** A session's on this device, shared by its tabs. It's outside the
 *  files an agent can change, so an undo doesn't refill it.
 *  @param {string} session */
export function localAllowance(session) {
    /** What the browser wouldn't keep. @type {Count | null} */
    let unkept = null;
    return new Allowance({
        kept: {
            read: () => unkept ?? readLocalJson(PREFIX + session),
            write: (count) => { unkept = writeLocalJson(PREFIX + session, count) ? null : count; },
        },
    });
}

/** @param {string} session */
export function forgetAllowance(session) {
    try {
        localStorage.removeItem(PREFIX + session);
    } catch { /* nothing was kept */ }
}

/** What Schedules says of one partly spent, or null. @param {Budget | undefined} budget */
export function startsLeft(budget) {
    if (!budget || budget.left >= budget.capacity) return null;
    const next = budget.nextAt === null ? "" : `, one more ${new Date(budget.nextAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`;
    return `${budget.left} of ${budget.capacity} automatic starts left${next}.`;
}
