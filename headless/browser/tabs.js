// A session's tabs in the Hub's own browser (`own-browser.js`). They
// answer the calls local Studio's do, with our extension's code, so the
// agent's `browser` tool is local Studio's too (`browser-steps.js`). What
// a Hub adds is here: which addresses a tab may go to, how many tabs
// there are and for how long, and an end to a call that hangs.
import { ProtocolError } from "../../extension/src/protocol.js";
import { ExtensionError } from "../../src/lib/browser-error.js";
import { Browser } from "../../src/lib/browser-tabs.js";
import { isDomain } from "../../src/lib/site-grants.js";
import { checkSite, publicAddresses } from "./sites.js";

const TABS_MAX = 8;
/** The most a call takes, beyond a wait it asks for: a page still hanging
 *  then is closed. */
const CALL_MS = 60_000;
/** A tab nobody has used for this long closes. */
const IDLE_MS = 15 * 60_000;
/** What `settle` waits when it doesn't say. */
const SETTLE_MS = 10_000;
/** The extension's ops an agent has here. */
const OPS = ["tabs", "open", "close", "goto", "read", "waitFor", "scroll", "screenshot", "click", "type", "select", "press", "show"];

/** Each agent's tabs, by its session. @typedef {Map<string, SessionTabs>} Tabs */

/** Each has a name of its own in the browser, which outlives a session
 *  and may hold another of the same name. */
let serial = 0;

export class SessionTabs {
    /** Its name in the browser. */
    key = String(++serial);
    #name;
    #browser;
    #allowed;
    #resolve;
    #idle;
    #free;
    /** The browser's run and the sites it was told of. */
    #told = "";
    /** @type {Promise<unknown>} */
    #telling = Promise.resolve();
    /** Tabs on their way, which code may ask for many of at once. */
    #opening = 0;
    /** When each tab was last used, and how much is keeping it open.
     *  @type {Map<number, number>} */
    #used = new Map();
    /** @type {Map<number, number>} */
    #kept = new Map();
    /** @type {NodeJS.Timeout | undefined} */
    #sweep;

    /** @param {string} name @param {import("./own-browser.js").OwnBrowser} browser @param {() => string[]} allowedSites
     *  @param {{ resolve?: (host: string) => Promise<unknown>, idle?: number, free?: (tab: number, signal?: AbortSignal) => Promise<void> }} [options]
     *    `free`: resolves once the owner isn't using a tab */
    constructor(name, browser, allowedSites, { resolve = publicAddresses, idle = IDLE_MS, free = async () => {} } = {}) {
        this.#free = free;
        this.#name = name || "Agent";
        this.#browser = browser;
        this.#allowed = allowedSites;
        this.#resolve = resolve;
        this.#idle = idle;
    }

    /** These tabs as `Browser` (`browser-tabs.js`) reaches them, for one
     *  call of the tool, which `signal` ends. `wait`: whether a call waits
     *  for a tab the owner is using, or is refused.
     *  @param {AbortSignal} [signal] @param {boolean} [wait] @returns {ConstructorParameters<typeof Browser>[0]} */
    port(signal, wait = true) {
        return {
            status: "found",
            call: async (op, args) => {
                try {
                    return await this.#call(op, args ?? {}, signal, wait);
                } catch (error) {
                    throw error instanceof ProtocolError ? new ExtensionError(error.code, error.message) : error;
                }
            },
        };
    }

