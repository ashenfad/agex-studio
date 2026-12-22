import { errorText } from "../errors.js";
import { readLocal, writeLocal } from "../local.js";
import { HubDrafts } from "./drafts.svelte.js";
import { HubSession } from "./hub-session.svelte.js";
import { ReplicaSync } from "./replica-sync.svelte.js";

/**
 * A Hub's sessions as the list shows them: those downloaded to this
 * device, newest first, and the rest, which stay on the Hub until asked
 * for. One stays open for the life of the page, so a message refused after
 * the person looked away still goes back to its own composer.
 */
export class HubSessions {
    sync;
    #drafts = new HubDrafts();
    /** @type {Map<string, HubSession>} */
    #open = new Map();
    #selected = $state("");
    /** The last download asked for opens when it's done, unless the
     *  person has gone to another session since. */
    #opening = "";

    constructor(sync = new ReplicaSync()) {
        this.sync = sync;
    }

    get name() { return this.sync.roster?.name || "the Hub"; }

    sessions = $derived.by(() => this.sync.copies.map((copy) => {
        const row = this.sync.roster?.sessions.find((s) => s.name === copy.name);
        return { name: copy.name, title: row?.title || copy.name, updatedAt: row?.updatedAt || copy.syncedAt };
    }).sort((a, b) => b.updatedAt - a.updatedAt));

    cloud = $derived.by(() => (this.sync.roster?.sessions ?? [])
        .filter((s) => !this.sync.copies.some((c) => c.name === s.name))
        .map(({ name, title, updatedAt }) => ({ name, title: title || name, updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt));

    /** The session looked at. */
    get current() {
        return this.sync.copies.some((c) => c.name === this.#selected) ? this.#session(this.#selected) : null;
    }

    /** @param {string} name */
    #session(name) {
        let session = this.#open.get(name);
        if (!session) {
            session = new HubSession(this, name, this.#drafts.get(this.sync.roster?.id ?? "", name));
            this.#open.set(name, session);
        }
        return session;
    }

    /** One looked at since the page loaded. @param {string} name */
    opened(name) { return this.#open.get(name); }

    get #lastKey() { return "agex-hub-session:" + this.sync.roster?.id; }

    /** @param {string} name */
    switchTo(name) {
        this.#opening = "";
        this.#selected = name;
        writeLocal(this.#lastKey, name);
    }

    /** The session looked at last time, or the newest. */
    restore() {
        if (this.current || !this.sessions.length) return;
        const last = readLocal(this.#lastKey);
        this.switchTo(this.sessions.find((s) => s.name === last)?.name ?? this.sessions[0].name);
    }

    /** Whether it opened, as the last one asked for. @param {string} name */
    async download(name) {
        this.#opening = name;
        try {
            await this.sync.download(name);
        } catch (error) {
            const title = this.cloud.find((s) => s.name === name)?.title ?? name;
            throw new Error(`Couldn’t download ${title}. ${errorText(error)}`);
        }
        if (this.#opening !== name) return false;
        this.switchTo(name);
        return true;
    }

    /** What a download's row says. @param {string} name */
    progress(name) {
        const done = this.sync.downloading[name];
        if (done === undefined) return undefined;
        return done === null ? "Waiting…" : `${Math.floor(done * 100)}%`;
    }

    /** After the Hub is forgotten: another's session may share a name. */
    clear() {
        this.#open.clear();
        this.#selected = this.#opening = "";
    }

    /** Drop the copy here. The Hub keeps the session. @param {string} name */
    async remove(name) {
        await this.sync.remove(name);
        this.#open.delete(name);
        if (this.#selected === name) this.#selected = "";
        this.restore();
    }
}
