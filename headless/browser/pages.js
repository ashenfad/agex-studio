// The agent's tabs on public sites. Each is a page as a browser shows it,
// with its scripts, styles and images, in an empty context of its own:
// signed out, and gone when the tab closes.
import { outlinePage } from "../../extension/src/outline.js";
import { checkSite, publicAddresses } from "./sites.js";

const TABS_MAX = 8;
const LOAD_MS = 20_000;
/** After the document, how long its images and scripts have to load. */
const REST_MS = 5_000;
/** How long a page's text must hold still to be read, and the most to wait. */
const STILL_MS = 500;
const SETTLE_MS = 5_000;
const SHOT_MS = 15_000;
const READ_MAX = 11_500;
/** A tab nobody has used for this long closes. */
const IDLE_MS = 15 * 60_000;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Pages {
    #tabs = new Map();
    #serial = 0;
    #newContext;
    #allowed;
    #resolve;
    #idle;

    constructor(newContext, allowedSites, { resolve = publicAddresses, idle = IDLE_MS } = {}) {
        this.#newContext = newContext;
        this.#allowed = allowedSites;
        this.#resolve = resolve;
        this.#idle = idle;
    }

    list() {
        return Array.from(this.#tabs, ([id, tab]) => `tab ${id}: ${tab.title} · ${tab.page.url()}`).join("\n") || "none open";
    }

    /** Close the tabs on sites no longer allowed. */
    async sweep() {
        for (const tab of this.#tabs.values()) {
            if (tab.using) continue;
            try {
                this.#check(tab);
            } catch {
                await tab.context.close();
            }
        }
    }

    #check(tab) {
        checkSite(new URL(tab.page.url()), this.#allowed());
    }

    async #address(address) {
        if (typeof address !== "string" || !URL.canParse(address)) throw new Error("expected an HTTPS URL");
        const url = new URL(address);
        checkSite(url, this.#allowed());
        await this.#resolve(url.hostname);
        return url.href;
    }

    async open(address, stop) {
        if (this.#tabs.size >= TABS_MAX) throw new Error("close a tab first");
        const url = await this.#address(address);
        const context = await this.#newContext();
        const id = ++this.#serial;
        const tab = { context, page: null, cdp: null, title: "", blocked: "", frames: [], using: 0, idle: null };
        context.once("close", () => {
            clearTimeout(tab.idle);
            this.#tabs.delete(id);
        });
        try {
            tab.page = await context.newPage();
            tab.page.once("crash", () => void context.close().catch(() => {}));
            tab.cdp = await context.newCDPSession(tab.page);
            await this.#hold(tab);
            this.#tabs.set(id, tab);
            return { id, text: await this.#using(id, stop, () => this.#go(id, tab, url)) };
        } catch (error) {
            await context.close();
            throw error;
        }
    }

    /** Check each load of the tab itself before it's sent, every redirect
     *  included. Playwright's own routes don't see redirects. One that's
     *  stopped leaves the page as it was. */
    async #hold(tab) {
        const { frameTree } = await tab.cdp.send("Page.getFrameTree");
        tab.cdp.on("Fetch.requestPaused", ({ requestId, frameId, request }) => {
            let send = () => tab.cdp.send("Fetch.continueRequest", { requestId });
            if (frameId === frameTree.frame.id) {
                try {
                    checkSite(new URL(request.url), this.#allowed());
                } catch {
                    tab.blocked = request.url;
                    send = () => tab.cdp.send("Fetch.failRequest", { requestId, errorReason: "Aborted" });
                }
            }
            send().catch(() => {});
        });
        await tab.cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
    }

    async #go(id, tab, url) {
        const { page } = tab;
        tab.blocked = "";
        let response;
        try {
            response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: LOAD_MS });
        } catch (error) {
            if (tab.blocked) throw new Error(this.#stopped(tab));
            throw error;
        }
        await page.waitForLoadState("load", { timeout: REST_MS }).catch(() => {});
        this.#check(tab);
        tab.title = await page.title();
        const status = response && !response.ok() ? ` (HTTP ${response.status()})` : "";
        return `tab ${id}: ${tab.title} · ${page.url()}${status}`;
    }

    #stopped(tab) {
        const { protocol, hostname } = new URL(tab.blocked);
        return `the page went on to ${protocol}//${hostname}, which isn't an allowed HTTPS site`;
    }

    /** Turn the scripts of a page off or on, its frames' included: one from
     *  another site is a process of its own. Chromium freezes only pages
     *  that are hidden, which these never are. */
    async #rest(tab, value) {
        const send = (cdp) => cdp.send("Emulation.setScriptExecutionDisabled", { value });
        if (value) {
            // Those in the page's own process have no session to give.
            const frames = tab.page.frames().slice(1).map((frame) => tab.context.newCDPSession(frame).catch(() => null));
            tab.frames = (await Promise.all(frames)).filter(Boolean);
        }
        await Promise.all([send(tab.cdp), ...tab.frames.map((cdp) => send(cdp).catch(() => {}))]);
        if (!value) tab.frames.splice(0).forEach((cdp) => void cdp.detach().catch(() => {}));
    }

    /**
     * `work` in a tab, awake only meanwhile: a page left open doesn't run
     * on the Hub between calls. A tab that hangs past `stop` is closed,
     * since a page's own script can block everything asked of it.
     */
    async #using(id, stop, work) {
        const tab = this.#tabs.get(id);
        if (!tab) throw new Error("no such tab: open the page again");
        const stopped = Promise.withResolvers();
        const halt = () => {
            this.#tabs.delete(id);
            void tab.context.close().catch(() => {});
            stopped.reject(stop.reason);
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
            if (--tab.using === 0 && this.#tabs.get(id) === tab) {
                tab.idle = setTimeout(() => void tab.context.close().catch(() => {}), this.#idle);
                tab.idle.unref();
            }
        }
    }

    async goto(id, address, stop) {
        const url = await this.#address(address);
        return this.#using(id, stop, (tab) => this.#go(id, tab, url));
    }

    read(id, stop) {
        return this.#using(id, stop, async (tab) => {
            const { page } = tab;
            const text = () => page.locator("body").innerText();
            // Many pages draw their content after they load.
            let words = await text();
            for (let waited = 0, still = 0; still < STILL_MS && waited < SETTLE_MS; waited += 250) {
                await pause(250);
                const now = await text();
                still = now === words ? still + 250 : 0;
                words = now;
            }
            const { blocker } = await page.evaluate(outlinePage, 0);
            tab.title = await page.title();
            return [
                `${tab.title} · ${page.url()}`,
                blocker && `This is a ${blocker === "captcha" ? "CAPTCHA" : "bot check"}, not the site's content. It can't be solved here: use another source, or tell the person.`,
                tab.blocked && `It tried to leave: ${this.#stopped(tab)}.`,
                words.slice(0, READ_MAX),
                words.length > READ_MAX && `… ${words.length - READ_MAX} more characters`,
            ].filter(Boolean).join("\n");
        });
    }

    scroll(id, to, stop) {
        if (!["bottom", "down"].includes(to)) throw new Error("expected down or bottom");
        return this.#using(id, stop, async ({ page }) => {
            await page.evaluate((bottom) => scrollBy(0, bottom ? document.body.scrollHeight : innerHeight), to === "bottom");
            // What it loads as it's scrolled.
            await pause(STILL_MS);
        });
    }

    screenshot(id, stop) {
        return this.#using(id, stop, async ({ page }) => (await page.screenshot({ timeout: SHOT_MS })).toString("base64"));
    }

    async close(id) {
        const tab = this.#tabs.get(id);
        if (!tab) throw new Error("no such tab");
        await tab.context.close();
    }
}
