// The agent's tabs on public sites. Each is a page as a browser shows it,
// with its scripts, styles and images, in an empty context of its own:
// signed out, and gone when the tab closes.
//
// They answer the calls the extension does (`extension/src/protocol.js`),
// so the agent's `browser` tool is local Studio's (`browser-steps.js`).
// Reading a page and taking a step in it are the extension's own code too
// (`outline.js`, `steps.js`).
import { outlinePage, pageHas } from "../../extension/src/outline.js";
import { ProtocolError } from "../../extension/src/protocol.js";
import { inPage, scrollPage, stillness, takeStep } from "../../extension/src/steps.js";
import { ExtensionError } from "../../src/lib/browser-error.js";
import { Browser } from "../../src/lib/browser-tabs.js";
import { checkSite, publicAddresses } from "./sites.js";

const TABS_MAX = 8;
const LOAD_MS = 20_000;
/** After the document, how long its images and scripts have to load. */
const REST_MS = 5_000;
/** A read waits this long for a page still loading, then for its text to
 *  hold still, or longer when it's asked to settle. */
const READ_LOAD_MS = 10_000;
const DRAW_MS = 5_000;
const SETTLE_MS = 10_000;
/** How long a step waits for what it set off. */
const AFTER_MS = 10_000;
const SHOT_MS = 15_000;
const WAIT_MS = 10_000;
/** The most a call takes, beyond a wait it asks for: a page still hanging
 *  then is closed. */
const CALL_MS = 60_000;
/** A tab nobody has used for this long closes. */
const IDLE_MS = 15 * 60_000;
/** A page's own dialog, as much of it as the agent is told. */
const DIALOG_MAX = 200;

/** @typedef {import("playwright").BrowserContext} BrowserContext */
/** @typedef {import("playwright").CDPSession} CDPSession */
/** A load that was stopped. @typedef {{ url: string, at: number }} Blocked */
/**
 * A tab. `asked` to `blocked` are of the load under way, or the last, and
 * `opened` and `dialogs` what the page did as a step was taken.
 *
 * @typedef {{
 *   context: BrowserContext, page: import("playwright").Page, cdp: CDPSession,
 *   view: import("../../extension/src/steps.js").Page,
 *   title: string, reads: number, frames: CDPSession[], using: number, kept: number, idle: NodeJS.Timeout | null,
 *   asked: string, loading: boolean, status: number, blocked: Blocked | null,
 *   opened: string | null, dialogs: string[],
 * }} Tab
 */
/** Each agent's tabs, by its session. @typedef {Map<string, Pages>} Tabs */

const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bad = (/** @type {string} */ message) => new ProtocolError("bad-request", message);
const isWait = (/** @type {any} */ value) => Number.isInteger(value) && value >= 0 && value <= 60_000;

/** Whether `page` made `request`. A new tab's first has no frame yet, and
 *  asking for it throws.
 *  @param {import("playwright").Request} request @param {Tab["page"]} page */
function ownRequest(request, page) {
    try {
        return request.frame().page() === page;
    } catch {
        return false;
    }
}

export class Pages {
    /** @type {Map<number, Tab>} */
    #tabs = new Map();
    #serial = 0;
    /** Tabs on their way, which code may ask for many of at once. */
    #opening = 0;
    #newContext;
    #allowed;
    #resolve;
    #idle;

    /** @param {() => Promise<BrowserContext>} newContext @param {() => string[]} allowedSites
     *  @param {{ resolve?: (host: string) => Promise<string[]>, idle?: number }} [options] */
    constructor(newContext, allowedSites, { resolve = publicAddresses, idle = IDLE_MS } = {}) {
        this.#newContext = newContext;
        this.#allowed = allowedSites;
        this.#resolve = resolve;
        this.#idle = idle;
    }

