/**
 * Working in a tab: the debugger attached, with focus emulation on, for
 * as long as the agent keeps working in it, and detached once it has
 * rested a while.
 *
 * A background tab is hidden, and a hidden tab draws nothing that waits
 * for a frame (many sites draw their results that way) and drops the
 * debugger's mouse events. Focus emulation makes it visible without
 * bringing it to the front. While any tab is attached, Chrome shows its
 * "started debugging this browser" bar, so the extension attaches only
 * while it works, and marks the tab it works in (its title starts with
 * `MARK`). Cancel on that bar stops the agent's work in every tab until
 * the next turn (`stopped`).
 */

import { ProtocolError } from "./protocol.js";
import { inPage } from "./steps.js";

/** What the title of a tab the agent is working in starts with. */
export const MARK = "🤖 ";

/** How long a page may take to give up its mark: one that hangs never does. */
const UNMARK_MS = 1_000;

/** How long a tab stays attached after the agent's last call in it. */
export const REST_MS = 20_000;

/**
 * The tabs worked in: each one's attaching (awaited by every call that
 * comes while it is under way, so two never attach at once) and the
 * timer that rests it.
 *
 * @type {Map<number, { ready: Promise<void>, timer?: ReturnType<typeof setTimeout> }>}
 */
const working = new Map();

/** The tabs the debugger is attached to, or being attached to.
 *  @type {Map<number, Promise<void>>} */
const attached = new Map();
/** Those it stays on while nobody works in them: ones being watched.
 *  @type {Set<number>} */
const kept = new Set();
/** Those in the person's hands, where no step of the agent's goes on.
 *  @type {Set<number>} */
const barred = new Set();

/** Whether the person cancelled the debugger this turn. The worker
 *  stays up while a turn runs (the studio's heartbeat), so memory is
 *  enough. */
let stopped = false;

/**
 * The debugger attached to `tab`, and focus emulation on, if they
 * weren't; and the tab's rest put off.
 *
 * @param {number} tab
 */
export async function work(tab) {
    notBarred(tab);
    if (stopped) {
        throw new ProtocolError(
            "stopped",
            "Chrome's debugging bar was cancelled, which stops the agent's work in every tab (not one tab), until the person lets it go on",
        );
    }
    let entry = working.get(tab);
    if (entry === undefined) {
        const ready = attachOnce(tab);
        entry = { ready };
        working.set(tab, entry);
        ready.catch(() => {
            if (working.get(tab)?.ready === ready) working.delete(tab);
        });
    }
    await entry.ready;
    notBarred(tab);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void rest(tab), REST_MS);
    await mark(tab);
}

/** Keep the agent's steps out of `tab`, those under way too, or let them
 *  in again. @param {number} tab @param {boolean} on */
export function bar(tab, on) {
    if (on) barred.add(tab);
    else barred.delete(tab);
}

/** @param {number} tab */
export const inUse = (tab) => new ProtocolError("in-use", `the person is using tab ${tab} now`);

/** Throws while the person has `tab`. @param {number} tab */
export function notBarred(tab) {
    if (barred.has(tab)) throw inUse(tab);
}

/** @param {number} tab */
function attachOnce(tab) {
    let ready = attached.get(tab);
    if (ready === undefined) {
        ready = attach(tab);
        attached.set(tab, ready);
        ready.catch(() => {
            if (attached.get(tab) === ready) attached.delete(tab);
        });
    }
    return ready;
}

/** The debugger on `tab` until `unkeep`, whether or not the agent works
 *  there, and without its mark. @param {number} tab */
export function keep(tab) {
    kept.add(tab);
    return attachOnce(tab);
}

/** @param {number} tab */
export async function unkeep(tab) {
    if (kept.delete(tab) && !working.has(tab)) await detach(tab);
}

/** @param {number} tab */
async function detach(tab) {
    attached.delete(tab);
    await chrome.debugger.detach({ tabId: tab }).catch(() => {});
}

