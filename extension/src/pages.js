/**
 * Reading a session's tab, and moving it on: its outline, a `goto`, a
 * wait for what a page renders, and a screenshot. Each works in the tab
 * (`work`), so the page renders as if it were in front.
 */

import { hostOf } from "./grants.js";
import { outlinePage, pageHas } from "./outline.js";
import { ProtocolError } from "./protocol.js";
import { change } from "./registry.js";
import { scrollPage, stillness } from "./steps.js";
import { mayGo, ownTab, stillOn, unmarked } from "./tabs.js";
import { DRAWN_MS, inWorld, notBarred, pageOf, send, wake, work } from "./work.js";

/** How long `read` waits for a page still loading before it reads it anyway. */
const READ_LOAD_MS = 10_000;
/** How long `goto` waits for the page to load. */
const GOTO_LOAD_MS = 30_000;
/** How long `read` with `settle` waits for the page's text to stop changing. */
const SETTLE_MS = 10_000;
/** `waitFor`'s timeout, and the most it may be given. */
const WAIT_MS = 10_000;
const WAIT_MAX_MS = 60_000;

/** @type {Record<string, import("./port.js").Op>} */
export const pageOps = {
    /** The page's outline (`outline.js`), under a new version. */
    async read(req) {
        const { session, tab, shared } = await ownTab(req, { reading: true });
        const { maxChars, hrefs, settle } = req;
        if (maxChars !== undefined && !(Number.isInteger(maxChars) && /** @type {number} */ (maxChars) >= 100)) {
            throw bad("maxChars: how much of the page's text to read, at least 100");
        }
        if (hrefs !== undefined && typeof hrefs !== "boolean") throw bad("hrefs: whether links say where they go");
        if (settle !== undefined && typeof settle !== "boolean" && !(Number.isInteger(settle) && /** @type {number} */ (settle) > 0 && /** @type {number} */ (settle) <= 60_000)) {
            throw bad("settle: true, or how long to wait for the page to stop changing, in ms, up to 60000");
        }
        await work(tab);
        const loaded = await settled(tab, READ_LOAD_MS);
        // a page that draws its results after it loads: its text left to stop changing
        const still = settle ? await stillness(pageOf(tab), settle === true ? SETTLE_MS : /** @type {number} */ (settle)) : true;
        // the waits can outlast the tab's rest: worked in again to read it
        await work(tab);
        const version = await change((state) => {
            const t = state.tabs[tab];
            t.reads = (t.reads ?? 0) + 1;
            return t.reads;
        });
        const outline = await inWorld(tab, outlinePage, [version, { maxChars: /** @type {number | undefined} */ (maxChars), hrefs: /** @type {boolean | undefined} */ (hrefs) }]);
        // the browser's own page, for a load that failed, is at the URL that did
        const url = outline.url.startsWith("chrome-error:") ? ((await chrome.tabs.get(tab)).url ?? outline.url) : outline.url;
        await stillOn(session, tab, shared, url);
        const blocked = await change((state) => state.tabs[tab]?.blocked);
        return {
            ...outline,
            url,
            title: unmarked(outline.title),
            ...(!loaded && { loading: true }),
            ...(!still && { settled: false }),
            // a load the extension stopped
            ...(blocked?.url === url && !blocked.newTab && { blocked }),
        };
    },

    /** The tab sent to `url`, on a domain the session holds a grant
     *  for, and its load waited for. */
    async goto(req) {
        // the way out of a page the session may no longer be on
        const { tab, domains, shared } = await ownTab(req, { leaving: true });
        const { url } = req;
        if (typeof url !== "string" || hostOf(url) === null) throw bad("url: an http or https URL");
        // a tab the person shared goes on its own site too
        if (!mayGo(url, domains, shared)) throw new ProtocolError("not-granted", `this session holds no grant for ${hostOf(url)}`);
        await work(tab);
        const { errorText } = await send(tab, "Page.navigate", { url });
        const loaded = await settled(tab, GOTO_LOAD_MS);
        notBarred(tab); // where the person went on to is theirs
        const now = await chrome.tabs.get(tab);
        if (errorText?.includes("ERR_BLOCKED_BY_CLIENT")) {
            // a redirect, on to somewhere else
            throw new ProtocolError("not-granted", `the page went on to ${hostOf(now.url ?? "") ?? now.url}, which this session holds no grant for`);
        }
        if (errorText) throw new ProtocolError("failed", `the page didn't load: ${errorText}`);
        await work(tab); // the new page marked
        return { url: now.url ?? url, title: unmarked(now.title ?? ""), ...(!loaded && { loading: true }) };
    },

    /** Wait until the page shows `text`, or has an element matching
     *  `selector`. */
    async waitFor(req) {
        const { session, tab, shared } = await ownTab(req, { reading: true });
        const { text, selector, timeout = WAIT_MS } = req;
        if ((typeof text === "string") === (typeof selector === "string")) throw bad("text or selector: what to wait for, one of them");
        if (!Number.isInteger(timeout) || /** @type {number} */ (timeout) < 0 || /** @type {number} */ (timeout) > WAIT_MAX_MS) {
            throw bad(`timeout: how long to wait, in ms, up to ${WAIT_MAX_MS}`);
        }
        const what = /** @type {{ text?: string, selector?: string }} */ (text !== undefined ? { text } : { selector });
        const started = performance.now();
        for (;;) {
            await work(tab);
            const has = await inWorld(tab, pageHas, [what]).catch((e) => {
                if (e instanceof ProtocolError) throw e; // the page's own error: a selector it can't read
                return false; // between two documents
            });
            const ms = Math.round(performance.now() - started);
            await stillOn(session, tab, shared);
            if (has) return { ms };
            if (ms >= /** @type {number} */ (timeout)) {
                throw new ProtocolError("timeout", `the page still doesn't ${text !== undefined ? `show ${JSON.stringify(text)}` : `have ${selector}`} after ${ms}ms`);
            }
            await new Promise((ok) => setTimeout(ok, 250));
        }
    },

    /** The page scrolled, as a person's wheel would (so a list that loads
     *  as it is scrolled loads): `to` "down", a screenful, or "bottom",
     *  until the page stops growing. */
    async scroll(req) {
        const { session, tab, shared } = await ownTab(req, { reading: true });
        const { to = "down" } = req;
        const at = await scrollPage(pageOf(tab), to);
        await stillOn(session, tab, shared);
        return at;
    },

    /** The tab as it renders now, a JPEG. */
    async screenshot(req) {
        const { session, tab, shared } = await ownTab(req, { reading: true });
        await work(tab);
        const shoot = () => send(tab, "Page.captureScreenshot", { format: "jpeg", quality: 70 });
        /** @type {ReturnType<typeof setTimeout>[]} */
        const timers = [];
        const after = (/** @type {number} */ ms) => new Promise((resolve) => { timers.push(setTimeout(resolve, ms)); });
        const { data } = await Promise.race([
            shoot(),
            // Waking the tab doesn't end the wait of one asked for before.
            after(DRAWN_MS).then(() => wake(tab)).then(shoot),
            after(10_000).then(() => { throw new ProtocolError("timeout", "the screenshot took more than 10s"); }),
        ]).finally(() => timers.forEach(clearTimeout));
        await stillOn(session, tab, shared);
        return { mime: "image/jpeg", data };
    },
};

/**
 * Whether the tab's page has loaded, within `ms`.
 *
 * @param {number} tab @param {number} ms
 */
export async function settled(tab, ms) {
    const until = Date.now() + ms;
    await new Promise((ok) => setTimeout(ok, 100)); // a navigation just begun may not show as loading yet
    while (Date.now() < until) {
        const t = await chrome.tabs.get(tab).catch(() => null);
        if (t === null) throw new ProtocolError("not-found", `tab ${tab} has closed`);
        if (t.status === "complete" && t.url !== "about:blank") return true;
        await new Promise((ok) => setTimeout(ok, 100));
    }
    return false;
}

/** @param {string} message */
function bad(message) {
    return new ProtocolError("bad-request", message);
}
