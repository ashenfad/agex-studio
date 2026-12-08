/**
 * The retention sweep: what the store lets go of on its own once it has
 * sat idle for the `retentionHours` setting.
 *
 * - A delegate's session left idle (not asked, resumed or pinned since
 *   its last run ended), and its own delegates with it. The record of
 *   the job stays, reading `expired`.
 * - A call's fork whose change its session couldn't take (held), or
 *   whose call was lost.
 * - A delegate's or a fork's session whose parent session is gone.
 *
 * Never a session the person made, one pinned, one with a run going,
 * one whose answer waits unread or is being read, or one open in a
 * page of this browser, nor a session above any of those. Each page
 * holds a shared lock for each session it has open (`holdOpen`), so the
 * page that sweeps sees what every page has open, and one page sweeps
 * at a time (`SWEEP_LOCK`). A page opens a delegate's or a call's
 * session only between sweeps, so none is opened after a sweep looked
 * and deleted after.
 */

import { getSettings } from "./settings.js";

/** @typedef {import("@agex-ts/world").Store} Store */

/** Held, shared, by each page for each session it has open. */
export const OPEN_LOCK = "agex-studio:open:";
/** Held by the page that is sweeping. */
export const SWEEP_LOCK = "agex-studio:sweep";
/** How often an open studio sweeps, after once when it opens. */
export const SWEEP_EVERY = 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

/** This browser's Web Locks, if it has them. @returns {LockManager | undefined} */
const browserLocks = () => globalThis.navigator?.locks;

/** A session held open: `ready` settles once every page can see it,
 *  and `release` lets go.
 *  @typedef {{ ready: Promise<void>, release: () => void }} Hold */

/**
 * Hold session `name` open, in every page's sight, until released. A
 * delegate's or a call's session (a dotted name, which a sweep may
 * delete) is taken under the sweep lock, shared: `ready` waits for a
 * sweep running to end, and no sweep starts until it is held. Without
 * Web Locks, nothing is held.
 *
 * @param {string} name
 * @param {LockManager | undefined} [locks]
 * @returns {Hold}
 */
export function holdOpen(name, locks = browserLocks()) {
    if (locks === undefined) return { ready: Promise.resolve(), release: () => {} };
    /** @type {() => void} */
    let release = () => {};
    /** @type {Promise<void>} */
    const done = new Promise((resolve) => {
        release = () => resolve();
    });
    /** @returns {Promise<void>} once the open lock is held */
    const take = () =>
        new Promise((resolve) => {
            locks
                .request(OPEN_LOCK + name, { mode: "shared" }, () => {
                    resolve();
                    return done;
                })
                .catch(() => resolve());
        });
    const ready = name.includes(".")
        ? locks.request(SWEEP_LOCK, { mode: "shared" }, take).then(
              () => {},
              () => {},
          )
        : take();
    return { ready, release };
}

/**
 * The sessions open in some page now: `mine`, those this page has open,
 * and those any page holds open (`holdOpen`) or is about to.
 *
 * @param {Iterable<string>} mine
 * @param {LockManager | undefined} [locks]
 * @returns {Promise<Set<string>>}
 */
export async function openAnywhere(mine, locks = browserLocks()) {
    const open = new Set(mine);
    if (locks === undefined) return open;
    const { held = [], pending = [] } = await locks.query();
    for (const lock of [...held, ...pending]) {
        if (lock.name?.startsWith(OPEN_LOCK)) open.add(lock.name.slice(OPEN_LOCK.length));
    }
    return open;
}

/**
 * Sweep `store` of what has sat idle `idle` milliseconds (see this
 * module's head), sparing every session in `open` and the sessions
 * above each; the names deleted, sorted. Their commits stay until the
 * store is next collected (`store.clean()`).
 *
 * @param {Store} store
 * @param {{ idle: number, open: Iterable<string>, now?: () => number }} opts
 * @returns {Promise<string[]>}
 */
