import { errorText } from "../errors.js";
import { readLocalJson, writeLocalJson } from "../local.js";

/** @typedef {import("../model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {import("../model-catalog.js").ModelSource} ModelSource */

/** The model of each session of the last Hub, so it shows before the page
 *  connects. */
const KEPT = "agex-hub-models";

/** What each connection has listed. @type {WeakMap<object, Map<string, Promise<CatalogModel[]>>>} */
const lists = new WeakMap();

/**
 * The model a Hub's session runs on, and changing it.
 *
 * @implements {ModelSource}
 */
export class SessionModel {
    #session;
    #hub;
    /** As the Hub last said. @type {import("./remote.js").ModelOptions | null} */
    #options = $state.raw(null);
    /** Counts what was asked, so an earlier answer never lands on a later one. */
    #asked = 0;
    note = "For this session’s next turns and its scheduled work.";

    /** @param {Pick<import("./hub-session.svelte.js").HubSession, "name" | "remote" | "offline" | "busy">} session
     *  @param {{ readonly id: string, readonly sessions: readonly { name: string }[] }} hub */
    constructor(session, hub) {
        this.#session = session;
        this.#hub = hub;
    }

    get planSource() {
        const { remote } = this.#session;
        return remote?.capabilities.includes("chatgpt") ? remote : null;
    }
    get providers() { return this.#options?.providers ?? []; }
    /** Whether the Hub can run it, until it says otherwise. */
    get available() { return this.#options?.available ?? true; }
    // Older Hubs cannot distinguish a pin matching the default from inheritance.
    get inherited() { return this.#options?.inherited; }
    defaultLabel = "Hub default";
    get folding() {
        return this.#session.remote?.capabilities.includes("autoFold") ? this.#options?.folding : undefined;
    }
    get defaultModel() { return this.#options?.defaultModel ?? ""; }
    get current() { return this.#options?.current ?? this.#kept()[this.#session.name] ?? ""; }

    /** Why it can't change now, or empty. */
    get why() {
        const { remote, offline, busy } = this.#session;
        if (!remote) return offline ? "Reconnect to the Hub to change the model." : "Connecting to the Hub…";
        if (!remote.capabilities.includes("models")) return "This Hub doesn’t let a device change the model.";
        return busy ? "The model can change once this turn ends." : "";
    }

    /** @returns {Record<string, string>} */
    #kept() {
        const kept = readLocalJson(KEPT);
        return kept?.hub === this.#hub.id && kept.models ? kept.models : {};
    }

    /** @param {import("./remote.js").ModelOptions} options */
    #take(options) {
        this.#options = options;
        const { name } = this.#session;
        const models = this.#kept();
        if (models[name] === options.current) return;
        const known = new Set(this.#hub.sessions.map((session) => session.name));
        writeLocalJson(KEPT, { hub: this.#hub.id, models: { ...Object.fromEntries(Object.entries(models).filter(([of]) => known.has(of))), [name]: options.current } });
    }

    async refresh() {
        const { remote, name } = this.#session;
        if (!remote?.capabilities.includes("models")) return;
        const mine = ++this.#asked;
        const options = await remote.modelOptions(name);
        if (mine === this.#asked) this.#take(options);
    }

    /** @param {string} provider @returns {Promise<CatalogModel[]>} */
    async list(provider) {
        const { remote } = this.#session;
        if (!remote?.capabilities.includes("catalog")) return [];
        if (provider === "chatgpt" && this.planSource) return this.#listed(provider, await remote.modelList(provider));
        const listed = lists.get(remote) ?? new Map();
        lists.set(remote, listed);
        if (!listed.has(provider)) {
            const asked = remote.modelList(provider);
            listed.set(provider, asked);
            asked.catch(() => listed.delete(provider));
        }
        return this.#listed(provider, await listed.get(provider));
    }

    /** A list can supply the Hub's first window measurement for this model.
     * Re-read the authoritative policy without superseding an edit.
     * @param {string} provider @param {CatalogModel[]} rows */
    async #listed(provider, rows) {
        const { remote, name } = this.#session;
        const policy = this.folding;
        if (remote && policy && this.current.startsWith(provider + ":")) {
            const id = this.current.slice(provider.length + 1);
            if ((rows.find(row => row.id === id)?.context ?? null) !== policy.window) {
                const previous = this.#options;
                const options = await remote.modelOptions(name).catch(() => null);
                if (options && previous === this.#options && remote === this.#session.remote) this.#take(options);
            }
        }
        return rows;
    }

    /** @param {number | null} budget */
    async chooseFold(budget) {
        const { remote, name } = this.#session;
        if (!this.folding || !remote || !this.#options) throw new Error("Auto-fold settings unavailable.");
        const mine = ++this.#asked;
        try {
            const options = await remote.chooseFold(name, budget, this.#options.revision, crypto.randomUUID());
            if (mine === this.#asked) this.#take(options);
        } catch (error) {
            await this.refresh().catch(() => {});
            if (this.folding?.override === budget) return;
            throw error;
        }
    }

    /** @param {string | null} spec  `provider:model`, or null to follow the default */
    async choose(spec) {
        const { remote, name } = this.#session;
        if (!remote || !this.#options) throw new Error("Reconnect to the Hub to change the model.");
        if (spec === null && this.inherited === undefined) throw new Error("This Hub cannot reset model choices.");
        const mine = ++this.#asked;
        try {
            const options = await remote.chooseModel(name, spec, this.#options.revision, crypto.randomUUID());
            if (mine === this.#asked) this.#take(options);
        } catch (error) {
            // A change refused may be one made elsewhere, and one whose
            // answer was lost may have been made.
            await this.refresh().catch(() => {});
            if (spec === null ? this.inherited : this.current === spec && !this.inherited) return;
            const text = errorText(error);
            throw new Error(text.startsWith("The model choice changed") ? "The model was changed somewhere else. Choose again." : text);
        }
    }
}
