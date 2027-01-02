// The owner looking at the Hub's own browser from a device, and using it: a
// port of the device's own (`browserPort` in `protocol.js`), whose messages
// are checked here before they reach the browser (`extension/hub/view.js`).
//
// What the owner types is passed on and kept nowhere: not in a session, a
// log or an error.
import { errorText } from "../../src/lib/errors.js";

/** How long an agent's tab stays the owner's once their device is out of
 *  reach: they may have left it to fetch a code. */
const AWAY_MS = 2 * 60_000;
const TEXT_MAX = 100_000;
const SIDE_MAX = 4096;
/** Tabs of the owner's own at once. */
const OWN_MAX = 20;
/** The editing commands a key may stand for, on whatever system each end has. */
const COMMANDS = /^(selectAll|undo|redo|cut|(move|delete)(Word|To|Left|Right|Up|Down|Beginning|End|Of|Line|Document|Backward|Forward|AndModifySelection)+)$/;

/** @typedef {import("./tabs.js").SessionTabs} SessionTabs */
/** @typedef {import("../../extension/hub/view.js").Size} Size */
/** A tab as the owner is shown it. `session`: whose agent's it is, or whom
 *  it's shared with. `home`: the session one of the owner's own was opened
 *  from, which shows it. `mine`: this device has taken it over from the agent.
 * @typedef {{
 *   id: number, url: string, title: string, loading: boolean, session?: string, home?: string, working?: boolean,
 *   mine?: boolean, taken?: boolean, shared?: string, acts?: boolean
 * }} ViewTab */

