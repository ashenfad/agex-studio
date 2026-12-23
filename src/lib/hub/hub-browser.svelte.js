import { errorText } from "../errors.js";
import { Film } from "./film.js";

/** @typedef {import("../../../headless/browser/views.js").ViewTab} ViewTab */
/** @typedef {{ data: Uint8Array, width: number, height: number, tab: number }} Picture */
/** A login, a CAPTCHA or the like that an agent waits for the person to do.
 *  @typedef {{ id: string, session: string, what: string, tab: number, answer(done: boolean): Promise<void> }} Handoff */

/**
 * The Hub's own browser, as this page sees and uses it. Its connection
 * lasts while a view of it shows. What's typed goes straight on to the
 * page, and is kept nowhere here.
 */
export class HubBrowser {
    /** Counts the asks to bring it forward, which the workbench follows. */
    asked = $state(0);
    /** @type {"away" | "starting" | "ready"} */
    status = $state("away");
    problem = $state("");
    /** Every tab there is. @type {ViewTab[]} */
    tabs = $state.raw([]);
    /** The session it's seen from, whose tabs show. */
    session = $state("");
    /** The tab looked at. @type {number | null} */
    current = $state(null);
    /** What the page's focused field takes, if it's one. @type {string | null} */
    typing = $state(null);
    /** @type {{ type: string, message: string, value: string } | null} */
    dialog = $state.raw(null);
    /** A list the page's own select offers.
     *  @type {{ label: string, options: { label: string, disabled: boolean, chosen: boolean, group?: string }[] } | null} */
    select = $state.raw(null);
    /** @type {Handoff | null} */
    handoff = $state.raw(null);
    /** Whether the current tab has been drawn. */
    drawn = $state(false);
    /** Draws a picture of a page of this size. @type {(picture: ImageBitmap | VideoFrame, width: number, height: number) => void} */
    ondraw = () => {};
    /** Each picture's number as it came, and that of the one that shows:
     *  they may be decoded out of turn. */
    #came = 0;
    #shown = 0;
    /** Whether a page that moves may come as video: not once this browser has failed to play it. */
    #video = true;
    /** @type {Film<{ at: number, width: number, height: number }>} */
    #film = new Film((frame, { at, width, height }) => { if (at > this.#shown) this.#show(frame, at, width, height); }, () => {
        this.#video = false;
        this.#watch();
    });

    #hub;
    /** Names this page to the Hub, so a tab taken over is still its own
     *  once it reconnects. */
    #device = crypto.randomUUID();
    /** @type {MessagePort | null} */
    #port = null;
    #opening = 0;
    /** @type {import("../../../extension/hub/view.js").Size | null} */
    #size = null;
    /** A tab to take over once it's there. */
    #taking = /** @type {number | null} */ (null);
    /** Whether the tabs there are haven't been told since it connected. */
    #fresh = false;
    /** What was looked at in each session. @type {Map<string, number | null>} */
    #last = new Map();
    /** The tab each popup looked at was opened from. @type {Map<number, number>} */
    #openers = new Map();
    #copies = 0;
    /** @type {Map<number, (text: string) => void>} */
    #copying = new Map();

    /** @param {import("./hub-sessions.svelte.js").HubSessions} hub */
    constructor(hub) {
        this.#hub = hub;
    }

    /** The Hub it's connected to, if that has one. */
    get remote() {
        const { remote } = this.#hub.sync;
        return remote?.capabilities.includes("browser") ? remote : null;
    }
    get available() { return this.remote !== null; }
    get tab() { return this.tabs.find(({ id }) => id === this.current) ?? null; }
    /** Whether the person's taps and keys go to the current tab: not while
     *  it's an agent's. */
    get usable() {
        const { tab } = this;
        return tab !== null && (tab.session === undefined || tab.shared !== undefined || tab.mine === true);
    }

    /** This session's tabs, its agents' and those opened from it; and one of
     *  another's while it's looked at. */
    get here() { return this.tabs.filter((tab) => tab.id === this.current || this.#belongs(tab)); }
    /** The rest. */
    get elsewhere() { return this.tabs.filter((tab) => tab.id !== this.current && !this.#belongs(tab)); }

    /** @param {ViewTab} tab */
    #belongs({ session, home }) {
        const of = session ?? home;
        return of !== undefined && (of === this.session || of.startsWith(this.session + "."));
    }

    /** What the session `tab` belongs to is called. @param {ViewTab | null} tab */
    ownerOf(tab) {
        const name = tab?.session ?? tab?.home;
        if (name === undefined) return "";
        return this.#hub.sessions.find((s) => name === s.name || name.startsWith(s.name + "."))?.title ?? "another session";
    }

    /** Seen from the session `name` now, on what was looked at there. @param {string} name */
    enter(name) {
        if (name === this.session) return;
        this.#last.set(this.session, this.current);
        this.session = name;
        const last = this.#last.get(name) ?? null;
        // Until the tabs are told, it's taken to be there still.
        this.look(last !== null && (this.status !== "ready" || this.#fresh || this.tabs.some(({ id }) => id === last)) ? last : this.#next());
    }

    /** Come forward in the session `name`, on `tab`, and in the person's hands if `take`.
     *  @param {string} name @param {number} tab @param {boolean} [take] */
    show(name, tab, take = false) {
        this.asked++;
        this.enter(name);
        this.look(tab);
        if (take) {
            this.#taking = tab;
            this.#takeDue();
        }
    }

    /** Keep a connection while a view of it shows. Call from an effect.
     *  @returns {() => void} */
    connect() {
        const { remote } = this;
        if (!remote) return () => {};
        const opening = ++this.#opening;
        this.status = "starting";
        this.problem = "";
        Promise.all([remote.browserPort(this.#device), Film.plays()]).then(([port, plays]) => {
            if (opening !== this.#opening) return port.close();
            this.#video &&= plays;
            this.#port = port;
            port.onmessage = ({ data }) => { if (this.#port === port) this.#heard(data); };
        }, (error) => {
            if (opening === this.#opening) this.#ended(errorText(error));
        });
        return () => {
            this.#opening++;
            this.#ended();
        };
    }

    /** @param {string} [problem] */
    #ended(problem = "") {
        const port = this.#port;
        this.#port = null;
        this.status = "away";
        if (problem) this.problem = problem;
        this.tabs = [];
        this.typing = this.dialog = this.select = null;
        this.drawn = false;
        this.#film.close();
        for (const give of this.#copying.values()) give("");
        this.#copying.clear();
        // Not every browser tells the other end that a port closed.
        port?.postMessage({ type: "disconnect", closed: true });
        port?.close();
    }

    /** @param {string} type @param {object} [rest] */
    #say(type, rest) { this.#port?.postMessage({ type, ...rest }); }

    /** @param {any} message */
    #heard(message) {
        const { type, tab } = message;
        if (type === "disconnect") this.#ended();
        else if (type === "ended") this.#ended("The Hub’s browser has closed.");
        else if (type === "failed") {
            if (message.fatal) this.#ended(message.text);
            else this.problem = message.text;
        } else if (type === "ready") {
            // Again, when the browser's extension has been away.
            this.status = "ready";
            this.problem = "";
            this.#fresh = true;
            this.#watch();
        } else if (type === "tabs") {
            // One just opened may not be in the list yet.
            const had = this.tab !== null || this.#fresh;
            this.#fresh = false;
            this.tabs = message.tabs;
            if (had && !this.tab) this.look(this.#next());
            this.#takeDue();
        } else if (type === "opened") {
            // Another session may show by now.
            if (message.session === this.session) this.look(tab);
            else this.#last.set(message.session, tab);
        }
        else if (type === "frame") void this.#draw(message);
        else if (type === "video") void this.#play(message);
        else if (type === "shared") this.#mention(message);
        else if (type === "unshared") this.#unmention(message.session, tab);
        else if (type === "copied") {
            this.#copying.get(message.request)?.(message.text);
            this.#copying.delete(message.request);
        } else if (type === "note") this.problem = message.text;
        else if (type === "popup") {
            this.#openers.set(tab, message.from);
            if (message.from === this.current) this.look(tab);
        } else if (tab !== this.current) return; // the rest is of the tab looked at
        else if (type === "focus") this.typing = message.kind;
        else if (type === "gone") {
            this.drawn = false;
            this.dialog = this.select = null;
            // The tab closed, as the list will say, or only its picture went.
            setTimeout(() => { if (this.current === tab && this.tab) this.#watch(); }, 500);
        } else if (type === "select") this.select = { label: message.label, options: message.options };
        else if (type === "dialog") this.dialog = message.dialog ? { type: message.dialog, message: message.message, value: message.value } : null;
    }

    /** What to look at once the current tab has closed: the one it was
     *  opened from, or the latest the person has in this session. */
    #next() {
        const from = this.current === null ? undefined : this.#openers.get(this.current);
        if (this.tabs.some(({ id }) => id === from)) return /** @type {number} */ (from);
        return this.tabs.findLast((tab) => this.#belongs(tab) && (tab.session === undefined || tab.shared !== undefined))?.id ?? null;
    }

    /** @param {Picture} picture */
    async #draw(picture) {
        try {
            if (picture.tab !== this.current) return;
            const at = ++this.#came;
            const { data, width, height } = picture;
            const bitmap = await createImageBitmap(new Blob([/** @type {Uint8Array<ArrayBuffer>} */ (data)], { type: "image/jpeg" })).catch(() => null);
            if (bitmap && at > this.#shown && picture.tab === this.current) this.#show(bitmap, at, width, height);
            bitmap?.close();
        } finally {
            // The next comes once this one shows.
            this.#say("taken");
        }
    }

    /** @param {Picture & { key: boolean, stamp: number, quiet?: boolean }} piece `quiet`: only for those after it to follow from */
    async #play(piece) {
        try {
            if (piece.tab !== this.current) return;
            const { width, height, quiet } = piece;
            await this.#film.push(piece, quiet ? undefined : { at: ++this.#came, width, height });
        } finally {
            this.#say("taken", { video: true });
        }
    }

    /** @param {ImageBitmap | VideoFrame} picture @param {number} at @param {number} width @param {number} height */
    #show(picture, at, width, height) {
        this.#shown = at;
        this.ondraw(picture, width, height);
        this.drawn = true;
    }

    #takeDue() {
        const tab = this.#taking;
        if (tab === null || this.status !== "ready" || !this.tabs.some(({ id }) => id === tab)) return;
        this.#taking = null;
        this.#say("take", { tab });
    }

    /** @param {number | null} tab */
    look(tab) {
        if (tab !== this.current) {
            this.typing = this.dialog = this.select = null;
            this.drawn = false;
            this.#film.close();
        }
        this.current = tab;
        this.problem = "";
        this.#watch();
    }

    /** The room there is for a page, or null while none can be seen.
     *  @param {import("../../../extension/hub/view.js").Size | null} size */
    resize(size) {
        if (JSON.stringify(size) === JSON.stringify(this.#size)) return;
        this.#size = size;
        this.#watch();
    }

    #watch() {
        if (this.#size) this.#say("show", { tab: this.current, size: { ...this.#size, video: this.#video } });
        else this.#say("show", { tab: null, size: null });
    }

    /** @param {object} input */
    send(input) {
        if (this.usable && this.current !== null) this.#say("input", { tab: this.current, input });
    }

    /** What's selected in the page. @returns {Promise<string>} */
    copy() {
        if (!this.#port || !this.usable) return Promise.resolve("");
        const request = ++this.#copies;
        return new Promise((resolve) => {
            this.#copying.set(request, resolve);
            this.#say("copy", { request });
        });
    }

    /** @param {boolean} accept @param {string} [text] */
    answer(accept, text) {
        this.dialog = null;
        this.#say("dialog", { accept, ...(text !== undefined && { text }) });
    }

    /** @param {number | null} index */
    choose(index) {
        this.select = null;
        this.send({ kind: "choose", index });
    }

    /** @param {string} url */
    open(url) {
        this.problem = "";
        this.#say("open", { url, session: this.session });
    }

    /** Look at a tab from elsewhere. One of the person's own comes to this
     *  session; an agent's or a shared one stays that session's. @param {ViewTab} tab */
    bring(tab) {
        if (tab.session === undefined) this.#say("bring", { tab: tab.id, session: this.session });
        this.look(tab.id);
    }

    /** @param {string} to an address, or `back`, `forward` or `reload` */
    go(to) {
        this.problem = "";
        if (this.current !== null) this.#say("go", { tab: this.current, to });
    }

    /** @param {number} tab */
    close(tab) { this.#say("close", { tab }); }
    take() { if (this.current !== null) this.#say("take", { tab: this.current }); }
    give() { if (this.current !== null) this.#say("give", { tab: this.current }); }

    /** @param {string} session @param {boolean} acts */
    share(session, acts) {
        const { tab } = this;
        if (!tab) return;
        if (tab.shared === undefined) return this.#say("share", { tab: tab.id, session, acts });
        this.#say("mode", { tab: tab.id, session, acts });
        this.#mention({ tab: tab.id, session, domain: tab.shared, acts });
    }

    unshare() {
        const { tab } = this;
        if (tab?.shared !== undefined) this.#say("unshare", { tab: tab.id, session: tab.session });
    }

    /** The session's next message says what was shared with it.
     *  @param {{ tab: number, session: string, domain: string, acts: boolean }} share */
    #mention({ tab, session: name, domain, acts }) {
        const session = this.#hub.opened(name);
        const at = this.tabs.find(({ id }) => id === tab);
        if (!session || !at) return;
        session.sharedTabs = [...session.sharedTabs.filter((s) => s.tab !== tab), { tab, title: at.title, url: at.url, domain, acts }];
    }

    /** @param {string} name @param {number} tab */
    #unmention(name, tab) {
        const session = this.#hub.opened(name);
        if (session) session.sharedTabs = session.sharedTabs.filter((s) => s.tab !== tab);
    }
}