export async function sweepStore(store, { idle, open, now }) {
    // sorted, so a session comes before the sessions below it
    const names = await store.sessions();
    const exists = new Set(names);
    const below = (/** @type {string} */ name, /** @type {string} */ other) => other.startsWith(`${name}.`);
    // only a session with sessions below it has delegates or forks to sweep
    const parents = names.filter((name) => names.some((other) => below(name, other)));
    /** @type {Map<string, import("@agex-ts/world").CallTable>} */
    const tables = new Map();
    try {
        for (const name of parents) tables.set(name, store.calls(name, now === undefined ? {} : { now }));
        const kept = new Set(open);
        for (const [parent, table] of tables) {
            for (const [name, child] of await table.children()) if (child.pinned && !child.expired) kept.add(name);
            // a delegate whose answer waits unread: its work is still to be looked at
            const child = new Map((await table.calls()).map((row) => [row.id, row.child]));
            const inbox = store.inbox(parent);
            try {
                for (const note of await inbox.pending()) {
                    const name = note.call === null ? null : child.get(note.call);
                    if (name) kept.add(name);
                }
            } finally {
                inbox.close();
            }
        }
        // a session kept keeps every session above it: deleting one takes those below
        const spared = (/** @type {string} */ name) => kept.has(name) || [...kept].some((k) => below(name, k));
        const spare = names.filter(spared);

        /** @type {Set<string>} */
        const gone = new Set();
        for (const name of parents) {
            // swept with a session above it, below
            if ([...gone].some((g) => g === name || below(g, name))) continue;
            const table = /** @type {import("@agex-ts/world").CallTable} */ (tables.get(name));
            for (const swept of await table.sweep({ idle, spare })) gone.add(swept);
        }

        // what's below a session swept, or whose parent is gone, goes too
        /** @type {string[]} */
        const orphans = [];
        for (const name of names) {
            const dot = name.lastIndexOf(".");
            if (dot < 0 || gone.has(name) || spared(name)) continue;
            const parent = name.slice(0, dot);
            if (gone.has(parent) || !exists.has(parent)) {
                orphans.push(name);
                gone.add(name);
            }
        }
        const left = [];
        for (const name of orphans) if (await store.exists(name)) left.push(name);
        if (left.length > 0) await store.delete(left);
        return [...gone].sort();
    } finally {
        for (const table of tables.values()) table.close();
    }
}

/**
 * The studio's retention sweep: once soon after the page opens, then
 * every `SWEEP_EVERY`, in one page at a time, while the
 * `retentionHours` setting is above 0. A sweep that deleted anything
 * calls `swept`, for a collection of the store to take what they kept.
 */
export class RetentionSweeper {
    /** @type {ReturnType<typeof setInterval> | null} */
    #timer = null;
    #store;
    #open;
    #hours;
    #locks;
    #swept;

    /**
     * @param {{
     *   store: () => Promise<Store>,
     *   open: () => Iterable<string>,
     *   hours?: () => number,
     *   locks?: LockManager,
     *   swept?: () => void,
     * }} options `open`: the sessions this page has open; `hours`: how
     *   long a session sits idle before it goes, 0 never; `swept`: told
     *   after a sweep that deleted something
     */
    constructor({ store, open, hours = () => getSettings().retentionHours, locks = browserLocks(), swept = () => {} }) {
        this.#store = store;
        this.#open = open;
        this.#hours = hours;
        this.#locks = locks;
        this.#swept = swept;
    }

    /** Sweep now, then every `SWEEP_EVERY`; again does nothing. */
    start() {
        if (this.#timer !== null) return;
        this.#timer = setInterval(() => void this.#runQuietly(), SWEEP_EVERY);
        void this.#runQuietly();
    }

    stop() {
        if (this.#timer !== null) clearInterval(this.#timer);
        this.#timer = null;
    }

    /** Sweep once, unless the setting is 0 or another page is sweeping;
     *  the names deleted. */
    async run() {
        const hours = this.#hours();
        if (!(hours > 0)) return [];
        const locks = this.#locks;
        const sweep = async () => {
            const open = await openAnywhere(this.#open(), locks);
            return sweepStore(await this.#store(), { idle: hours * HOUR, open });
        };
        /** @type {string[]} */
        const gone = locks === undefined ? await sweep() : await locks.request(SWEEP_LOCK, { ifAvailable: true }, (lock) => (lock === null ? [] : sweep()));
        if (gone.length > 0) this.#swept();
        return gone;
    }

    async #runQuietly() {
        try {
            await this.run();
        } catch (e) {
            console.warn("the retention sweep failed; the next one tries again:", e);
        }
    }
}