/** @param {number} tab */
async function attach(tab) {
    try {
        await chrome.debugger.attach({ tabId: tab }, "1.3");
    } catch (e) {
        throw new ProtocolError("failed", `can't work in tab ${tab}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await send(tab, "Emulation.setFocusEmulationEnabled", { enabled: true });
    for (const fn of attaching) await fn(tab);
}

/** How long a picture of a tab may take before the tab is woken. */
export const DRAWN_MS = 500;

/**
 * `tab` made to draw. On Linux, a background tab the debugger has attached
 * to again can count as visible, to itself too, and yet never be drawn:
 * no picture of it comes, and one asked for hangs. Being hidden and shown
 * anew ends that. The page sees its focus go and come back, so this is
 * only for a tab whose picture is late.
 *
 * @param {number} tab
 */
export async function wake(tab) {
    for (const enabled of [false, true]) await send(tab, "Emulation.setFocusEmulationEnabled", { enabled });
}

/** Called with each tab as the debugger attaches to it, before any work.
 *  @type {Set<(tab: number) => Promise<unknown>>} */
const attaching = new Set();

/** Call `fn` with each tab the debugger attaches to, before the agent's
 *  work in it. @param {(tab: number) => Promise<unknown>} fn */
export function onAttached(fn) {
    attaching.add(fn);
}

/**
 * The tab's mark taken off and the debugger detached.
 *
 * @param {number} tab
 */
export async function rest(tab) {
    const entry = working.get(tab);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    working.delete(tab);
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let late;
    await Promise.race([
        entry.ready.then(() => inWorld(tab, unmarkPage, [MARK])).catch(() => {}),
        new Promise((resolve) => { late = setTimeout(resolve, UNMARK_MS); }),
    ]);
    clearTimeout(late);
    if (!kept.has(tab) && !working.has(tab)) await detach(tab);
    for (const fn of resting) fn(tab);
}

/** Called with each tab as its work rests (or the debugger leaves it).
 *  @type {Set<(tab: number) => void>} */
const resting = new Set();

/** Call `fn` with each tab as the agent's work in it rests: rested, or
 *  the debugger detached (the tab closed, the person's cancel).
 *  @param {(tab: number) => void} fn */
export function onRested(fn) {
    resting.add(fn);
}

/** Whether the agent is working in `tab` now. @param {number} tab */
export function isWorking(tab) {
    return working.has(tab);
}

/** Every tab rested: a turn has ended. */
export async function restAll() {
    await Promise.all([...working.keys()].map(rest));
}

/** A new turn: the person's cancel holds no longer. */
export function resume() {
    stopped = false;
}

/**
 * Follow the debugger's detaching (a tab closed, or the person's cancel)
 * and, as the worker starts, detach what a stopped worker left attached.
 * Called once, as the worker starts.
 *
 * @param {() => Promise<number[]>} tabs the registry's tabs
 */
export function watchWork(tabs) {
    chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
        if (tabId === undefined) return;
        clearTimeout(working.get(tabId)?.timer);
        working.delete(tabId);
        attached.delete(tabId);
        kept.delete(tabId);
        if (reason === "canceled_by_user") stopped = true;
        for (const fn of resting) fn(tabId);
    });
    void tabs().then((ids) => Promise.all(ids.map((tabId) => chrome.debugger.detach({ tabId }).catch(() => {}))));
}

/**
 * A DevTools protocol command in `tab`, which must be worked in.
 *
 * @param {number} tab @param {string} method @param {object} [params]
 * @returns {Promise<any>}
 */
export function send(tab, method, params = {}) {
    return chrome.debugger.sendCommand({ tabId: tab }, method, params);
}

/**
 * `fn(...args)` run in the tab's page, in the extension's isolated
 * world, and its value. `fn` is sent as its source, so it must be
 * self-contained, and its value must be JSON.
 *
 * @template {(...args: any[]) => any} F
 * @param {number} tab @param {F} fn @param {Parameters<F>} args
 * @returns {Promise<Awaited<ReturnType<F>>>}
 */
export function inWorld(tab, fn, args) {
    return inPage((method, params) => send(tab, method, params), fn, args);
}

/** The tab as a page to take steps in (`steps.js`). @param {number} tab @returns {import("./steps.js").Page} */
export function pageOf(tab) {
    return {
        send: (method, params) => barred.has(tab) ? Promise.reject(inUse(tab)) : send(tab, method, params),
        inWorld: (fn, args) => barred.has(tab) ? Promise.reject(inUse(tab)) : inWorld(tab, fn, args),
        work: () => work(tab),
    };
}

/** @param {number} tab */
async function mark(tab) {
    await inWorld(tab, markPage, [MARK]).catch(() => {}); // a page with no document yet is marked on the next call
}

/** @param {string} mark */
function markPage(mark) {
    if (!document.title.startsWith(mark)) document.title = mark + document.title;
}

/** @param {string} mark */
function unmarkPage(mark) {
    if (document.title.startsWith(mark)) document.title = document.title.slice(mark.length);
}