    /** `work`, the tab kept open meanwhile however long it takes: a call in
     *  it, or the owner's answer about it.
     *  @template T @param {number} tab @param {() => Promise<T>} work */
    async keep(tab, work) {
        this.#kept.set(tab, (this.#kept.get(tab) ?? 0) + 1);
        try {
            return await work();
        } finally {
            const left = /** @type {number} */ (this.#kept.get(tab)) - 1;
            if (left) this.#kept.set(tab, left);
            else this.#kept.delete(tab);
            this.#touch(tab);
        }
    }

    /** @param {string} op @param {Record<string, any>} args @param {AbortSignal | undefined} signal @param {boolean} wait */
    async #call(op, args, signal, wait) {
        signal?.throwIfAborted();
        if (!OPS.includes(op)) throw new ProtocolError("unknown-op", `no ${op} here`);
        if (op === "open") await this.#address(args.url);
        if (op !== "open" && !this.#browser.started) {
            if (op === "tabs") return [];
            throw new ProtocolError("not-found", `no such tab, ${args.tab}: it has closed, or never was; open the page again`);
        }
        await this.#tell();
        if (op === "tabs") return (await this.#ask("tabs")).map(({ driven, ...tab }) => driven ? { ...tab, url: "", title: "(the person is using it now)" } : tab);
        if (op !== "open") {
            for (;;) {
                if (wait) await this.keep(args.tab, () => this.#free(args.tab, signal));
                if (op === "goto") await this.#address(args.url, await this.#sharedOn(args.tab));
                try {
                    return await this.#run(op, args, signal);
                } catch (error) {
                    // Taken over since: a step that hadn't begun waits its turn again.
                    if (error?.code !== "in-use" || !wait) throw error;
                    await new Promise((resolve) => setTimeout(resolve, 100));
                    signal?.throwIfAborted();
                }
            }
        }

        this.#opening++;
        try {
            if ((await this.#own()).length + this.#opening > TABS_MAX) {
                throw new ProtocolError("failed", `${TABS_MAX} tabs are open, the most there can be: close one first`);
            }
            const opened = await this.#run("open", { url: args.url }, signal);
            this.#touch(opened.tab);
            return opened;
        } finally {
            this.#opening--;
        }
    }

    /** @param {string} op @param {object} [args] */
    #ask(op, args) {
        return this.#browser.call(op, { ...args, session: this.key });
    }

    /** Its tabs, without those the owner shared: they aren't the agent's to close.
     *  @returns {Promise<any[]>} */
    async #own() {
        return (await this.#ask("tabs")).filter((/** @type {{ shared?: string }} */ { shared }) => shared === undefined);
    }

    /** The sites of a tab the owner shared, or none. @param {number} tab @returns {Promise<string[]>} */
    async #sharedOn(tab) {
        const { shared } = (await this.#ask("tabs")).find((/** @type {{ id: number }} */ { id }) => id === tab) ?? {};
        return shared === undefined ? [] : [shared, shared.replace(/^www\./, "")];
    }

    /** One of the owner's tabs shared with this agent, on the site it's on:
     *  to read, or to act in too. That site. @param {number} tab @param {boolean} acts @returns {Promise<string>} */
    async share(tab, acts) {
        await this.#tell();
        return (await this.#ask("share", { tab, acts })).domain;
    }

    /** @param {number} tab @param {boolean} acts */
    async shareMode(tab, acts) {
        await this.#ask("shareMode", { tab, acts });
    }

    /** @param {number} tab */
    async unshare(tab) {
        await this.#ask("unshare", { tab });
    }

    /** Tell the browser which sites these tabs may load, when it hasn't
     *  been, and close the ones now on another. */
    #tell() {
        const told = this.#telling.then(async () => {
            const domains = this.#allowed().filter(isDomain);
            const now = JSON.stringify([this.#browser.run, domains]);
            // One that has ended since starts again, told nothing.
            if (this.#browser.started && now === this.#told) return;
            await this.#ask("session", { name: this.#name, domains });
            // The run it reached, should that call have started it.
            this.#told = JSON.stringify([this.#browser.run, domains]);
            for (const { id, url, driven } of await this.#own()) {
                if (driven) continue;
                try {
                    if (url !== "about:blank") this.#granted(url);
                } catch {
                    await this.#close(id);
                }
            }
        });
        this.#telling = told.catch(() => {});
        return told;
    }

    /** An op in a tab, which is closed if it hangs past the time a call may
     *  take, or is stopped: a page's own script can block everything asked
     *  of it, and a step half taken mustn't go on.
     *  @param {string} op @param {Record<string, any>} args @param {AbortSignal} [signal] */
    async #run(op, args, signal) {
        const more = op === "waitFor" ? Number(args.timeout) || 0 : args.settle === true ? SETTLE_MS : Number(args.settle) || 0;
        const late = AbortSignal.timeout(CALL_MS + Math.min(more, CALL_MS));
        const stop = signal ? AbortSignal.any([signal, late]) : late;
        const stopped = /** @type {PromiseWithResolvers<never>} */ (Promise.withResolvers());
        const halt = async () => {
            if (args.tab !== undefined) await this.#close(args.tab);
            else if (op === "open") void asked.then(({ tab }) => this.#close(tab), () => {});
            stopped.reject(late.aborted ? new ProtocolError("timeout", "the page hung, so its tab was closed") : stop.reason);
        };
        stop.throwIfAborted();
        stop.addEventListener("abort", halt);
        const asked = this.#ask(op, args);
        asked.catch(() => {});
        try {
            const racing = Promise.race([asked, stopped.promise]);
            const result = await (args.tab === undefined ? racing : this.keep(args.tab, () => racing));
            if (result?.opened) this.#touch(result.opened.tab);
            return result;
        } finally {
            stop.removeEventListener("abort", halt);
        }
    }

    /** @param {number} tab */
    async #close(tab) {
        await this.#ask("close", { tab }).catch(() => {});
    }

    /** @param {number} tab */
    #touch(tab) {
        this.#used.set(tab, Date.now());
        this.#sweep ??= setTimeout(() => void this.#tidy().catch(() => {}), this.#idle).unref();
    }

    /** Close the tabs nobody has used for a while. */
    async #tidy() {
        this.#sweep = undefined;
        const tabs = this.#browser.started ? await this.#own() : [];
        const theirs = new Set(tabs.filter(({ driven }) => driven).map(({ id }) => id));
        const open = new Set(tabs.map((/** @type {{ id: number }} */ { id }) => id));
        for (const tab of this.#used.keys()) if (!open.has(tab)) this.#used.delete(tab);
        let next = Infinity;
        for (const tab of open) {
            // One a page opened by itself counts from when it's first seen.
            if (!this.#used.has(tab)) this.#used.set(tab, Date.now());
            const left = this.#kept.has(tab) || theirs.has(tab) ? this.#idle : /** @type {number} */ (this.#used.get(tab)) + this.#idle - Date.now();
            if (left > 0) next = Math.min(next, left);
            else await this.#close(tab);
        }
        if (next < Infinity) this.#sweep ??= setTimeout(() => void this.#tidy().catch(() => {}), next + 10).unref();
    }

    /** @param {string} address @param {string[]} [more] */
    #granted(address, more = []) {
        const url = new URL(address);
        try {
            checkSite(url, [...this.#allowed(), ...more]);
        } catch {
            if (url.protocol !== "https:" || url.port) throw new ProtocolError("failed", `the Hub's browser opens only https sites, on their usual port, not ${url.origin}`);
            throw new ProtocolError("not-granted", `this session holds no grant for ${url.hostname}`);
        }
    }

    /** @param {unknown} address @param {string[]} [more] */
    async #address(address, more) {
        if (typeof address !== "string" || !URL.canParse(address)) throw new ProtocolError("bad-request", "url: an https URL");
        this.#granted(address, more);
        await this.#resolve(new URL(address).hostname);
    }
}

/**
 * For `browserHost`: a session's code works in the tabs its browser tool
 * does. `tabs` holds each agent's by its session, a delegate's its own.
 * A call runs on a fork of the session, named under it. It can't tell when
 * its run is stopped, so it never waits for a tab the owner is using.
 */
export const browserOf = (/** @type {Tabs} */ tabs) => (/** @type {{ session: string }} */ { session }) => new Browser({
    status: "found",
    async call(op, args) {
        let name = session;
        while (name && !tabs.has(name)) name = name.slice(0, Math.max(0, name.lastIndexOf(".")));
        if (!name) throw new Error("a task's helper has no browser tabs: read the page first, and give the task its text");
        return /** @type {SessionTabs} */ (tabs.get(name)).port(undefined, false).call(op, args);
    },
});
