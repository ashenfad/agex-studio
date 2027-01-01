import { untrack } from "svelte";
import { dbError } from "../app-db-bridge.js";
import { appDigest } from "../app-files.js";
import { NO_HUB_KEYS } from "../app-fetch.js";
import { actOnPreview } from "../live-app.js";
import { appNotify } from "../notify.js";
import { appPortClient } from "./app-port.js";
import { serveLivePort } from "./live-port.js";
import { SessionDb } from "./session-db.js";

/** @typedef {import("./app-port.js").AppQuestion} AppQuestion */

const OFFLINE = "The Hub is offline. Reconnect to use the model.";
const OLD = "This Hub is an earlier version. Restart it on the latest one to use the app’s data and model here.";

/** What a session's app keeps on this device is under. No local session's
 *  name starts like it. @param {string} hubId @param {string} session */
export const appStorageName = (hubId, session) => `@hub:${hubId}:${session}`;

/** @typedef {import("../app-host.js").AppHost} AppHost */

/**
 * The app of a session a Hub runs, shown from the copy on this device. It
 * works on a copy of its database, so both are here offline. Its agent
 * runs on the Hub, which the preview's questions come from.
 *
 * @implements {AppHost}
 */
export class HubApp {
    changes = $state.raw({ count: 0, id: /** @type {string | null} */ (null), cause: /** @type {const} */ ("sync") });
    /** The revision shown. It waits for a turn to end. */
    #head = $state("");
    #detail = $state("");
    /** @type {AppQuestion | null} */
    #question = $state.raw(null);
    /** The data changed, and a turn may change it more. */
    #due = $state(false);
    /** The app as last read, for the agent to know which it acts on. */
    #read = "";
    #session;
    #library;
    #db;
    /** @type {ReturnType<typeof appPortClient> | null} */
    #calls = null;

    /** @param {import("./hub-session.svelte.js").HubSession} session
     *  @param {string} hubId @param {() => import("./replica-sync.svelte.js").Library | null} library */
    constructor(session, hubId, library) {
        this.#session = session;
        this.#library = library;
        this.name = appStorageName(hubId, session.name);
        this.#db = new SessionDb(hubId, session.name, {
            changed: () => { this.#due = true; },
            problem: (detail) => { this.#detail = detail; },
        });
    }

    /** From an effect, for as long as the preview shows. */
    open() {
        const session = this.#session;
        session.showing = this;
        $effect(() => {
            if (session.busy) return;
            this.#head = session.head;
            if (this.#due) untrack(() => {
                this.#due = false;
                this.changes = { ...this.changes, count: this.changes.count + 1 };
            });
        });
        $effect(() => {
            const { remote } = session;
            if (!remote?.capabilities.includes("apps")) return;
            let active = true;
            void remote.appPort(session.name).then(async (port) => {
                const calls = appPortClient(port, { onQuestion: (question) => { if (active) this.#question = question; } });
                if (!active) return calls.close();
                this.#calls = calls;
                // Reconnect may already be sending this app's changes.
                // Follow the database once it finishes, even on failure.
                const pending = session.pendingEdits(remote);
                if (pending) await pending.catch(() => {});
                if (active) this.#db.connect(remote, calls);
            }).catch((error) => console.warn("the app couldn't reach its Hub:", error));
            return () => {
                active = false;
                this.#question = null;
                this.#db.disconnect();
                this.#calls?.close();
                this.#calls = null;
            };
        });
        // What the agent does in the app while it's open here.
        $effect(() => {
            const { remote } = session;
            if (!remote?.capabilities.includes("live")) return;
            let active = true;
            /** @type {(() => void) | undefined} */
            let close;
            void remote.livePort(session.name).then((port) => {
                close = serveLivePort(port, { act: (actions, signal) => actOnPreview(this.name, actions, signal), app: () => this.#read });
                if (!active) close();
            }).catch((error) => console.warn("the agent can't see this app:", error));
            return () => {
                active = false;
                close?.();
            };
        });
        return () => {
            if (session.showing === this) session.showing = null;
            void this.#db.close().catch((error) => console.warn("closing the app's data failed:", error));
        };
    }

    /** Send on this preview's port only if it is ready on this connection.
     *  @param {import("./remote.js").RemoteHub} remote */
    sendEdits(remote) { return this.#db.connectedTo(remote) ? this.#db.sync() : null; }

    /** A turn begun since holds back what the last one changed too: the
     *  copy here has its files as it writes them. */
    watch() {
        void this.#head;
        return this.#session.busy && this.#read !== "";
    }

    async read() {
        const library = this.#library();
        const { name } = this.#session;
        try {
            const read = await library?.app(name) ?? null;
            if (read) this.#read = appDigest(read.app);
            return read;
        } catch (error) {
            // Deleted or removed as it was read, and about to go from here.
            if (!(await library?.downloads().catch(() => []))?.some((copy) => copy.name === name)) return null;
            throw error;
        }
    }

    async databaseId() { return null; }

    get #old() {
        const { remote } = this.#session;
        return remote !== null && !remote.capabilities.includes("apps");
    }

    /** @param {string} type @param {unknown} args @param {Parameters<ReturnType<typeof appPortClient>["request"]>[2]} [options] */
    async #ask(type, args, options) {
        if (!this.#calls) throw new Error(this.#old ? OLD : OFFLINE);
        return this.#calls.request(type, args, options);
    }

    /** @param {Record<string, any>} data */
    async db(data) {
        if (this.#old) return { type: "agex-db-result", id: data.id, value: null, error: dbError(new Error(OLD)) };
        return this.#db.answer(data);
    }

    /** The copy here leaves the cache out. @param {string} key */
    async cache(key) {
        if (!this.#calls && !this.#old) throw new Error("The Hub is offline. Reconnect to read the session’s cache.");
        return this.#ask("cache", { key });
    }

    /** @param {{ spec: unknown, inputs: unknown }} call
     *  @param {import("../app-needs.js").AppNeeds} _needs @param {AbortSignal} signal */
    task(call, _needs, signal) { return this.#ask("task", call, { signal }); }

    /** @returns {import("../app-model.js").ModelRunner} */
    model() { return (call, options) => this.#ask("model", call, options); }

    /** @returns {import("../app-fetch.js").FetchAnswer} */
    fetch() { return () => Promise.reject(new Error(NO_HUB_KEYS)); }
    needs = null;

    /** In this browser, which is what allows them. @param {Record<string, any>} data */
    notify(data) { return appNotify({ place: "hub", session: this.#session.name, title: String(data.title ?? ""), body: String(data.body ?? "") }); }

    get asking() { return this.#question !== null && this.#question.kind !== "stopped"; }

    /** @returns {import("../app-host.js").CallsQuestion | null} */
    get calls() {
        const question = this.#question;
        if (!question) return null;
        const answer = (/** @type {boolean} */ yes) => void this.#ask("answer", { yes }).catch((error) => console.warn("the answer didn't reach the Hub:", error));
        return { ...question, goOn: () => answer(true), stop: () => answer(false) };
    }

    /** @returns {import("../app-host.js").DataProblem | null} */
    get problem() {
        return this.#detail ? { detail: this.#detail, save: () => this.#db.exportEdits(), resume: () => this.#db.resume() } : null;
    }
}