    /** These tabs as `Browser` (`browser-tabs.js`) reaches them, for one
     *  call of the tool, which `signal` ends.
     *  @param {AbortSignal} [signal] @returns {ConstructorParameters<typeof Browser>[0]} */
    port(signal) {
        return {
            status: "found",
            call: async (op, args) => {
                try {
                    if (!Object.hasOwn(this.#ops, op)) throw new ProtocolError("unknown-op", `no ${op} here`);
                    await this.#sweep();
                    return await this.#ops[op](args, signal);
                } catch (error) {
                    throw error instanceof ProtocolError ? new ExtensionError(error.code, error.message) : error;
                }
            },
        };
    }

    /** `work`, the tab kept open meanwhile however long it takes: the owner
     *  has been asked about it.
     *  @template T @param {number} id @param {() => Promise<T>} work */
    async keep(id, work) {
        const tab = this.#tabs.get(id);
        if (!tab) return work();
        tab.kept++;
        clearTimeout(tab.idle);
        try {
            return await work();
        } finally {
            tab.kept--;
            this.#doze(id, tab);
        }
    }

    /** By name, each checking what it's given, as the extension does.
     *  @type {Record<string, (args: any, signal?: AbortSignal) => Promise<unknown>>} */
    #ops = {
        tabs: async () => Array.from(this.#tabs, ([id, tab]) => ({
            id, title: tab.title, url: this.#at(tab), working: tab.using > 0, ...(tab.blocked && { blocked: tab.blocked }),
        })),
        open: ({ url }, signal) => this.#open(url, signal),
        goto: async ({ tab: id, url }, signal) => {
            const href = await this.#address(url);
            return this.#using(id, signal, (tab) => this.#go(tab, href));
        },
        read: ({ tab: id, maxChars, hrefs, settle }, signal) => {
            if (maxChars !== undefined && !(Number.isInteger(maxChars) && maxChars >= 100)) throw bad("maxChars: how much of the page's text to read, at least 100");
            if (hrefs !== undefined && typeof hrefs !== "boolean") throw bad("hrefs: whether links say where they go");
            if (settle !== undefined && typeof settle !== "boolean" && !(isWait(settle) && settle > 0)) {
                throw bad("settle: true, or how long to wait for the page to stop changing, in ms, up to 60000");
            }
            const still = settle === true ? SETTLE_MS : settle || DRAW_MS;
            return this.#using(id, signal, async (tab) => {
                const loaded = await this.#settled(tab, READ_LOAD_MS);
                // Many pages draw their content after they load, and this
                // one runs only while it's used.
                const settled = await stillness(tab.view, still);
                const outline = await tab.view.inWorld(outlinePage, [++tab.reads, { maxChars, hrefs }]);
                tab.title = outline.title;
                return {
                    ...outline, url: this.#at(tab),
                    ...(!loaded && { loading: true }),
                    ...(settle && !settled && { settled: false }),
                    ...(tab.blocked && { blocked: tab.blocked }),
                    ...(tab.status >= 400 && { status: tab.status }),
                };
            }, still);
        },
        waitFor: ({ tab: id, text, selector, timeout = WAIT_MS }, signal) => {
            if ((typeof text === "string") === (typeof selector === "string")) throw bad("text or selector: what to wait for, one of them");
            if (!isWait(timeout)) throw bad("timeout: how long to wait, in ms, up to 60000");
            return this.#using(id, signal, async (tab) => {
                const started = performance.now();
                for (;;) {
                    const has = await tab.view.inWorld(pageHas, [text === undefined ? { selector } : { text }]).catch((error) => {
                        if (error instanceof ProtocolError) throw error; // a selector it can't read
                        return false; // between two documents
                    });
                    const ms = Math.round(performance.now() - started);
                    if (has) return { ms };
                    if (ms >= timeout) throw new ProtocolError("timeout", `the page still doesn't ${text === undefined ? `have ${selector}` : `show ${JSON.stringify(text)}`} after ${ms}ms`);
                    await pause(250);
                }
            }, timeout);
        },
        scroll: ({ tab: id, to }, signal) => this.#using(id, signal, (tab) => scrollPage(tab.view, to)),
        screenshot: ({ tab: id }, signal) => this.#using(id, signal, async ({ page }) => ({
            mime: "image/jpeg", data: (await page.screenshot({ type: "jpeg", quality: 70, timeout: SHOT_MS })).toString("base64"),
        })),
        close: async ({ tab: id }) => { await this.#tab(id).context.close(); },
        click: (args, signal) => this.#step("click", args, signal),
        type: (args, signal) => this.#step("type", args, signal),
        select: (args, signal) => this.#step("select", args, signal),
        press: (args, signal) => this.#step("press", args, signal),
    };

    /** @param {number} id */
    #tab(id) {
        const tab = this.#tabs.get(id);
        if (!tab) throw new ProtocolError("not-found", `no such tab, ${id}: it has closed, or never was; open the page again`);
        return tab;
    }

    /** Close the tabs on sites no longer allowed. */
    async #sweep() {
        for (const tab of this.#tabs.values()) {
            if (tab.using) continue;
            try {
                this.#check(tab);
            } catch {
                await tab.context.close();
            }
        }
    }

    /** Where a tab is: at the page it asked for, when that failed to load. @param {Tab} tab */
    #at(tab) {
        const url = tab.page.url();
        return url.startsWith("chrome-error:") ? tab.asked : url;
    }

    /** @param {Tab} tab */
    #check(tab) {
        this.#granted(this.#at(tab));
    }

    /** @param {string} address */
    #granted(address) {
        const url = new URL(address);
        try {
            checkSite(url, this.#allowed());
        } catch {
            if (url.protocol !== "https:" || url.port) throw new ProtocolError("failed", `the Hub's browser opens only https sites, on their usual port, not ${url.origin}`);
            throw new ProtocolError("not-granted", `this session holds no grant for ${url.hostname}`);
        }
    }

    /** @param {unknown} address */
    async #address(address) {
        if (typeof address !== "string" || !URL.canParse(address)) throw bad("url: an https URL");
        this.#granted(address);
        const url = new URL(address);
        await this.#resolve(url.hostname);
        return url.href;
    }

    /** @param {unknown} address @param {AbortSignal} [signal] */
    async #open(address, signal) {
        if (this.#tabs.size + this.#opening >= TABS_MAX) throw new ProtocolError("failed", `${TABS_MAX} tabs are open, the most there can be: close one first`);
        /** @type {string} */
        let url;
        /** @type {Tab} */
        let tab;
        this.#opening++;
        try {
            url = await this.#address(address);
            tab = await this.#blank();
        } finally {
            this.#opening--;
        }
        const id = ++this.#serial;
        this.#tabs.set(id, tab);
        tab.context.once("close", () => {
            clearTimeout(tab.idle);
            this.#tabs.delete(id);
        });
        try {
            await this.#using(id, signal, () => this.#go(tab, url));
            return { tab: id };
        } catch (error) {
            this.#tabs.delete(id);
            await tab.context.close();
            throw error;
        }
    }

    async #blank() {
        const context = await this.#newContext();
        /** @type {Tab} */
        const tab = {
            context, page: null, cdp: null, view: null, title: "", reads: 0, frames: [], using: 0, kept: 0, idle: null,
            // The load under way, or the last: where to, whether it's still
            // going, how it was answered, and one that was stopped.
            asked: "", loading: false, status: 0, blocked: null,
            // What the page did as a step was taken.
            opened: null, dialogs: [],
        };
        try {
            tab.page = await context.newPage();
            tab.page.once("crash", () => void context.close().catch(() => {}));
            tab.cdp = await context.newCDPSession(tab.page);
            const send = (/** @type {any} one of CDP's */ method, /** @type {any} */ params) => tab.cdp.send(method, params);
            tab.view = { send, inWorld: (fn, args) => inPage(send, fn, args), work: async () => {} };
            await this.#hold(tab);
            return tab;
        } catch (error) {
            await context.close();
            throw error;
        }
    }

    /** Check each load of the tab itself before it's sent, every redirect
     *  included. Playwright's own routes don't see redirects. One that's
     *  stopped leaves the page as it was. @param {Tab} tab */
    async #hold(tab) {
        const { cdp, page, context } = tab;
        // Whatever the page opens is closed (`index.js`), but by then it may
        // have asked for its page: full Chrome opens a link's new tab even
        // when told to block popups. Only this tab's requests are sent.
        await context.route("**", (route) => {
            (ownRequest(route.request(), page) ? route.continue() : route.abort()).catch(() => {});
        });
        const { frameTree } = await cdp.send("Page.getFrameTree");
        const main = frameTree.frame.id;
        cdp.on("Fetch.requestPaused", ({ requestId, frameId, request }) => {
            /** @type {() => Promise<unknown>} */
            let send = () => cdp.send("Fetch.continueRequest", { requestId });
            if (frameId === main) {
                try {
                    this.#granted(request.url);
                    Object.assign(tab, { asked: request.url, loading: true, status: 0 });
                } catch {
                    tab.blocked = { url: request.url, at: Date.now() };
                    send = () => cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" });
                }
            }
            send().catch(() => {});
        });
        cdp.on("Page.frameStartedLoading", ({ frameId }) => { if (frameId === main) tab.loading = true; });
        cdp.on("Page.frameStoppedLoading", ({ frameId }) => { if (frameId === main) tab.loading = false; });
        // Popups are blocked (`index.js`). One a step meant to open is
        // opened as a tab of its own afterwards.
        cdp.on("Page.windowOpen", ({ url, userGesture }) => { if (userGesture) tab.opened ??= url || "a blank page"; });
        page.on("response", (response) => {
            if (response.frame() === page.mainFrame() && response.request().isNavigationRequest()) tab.status = response.status();
        });
        page.on("dialog", (dialog) => {
            const [type, message] = [dialog.type(), dialog.message().slice(0, DIALOG_MAX)];
            const leaving = type === "beforeunload";
            if (!leaving) tab.dialogs.push(type === "alert" ? `the page said ${JSON.stringify(message)}` : `the page asked ${JSON.stringify(message)}, and was answered no`);
            (leaving || type === "alert" ? dialog.accept() : dialog.dismiss()).catch(() => {});
        });
        await cdp.send("Page.enable");
        await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
    }

    /** @param {Tab} tab @param {string} url */
    async #go(tab, url) {
        const { page } = tab;
        tab.blocked = null;
        try {
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
        } catch (error) {
            if (!tab.blocked) throw new ProtocolError("failed", `the page didn't load: ${String(error?.message ?? error).split("\n")[0]}`);
            const { hostname } = new URL(tab.blocked.url);
            throw new ProtocolError("not-granted", `the page went on to ${hostname || tab.blocked.url}, which this session holds no grant for`);
        }
        await page.waitForLoadState("load", { timeout: REST_MS }).catch(() => {});
        this.#check(tab);
        tab.title = await page.title();
        return { url: this.#at(tab), title: tab.title, ...(tab.loading && { loading: true }) };
    }

    /** Whether the tab's page has loaded, within `ms`. @param {Tab} tab @param {number} ms */
    async #settled(tab, ms) {
        for (const until = Date.now() + ms; tab.loading; await pause(100)) {
            if (Date.now() >= until) return false;
        }
        return true;
    }

    /** A step by a ref of the tab's latest outline, and what it led to.
     *  @param {"click" | "type" | "select" | "press"} kind @param {any} args @param {AbortSignal} [signal] */
    async #step(kind, { tab: id, ...args }, signal) {
        const { opened, ...result } = await this.#using(id, signal, async (tab) => {
            const { aim, started, chosen } = await takeStep(tab.view, kind, args, tab.reads, async () => {
                Object.assign(tab, { blocked: null, opened: null, dialogs: [] });
                return this.#at(tab);
            });
            await pause(300); // a load the step began shows by now
            const loaded = await this.#settled(tab, AFTER_MS);
            const url = this.#at(tab);
            tab.title = await tab.page.title();
            return {
                url, title: tab.title,
                ...(url !== started && { navigated: true }),
                ...(aim.submits && { submitted: true }),
                ...(!loaded && { loading: true }),
                ...(tab.blocked && { blocked: tab.blocked }),
                ...(tab.dialogs.length > 0 && { dialogs: tab.dialogs }),
                ...(chosen !== undefined && { chosen }),
                ...(tab.opened && { opened: tab.opened }),
            };
        });
        if (!opened) return result;
        // A form's new page would come without what the form sent.
        if (result.submitted) return { ...result, opened: { url: opened } };
        try {
            return { ...result, opened: { url: opened, ...await this.#open(opened, signal) } };
        } catch (error) {
            signal?.throwIfAborted();
            if (error?.code === "not-granted") return { ...result, blocked: { url: opened, at: Date.now() } };
            return { ...result, opened: { url: opened } };
        }
    }

    /** Turn the scripts of a page off or on, its frames' included: one from
     *  another site is a process of its own. Chromium freezes only pages
     *  that are hidden, which these never are. @param {Tab} tab @param {boolean} value */
    async #rest(tab, value) {
        const send = (/** @type {CDPSession} */ cdp) => cdp.send("Emulation.setScriptExecutionDisabled", { value });
        if (value) {
            // Those in the page's own process have no session to give.
            const frames = tab.page.frames().slice(1).map((frame) => tab.context.newCDPSession(frame).catch(() => null));
            tab.frames = (await Promise.all(frames)).filter(Boolean);
        }
        await Promise.all([send(tab.cdp), ...tab.frames.map((cdp) => send(cdp).catch(() => {}))]);
        if (!value) tab.frames.splice(0).forEach((cdp) => void cdp.detach().catch(() => {}));
    }

    /** Close a tab once nobody has used it for a while. @param {number} id @param {Tab} tab */
    #doze(id, tab) {
        clearTimeout(tab.idle);
        if (tab.using || tab.kept || this.#tabs.get(id) !== tab) return;
        tab.idle = setTimeout(() => void tab.context.close().catch(() => {}), this.#idle);
        tab.idle.unref();
    }

    /**
     * `work` in a tab, awake only meanwhile: a page left open doesn't run
     * on the Hub between calls. A tab that hangs, past `signal` or the time
     * a call may take (and `more`, a wait it asked for), is closed, since a
     * page's own script can block everything asked of it.
     *
     * @template T @param {number} id @param {AbortSignal | undefined} signal
     * @param {(tab: Tab) => Promise<T>} work
     */
    async #using(id, signal, work, more = 0) {
        const tab = this.#tab(id);
        const late = AbortSignal.timeout(CALL_MS + more);
        const stop = signal ? AbortSignal.any([signal, late]) : late;
        const stopped = /** @type {PromiseWithResolvers<never>} */ (Promise.withResolvers());
        const halt = () => {
            this.#tabs.delete(id);
            void tab.context.close().catch(() => {});
            stopped.reject(late.aborted ? new ProtocolError("timeout", "the page hung, so its tab was closed") : stop.reason);
        };
        stop.throwIfAborted();
        stop.addEventListener("abort", halt);
        clearTimeout(tab.idle);
        tab.using++;
        const run = async () => {
            try {
                if (tab.page.url() !== "about:blank") {
                    this.#check(tab);
                    if (tab.using === 1) await this.#rest(tab, false);
                }
                const result = await work(tab);
                // It may have gone on by itself, or lost its grant, meanwhile.
                this.#check(tab);
                return result;
            } finally {
                if (tab.using === 1) await this.#rest(tab, true);
            }
        };
        try {
            return await Promise.race([run(), stopped.promise]);
        } finally {
            stop.removeEventListener("abort", halt);
            tab.using--;
            this.#doze(id, tab);
        }
    }
}

/**
 * For `browserHost`: a session's code works in the tabs its browser tool
 * does. `tabs` holds each agent's by its session, a delegate's its own.
 * A call runs on a fork of the session, named under it.
 */
export const browserOf = (/** @type {Tabs} */ tabs) => (/** @type {{ session: string }} */ { session }) => new Browser({
    status: "found",
    async call(op, args) {
        let name = session;
        while (name && !tabs.has(name)) name = name.slice(0, Math.max(0, name.lastIndexOf(".")));
        if (!name) throw new Error("a task's helper has no browser tabs: read the page first, and give the task its text");
        return tabs.get(name).port().call(op, args);
    },
});
