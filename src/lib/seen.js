/**
 * How far the person has seen in each session, on this device: what the
 * chat opens at, with a line where the new part starts.
 *
 * A place is in terms both a running turn and its stored run have: the
 * last turn wholly seen, and how many steps of the one after it.
 */

import { readLocalJson, writeLocal } from "./local.js";
import { storedItems } from "./turn-items.js";

/** @typedef {import("./activity.js").Item} Item */
/** `after`: the last run wholly seen, or empty for none. `part`: how many
 *  steps of the next turn were, or null when not even its opening.
 *  @typedef {{ after: string, part: number | null }} Seen */

const KEY = "agex-seen";
/** How many sessions' places are kept, the latest changed. */
const MAX = 300;

/** @param {string} key @returns {Seen | null} */
export function readSeen(key) {
    const kept = readLocalJson(KEY)?.[key];
    return typeof kept?.after === "string" ? { after: kept.after, part: typeof kept.part === "number" ? kept.part : null } : null;
}

/** @param {string} key @param {Seen} seen */
export function writeSeen(key, seen) {
    // read anew: another tab may have written
    const { [key]: _, ...rest } = readLocalJson(KEY) ?? {};
    writeLocal(KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest).slice(1 - MAX), [key, seen]])));
}

/** What counts as a step: prose and calls. Thoughts and notes don't, as a
 *  running turn and its record can differ in them.
 *  @param {Item} item */
const isStep = (item) => item.kind === "tool" || item.kind === "closing" || (item.kind === "text" && item.text.trim() !== "");

/** How many of a running turn's steps are finished.
 *  @param {readonly Item[]} items */
function finished(items) {
    let count = 0;
    for (const [i, item] of items.entries()) {
        if (!isStep(item)) continue;
        if (item.kind === "tool" ? item.result === null : i === items.length - 1) break;
        count++;
    }
    return count;
}

/** Where `items` splits after the first `steps` of them.
 *  @param {readonly Item[]} items @param {number} steps */
export function splitAt(items, steps) {
    let at = 0;
    for (let left = steps; left > 0 && at < items.length; at++) if (isStep(items[at])) left--;
    return at;
}

/**
 * The place at the end of a chat: its stored runs, and the running
 * turn's items, or null when none runs.
 *
 * @param {readonly import("agex-ts").Run[]} runs
 * @param {readonly Item[] | null} live
 * @returns {Seen}
 */
export function endOf(runs, live) {
    return { after: runs.at(-1)?.runId ?? "", part: live === null ? null : finished(live) };
}

/**
 * `seen`, moved on to `now`. A turn that was running isn't unseen for not
 * being heard of yet.
 *
 * @param {Seen | null} seen @param {Seen} now @returns {Seen}
 */
export function furthest(seen, now) {
    if (seen?.after !== now.after || seen.part === null) return now;
    return { after: now.after, part: Math.max(seen.part, now.part ?? 0) };
}

/**
 * Where what's new starts, or null when there's nothing past `seen`, or
 * what it names is gone.
 *
 * @param {Seen | null} seen
 * @param {readonly import("agex-ts").Run[]} runs
 * @param {readonly Item[] | null} live
 * @returns {Seen | null}
 */
export function newSince(seen, runs, live) {
    if (seen === null) return null;
    const at = seen.after === "" ? -1 : runs.findIndex((run) => run.runId === seen.after);
    if (at === -1 && seen.after !== "") return null;
    const run = runs[at + 1];
    if (run === undefined && live === null) return null;
    if (seen.part === null) return seen;
    if ((run === undefined ? live ?? [] : storedItems(run)).filter(isStep).length > seen.part) return seen;
    // all of that turn was seen: what's new is any after it
    return run !== undefined && (at + 2 < runs.length || live !== null) ? { after: run.runId, part: null } : null;
}
