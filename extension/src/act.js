/**
 * Acting in a session's tab, by the refs of an outline: `click`, `type`,
 * `select` and `press`.
 *
 * - **An action names the outline it was read from** (`version`), and is
 *   refused when that isn't the page's latest, or when the page has gone
 *   on to another document, or when the element at its ref has left the
 *   page (re-rendered), or a click's or a key's element reads otherwise
 *   now (a calendar that reuses its day cells, "24" now "23"): "the page
 *   changed since you read it". A ref names an element, not a place, so
 *   an element that has only moved is still the one the agent read.
 * - **Input is trusted:** a click is the debugger's mouse events at the
 *   element's center, typing its `Input.insertText`, a key its key
 *   events, so a site sees what a person's hand would do. A click goes
 *   where the element shows: its center, or another point in it when its
 *   center is covered. An element covered all over (a cookie banner) is
 *   refused, naming what covers it, unless what covers it is its own
 *   row's content: an element that fills its parent, drawn under the
 *   rest of its parent (a result row's link), takes a click on that
 *   content, where no other control is.
 * - **Steps that commit are refused unless confirmed:** a click on a
 *   control (or Enter or Space on it), or a form submit whose submitting
 *   control, reads as committing (book, reserve, pay, ...); a choice
 *   among options (a tab, a radio, a box to tick) doesn't commit. The agent
 *   asks the person, and calls again with `confirmed: true`. It is a
 *   guard rail: a control labelled otherwise ("Continue", an icon,
 *   another language) gets past.
 */

import { change } from "./registry.js";
import { settled } from "./pages.js";
import { takeStep } from "./steps.js";
import { ownTab, unmarked } from "./tabs.js";
import { notBarred, pageOf } from "./work.js";

/** How long an action waits for the page to settle after it. */
const AFTER_MS = 10_000;

/** @type {Record<string, import("./port.js").Op>} */
export const actOps = Object.fromEntries(
    /** @type {const} */ (["click", "type", "press", "select"]).map((kind) => [kind, async (req) => {
        const { tab, latest } = await ownTab(req);
        const { aim, started, chosen } = await takeStep(pageOf(tab), kind, req, latest, () => before(tab));
        return { ...(await after(tab, started, aim)), ...(chosen !== undefined && { chosen }) };
    }]),
);

/** The tab's URL before an action, and when it began. @param {number} tab */
async function before(tab) {
    return { url: (await chrome.tabs.get(tab)).url ?? "", at: Date.now() };
}

/**
 * What an action led to: the page settled, the URL it is at, and
 * whether it went on to another (and any load the extension stopped).
 *
 * @param {number} tab @param {{ url: string, at: number }} started @param {import("./steps.js").Aim} aim
 */
async function after(tab, started, aim) {
    await new Promise((ok) => setTimeout(ok, 300)); // a navigation the step began shows as loading by now
    const loaded = await settled(tab, AFTER_MS);
    notBarred(tab); // where the person went on to is theirs
    const now = await chrome.tabs.get(tab);
    const blocked = await change((state) => state.tabs[tab]?.blocked);
    return {
        url: now.url ?? "",
        title: unmarked(now.title ?? ""),
        ...(now.url !== started.url && { navigated: true }),
        ...(aim.submits && { submitted: true }),
        ...(!loaded && { loading: true }),
        ...(blocked && blocked.at >= started.at && { blocked }),
    };
}