const number = (/** @type {unknown} */ value, min = -1e6, max = 1e6) => typeof value === "number" && value >= min && value <= max;
const whole = (/** @type {unknown} */ value, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(value) && number(value, min, max);
const words = (/** @type {unknown} */ value, max = 100) => typeof value === "string" && value.length <= max;

/** @param {any} size @returns {Size | null} */
function sizeOf(size) {
    if (size === null) return null;
    if (!whole(size?.width, 50, SIDE_MAX) || !whole(size.height, 50, SIDE_MAX) || !number(size.scale, 0.5, 4) || typeof size.touch !== "boolean") throw new Error("invalid size");
    const { width, height, scale, touch, video } = size;
    return { width, height, scale, touch, video: video === true };
}

/** Only what a pointer or a keyboard can say. @param {any} input */
export function inputOf(input) {
    const { kind } = input ?? {};
    const modifiers = input?.modifiers ?? 0;
    const point = (/** @type {any} */ at) => number(at?.x) && number(at.y);
    if (!whole(modifiers, 0, 15)) throw new Error("invalid input");
    if (kind === "mouse" && ["move", "down", "up", "wheel"].includes(input.type) && point(input)) {
        const { type, x, y, buttons = 0, clicks = 0, dx = 0, dy = 0 } = input;
        if ([0, 1].includes(buttons) && whole(clicks, 0, 3) && number(dx) && number(dy)) return { kind, type, x, y, buttons, clicks, dx, dy, modifiers };
    } else if (kind === "touch" && ["start", "move", "end", "cancel"].includes(input.type) && Array.isArray(input.points) && input.points.length <= 5) {
        if (input.points.every((/** @type {any} */ at) => point(at) && whole(at.id, 0, 100))) {
            return { kind, type: input.type, points: input.points.map((/** @type {any} */ { x, y, id }) => ({ x, y, id })), modifiers };
        }
    } else if (kind === "tap" && point(input)) return { kind, x: input.x, y: input.y };
    else if (kind === "key" && ["down", "up"].includes(input.type) && words(input.key) && words(input.code) && whole(input.vk, 0, 255)) {
        const { type, key, code, vk, text = "", repeat = false, commands } = input;
        if (words(text, 10) && typeof repeat === "boolean" && (commands === undefined || (Array.isArray(commands) && commands.length <= 2 && commands.every((each) => COMMANDS.test(each))))) {
            return { kind, type, key, code, vk, text, repeat, modifiers, ...(commands && { commands }) };
        }
    } else if (kind === "text" && words(input.text, TEXT_MAX)) return { kind, text: input.text };
    else if (kind === "choose" && (input.index === null || whole(input.index, 0, 10_000))) return { kind, index: input.index };
    throw new Error("invalid input");
}

/** An address the owner may send a tab to. @param {unknown} address */
function addressOf(address) {
    const url = typeof address === "string" && address.length <= 8192 && URL.canParse(address) ? new URL(address) : null;
    if (url?.protocol !== "https:" || url.username || url.password) throw new Error("The Hub’s browser opens only https sites.");
    return url.href;
}

export class BrowserViews {
    #browser;
    #sessions;
    #nameOf;
    #away;
    /** Agents' tabs in the owner's hands: which device has each, and when it
     *  goes back should that device not show it.
     *  @type {Map<number, { device: string, back: PromiseWithResolvers<void>, leaving?: NodeJS.Timeout }>} */
    #taken = new Map();
    /** @type {Map<number, Set<(reason: string) => void>>} */
    #recordings = new Map();

    /** A recording stops even on a takeover shorter than its frame interval.
     * @param {number} tab @param {(reason: string) => void} interrupt */
    recording(tab, interrupt) {
        if (this.#taken.has(tab) || this.#asked.has(tab)) throw new Error("the person is using this tab");
        const active = this.#recordings.get(tab) ?? new Set();
        this.#recordings.set(tab, active);
        active.add(interrupt);
        return () => {
            active.delete(interrupt);
            if (!active.size) this.#recordings.delete(tab);
        };
    }

    /** @param {number} tab */
    #interrupt(tab) {
        for (const stop of this.#recordings.get(tab) ?? []) stop("the person took over this tab");
    }

    /** Tabs an agent asked the owner to take over, until they say they're
     *  done, and who hears that they have. @type {Map<number, () => void>} */
    #asked = new Map();
    /** Taking and giving back a tab, one at a time. @type {Map<number, Promise<unknown>>} */
    #turns = new Map();
    /** The tab each popup of the owner's was opened from: a sign-in may go
     *  by one. @type {Map<number, number>} */
    #openers = new Map();
    /** The session each of the owner's own tabs was opened from. @type {Map<number, string>} */
    #homes = new Map();
    /** @typedef {{ device: string, showing: number | null, event(event: any): void, linked(): void, ended(): void }} View
     *  @type {Map<string, View>} */
    #views = new Map();
    #closed = false;

    /** @param {import("./own-browser.js").OwnBrowser} browser
     *  @param {{ sessions: Map<string, SessionTabs>, nameOf: (key: string) => string | undefined, away?: number }} options
     *    `sessions`: each session's own tabs; `nameOf`: whose an agent's tab is, by its key in the browser */
    constructor(browser, { sessions, nameOf, away = AWAY_MS }) {
        this.#browser = browser;
        this.#sessions = sessions;
        this.#nameOf = nameOf;
        this.#away = away;
        browser.onEvent = (event) => {
            if (event.event === "linked") return void this.#linked().catch(() => {});
            if (event.event === "popup") this.#openers.set(event.tab, event.from);
            if (event.view !== undefined) this.#views.get(event.view)?.event(event);
            else for (const view of this.#views.values()) view.event(event);
        };
        browser.onEnd = () => {
            this.#openers.clear();
            this.#homes.clear();
            for (const tab of [...this.#taken.keys()]) this.#returned(tab);
            for (const view of [...this.#views.values()]) view.ended();
        };
    }

    /** The extension joined, maybe after a break, which ends its views and
     *  may have lost whose hands each tab is in. */
    async #linked() {
        for (const view of this.#views.values()) view.linked();
        /** @type {any[]} */
        const tabs = await this.#browser.call("viewTabs");
        const driven = tabs.flatMap(({ id, driven }) => driven ? [id] : []);
        await Promise.all([...new Set([...this.#taken.keys(), ...driven])].map((tab) =>
            this.#inTurn(tab, () => this.#browser.call("viewTake", { tab, on: this.#taken.has(tab) }))));
    }

    /** @template T @param {number} tab @param {() => Promise<T>} work @returns {Promise<T>} */
    #inTurn(tab, work) {
        const run = (this.#turns.get(tab) ?? Promise.resolve()).then(work);
        const done = run.catch(() => {}).then(() => { if (this.#turns.get(tab) === done) this.#turns.delete(tab); });
        this.#turns.set(tab, done);
        return run;
    }

    /** Resolves once `tab` is the agent's to work in. @param {number} tab @param {AbortSignal} [signal] */
    async free(tab, signal) {
        for (let taken; (taken = this.#taken.get(tab));) {
            const { promise, reject } = /** @type {PromiseWithResolvers<never>} */ (Promise.withResolvers());
            const stop = () => reject(signal?.reason);
            signal?.throwIfAborted();
            signal?.addEventListener("abort", stop);
            try {
                await Promise.race([taken.back.promise, promise]);
            } finally {
                signal?.removeEventListener("abort", stop);
            }
        }
    }

    /** @param {number} tab */
    #returned(tab) {
        const taken = this.#taken.get(tab);
        this.#taken.delete(tab);
        clearTimeout(taken?.leaving);
        taken?.back.resolve();
    }

    /** `ask`, the owner's hands wanted on `tab` until it's answered. It's
     *  the agent's again after. `taken` hears that they took it over.
     *  @template T @param {number} tab @param {() => Promise<T>} ask @param {() => void} taken */
    async asking(tab, ask, taken) {
        this.#interrupt(tab);
        this.#asked.set(tab, taken);
        try {
            return await ask();
        } finally {
            this.#asked.delete(tab);
            await this.#give(tab);
        }
    }

    /** Whether the device that took `tab` over shows it, or a popup from it. @param {number} tab */
    #shown(tab) {
        const device = this.#taken.get(tab)?.device;
        return [...this.#views.values()].some((view) => {
            if (view.device !== device) return false;
            let at = view.showing ?? undefined;
            while (at !== undefined && at !== tab) at = this.#openers.get(at);
            return at === tab;
        });
    }

    /** Give back in a while what no device that took it over still shows. */
    #watched() {
        for (const [tab, taken] of this.#taken) {
            if (this.#asked.has(tab) || this.#shown(tab)) {
                clearTimeout(taken.leaving);
                delete taken.leaving;
            } else taken.leaving ??= setTimeout(() => void this.#give(tab), this.#away).unref();
        }
    }

    /** @param {number} tab @param {string} device */
    #take(tab, device) {
        return this.#inTurn(tab, async () => {
            this.#interrupt(tab);
            const taken = this.#taken.get(tab);
            if (taken) taken.device = device;
            else {
                this.#taken.set(tab, { device, back: /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers()) });
                try {
                    await this.#browser.call("viewTake", { tab, on: true });
                } catch (error) {
                    await this.#letGo(tab);
                    throw error;
                }
            }
            this.#asked.get(tab)?.();
            this.#watched();
        });
    }

    /** @param {number} tab */
    #give(tab) {
        return this.#inTurn(tab, async () => { if (this.#taken.has(tab)) await this.#letGo(tab); });
    }

    /** @param {number} tab */
    async #letGo(tab) {
        // The tab may have closed, which ends it too.
        if (this.#browser.started) await this.#browser.call("viewTake", { tab, on: false }).catch(() => {});
        this.#returned(tab);
    }

    /** A device's view of the browser, which it starts.
     *  @param {MessagePort} port @param {string} device names the page, so it finds what it had taken over */
    open(port, device) {
        if (this.#closed) throw new Error("managed browser is closed");
        const id = crypto.randomUUID();
        let over = false;
        /** @type {View} */
        const view = {
            device, showing: null, event: (event) => onEvent(event), ended: () => ended(),
            linked() {
                view.showing = null;
                void begin().catch((error) => say({ type: "failed", text: errorText(error) }));
            },
        };
        /** @param {object} message */
        const say = (message) => { if (!over) port.postMessage(message); };
        const call = (/** @type {string} */ op, args = {}) => this.#browser.call(op, { view: id, ...args });

        const homes = this.#homes;
        const give = (/** @type {number} */ tab) => this.#give(tab);
        const close = () => {
            if (over) return;
            over = true;
            this.#views.delete(id);
            this.#watched();
            port.onmessage = null;
            port.close();
            if (this.#browser.started) void call("viewEnd").catch(() => {});
        };
        const ended = () => {
            say({ type: "ended" });
            close();
        };

        const list = async () => {
            /** @type {any[]} */
            const tabs = await call("viewTabs");
            const ids = new Set(tabs.map((tab) => tab.id));
            for (const tab of [...this.#taken.keys()]) if (!ids.has(tab)) this.#returned(tab);
            const names = new Map(tabs.flatMap(({ id, session }) => session === undefined ? [] : [[id, this.#nameOf(session) ?? ""]]));
            say({ type: "tabs", tabs: tabs.map(({ session: _, driven, ...tab }) => {
                const taken = this.#taken.get(tab.id);
                const session = names.get(tab.id);
                const from = this.#openers.get(tab.id);
                // A popup is where the tab it came from is.
                if (from !== undefined && !this.#homes.has(tab.id)) {
                    const home = this.#homes.get(from) ?? names.get(from);
                    if (home) this.#homes.set(tab.id, home);
                }
                const home = this.#homes.get(tab.id);
                return { ...tab, ...(session !== undefined && { session }), ...(home !== undefined && { home }), ...(taken && { taken: true, mine: taken.device === device }) };
            }) });
        };

        /** @param {any} event */
        const onEvent = ({ event, view: _, ...rest }) => {
            if (event === "tabs") void list().catch(() => {});
            else if (event === "frame" || event === "video") say({ type: event, ...rest, data: new Uint8Array(Buffer.from(rest.data, "base64")) });
            else {
                if (event === "gone" && rest.tab === view.showing) view.showing = null;
                say({ ...rest, type: event, ...(event === "dialog" && { dialog: rest.type }) });
                if (event === "popup") void list().catch(() => {});
            }
        };

        /** The session's tabs, for a share with it. @param {unknown} name */
        const tabsOf = (name) => {
            const tabs = this.#sessions.get(/** @type {string} */ (name));
            if (!tabs) throw new Error("Open the session first.");
            return tabs;
        };
        /** A tab of the owner's own, or in their hands on this device: not one an agent has. @param {number} tab */
        const ours = (tab) => {
            const taken = this.#taken.get(tab);
            if (taken && taken.device !== device) throw new Error("Another device of yours is using this tab.");
        };

        /** Put an agent's tab in the owner's hands. Any other is theirs as it is.
         *  @param {number} tab */
        const take = async (tab) => {
            /** @type {any[]} */
            const tabs = await call("viewTabs");
            const found = tabs.find(({ id: each }) => each === tab);
            if (!found) throw new Error("That tab has closed.");
            if (found.session !== undefined && found.shared === undefined) await this.#take(tab, device);
        };

        /** @type {Record<string, (message: any) => unknown>} */
        const handlers = {
            show: async ({ tab, size }) => {
                if (tab !== null && !whole(tab)) throw new Error("invalid tab");
                const box = sizeOf(size ?? null);
                view.showing = tab;
                this.#watched();
                try {
                    await call("viewShow", { tab, size: box });
                } catch (error) {
                    // One that hangs is still what's looked at, should it go on.
                    if (view.showing === tab && error?.code !== "timeout") view.showing = null;
                    this.#watched();
                    throw error;
                }
            },
            taken: ({ video }) => call("viewAck", video === true ? { video } : {}),
            input({ tab, input }) {
                if (!whole(tab) || tab !== view.showing) return;
                const checked = inputOf(input);
                ours(tab);
                return call("viewInput", { tab, input: checked });
            },
            async copy({ request }) {
                if (!whole(request)) throw new Error("invalid request");
                say({ type: "copied", request, text: String(await call("viewCopy")).slice(0, TEXT_MAX) });
            },
            dialog: ({ accept, text }) => call("viewDialog", { accept: accept === true, ...(words(text, TEXT_MAX) && { text }) }),
            async open({ url, session }) {
                if (session !== undefined && !words(session, 200)) throw new Error("invalid session");
                /** @type {any[]} */
                const tabs = await call("viewTabs");
                if (tabs.filter(({ session }) => session === undefined).length >= OWN_MAX) throw new Error("Close a tab first: many are open.");
                const { tab } = await call("viewOpen", { url: addressOf(url) });
                if (session !== undefined) homes.set(tab, session);
                await list();
                say({ type: "opened", tab, session });
            },
            /** One of the owner's own, brought to another session. */
            async bring({ tab, session }) {
                if (!whole(tab) || !words(session, 200)) throw new Error("invalid tab");
                homes.set(tab, session);
                await list();
            },
            go({ tab, to }) {
                if (!whole(tab)) throw new Error("invalid tab");
                ours(tab);
                return call("viewGo", { tab, to: ["back", "forward", "reload"].includes(to) ? to : addressOf(to) });
            },
            close({ tab }) {
                if (!whole(tab)) throw new Error("invalid tab");
                return call("viewClose", { tab });
            },
            async take({ tab }) {
                if (!whole(tab)) throw new Error("invalid tab");
                await take(tab);
                await list();
            },
            async give({ tab }) {
                ours(tab);
                await give(tab);
                await list();
            },
            async share({ tab, session, acts }) {
                if (!whole(tab)) throw new Error("invalid tab");
                const domain = await tabsOf(session).share(tab, acts === true);
                await list();
                say({ type: "shared", tab, session, domain, acts: acts === true });
            },
            async mode({ tab, session, acts }) {
                await tabsOf(session).shareMode(tab, acts === true);
                await list();
            },
            async unshare({ tab, session }) {
                await tabsOf(session).unshare(tab);
                await list();
                say({ type: "unshared", tab, session });
            },
        };

        port.onmessage = async ({ data }) => {
            if (data?.closed || data?.type === "disconnect") return close();
            if (over || !Object.hasOwn(handlers, data?.type)) return;
            try {
                // Shared tabs are already in the owner's hands. Stop before
                // input or a change of access, even without an explicit take.
                if (["input", "go", "close", "unshare", "mode"].includes(data.type)) this.#interrupt(data.tab);
                await handlers[data.type](data);
            } catch (error) {
                say({ type: "failed", text: errorText(error) });
            }
        };
        port.addEventListener("close", close, { once: true });
        const begin = async () => {
            await this.#browser.call("viewStart", { view: id });
            if (over) return void call("viewEnd").catch(() => {});
            this.#views.set(id, view);
            say({ type: "ready", window: this.#browser.window });
            await list();
        };
        void begin().catch((error) => {
            say({ type: "failed", text: errorText(error), fatal: true });
            close();
        });
        return close;
    }

    close() {
        this.#closed = true;
        for (const view of [...this.#views.values()]) view.ended();
        for (const tab of [...this.#taken.keys()]) this.#returned(tab);
    }
}
