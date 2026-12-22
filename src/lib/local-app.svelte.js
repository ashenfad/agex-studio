import { appDbs } from "./app-db-clients.js";
import { answerDb, mayHaveWritten } from "./app-db-bridge.js";
import { answerFetch } from "./app-fetch.js";
import { readApp } from "./app-files.js";
import { needsAsk } from "./app-needs-ask.svelte.js";
import { appAgent } from "./app-tasks.svelte.js";
import { dbRestores } from "./db-restore.svelte.js";
import { appNotify } from "./notify.js";
import { studio } from "./studio.svelte.js";
import { sync } from "./sync.svelte.js";
import { vault } from "./vault.svelte.js";

/** @typedef {import("./app-host.js").AppHost} AppHost */

/**
 * The app of a session this page runs, on the session's own database and
 * the viewer's model, keys and notifications.
 *
 * @implements {AppHost}
 */
export class LocalApp {
    #session;

    /** @param {import("./session.svelte.js").ChatSession} session */
    constructor(session) {
        this.#session = session;
    }

    get name() { return this.#session.name; }
    get dataStamp() { return this.#session.appDataStamp; }
    get changes() { return dbRestores.restored; }
    get asking() { return this.calls !== null; }

    watch() {
        void this.#session.appStamp;
        void this.#session.variables;
    }

    async read() {
        const { ws } = this.#session;
        if (ws === null) return null;
        const app = await readApp(ws);
        return { app, variables: $state.snapshot(this.#session.variables) };
    }

    saved() { sync.appChanged(this.name); }

    databaseId() { return appDbs.idOf(this.name); }

    /** The database of this session, never one the message names.
     *  @param {Record<string, any>} data */
    async db(data) {
        const { name } = this;
        const reply = await answerDb(data, () => appDbs.dbFor(name));
        if (mayHaveWritten(data, reply)) sync.dbChanged(name);
        return reply;
    }

    /** @param {string} key */
    async cache(key) { return this.#session.ws?.cache.get(key); }

    /** Who this app is, for asking about what it needs: whether it is
     *  from elsewhere (it has a `source`: a bundle or a published link),
     *  its key to the vault's grants, and its needs as its built page has
     *  them. One from elsewhere asks before it spends the viewer's key.
     *  @param {import("./app-needs.js").AppNeeds} needs */
    #asker(needs) {
        const { name } = this;
        const ask = (studio.sessions.find((x) => x.name === name)?.source ?? null) !== null;
        return { ask, appKey: studio.appKey(name), needs };
    }

    /** @param {{ spec: unknown, inputs: unknown }} call
     *  @param {import("./app-needs.js").AppNeeds} needs @param {AbortSignal} signal */
    task(call, needs, signal) {
        return appAgent.call(this.name, call, { ...this.#asker(needs), signal });
    }

    /** @param {import("./app-needs.js").AppNeeds} needs @returns {import("./app-model.js").ModelRunner} */
    model(needs) {
        const { name } = this;
        const who = this.#asker(needs);
        return (call, opts) => appAgent.model(name, call, { ...who, ...opts });
    }

    /** Filled from this session's app's grants, for the secrets its built
     *  page declares. One with no grant asks the person (the "This app
     *  needs…" panel).
     *  @param {import("./app-needs.js").AppNeeds | null} needs @returns {import("./app-fetch.js").FetchAnswer | null} */
    fetch(needs) {
        if (needs === null) return null;
        const { name } = this;
        const appKey = studio.appKey(name);
        return (call, signal) => answerFetch(call, { needs, grantFor: (need) => needsAsk.secretFor(name, appKey, needs, need, { signal }), signal });
    }

    /** @param {Record<string, any>} data */
    notify(data) {
        return appNotify({ session: this.name, title: String(data.title ?? ""), body: String(data.body ?? "") });
    }

    /** @returns {import("./app-host.js").NeedsQuestion | null} */
    get needs() {
        const { name } = this;
        const q = needsAsk.asking[name];
        if (q === undefined) return null;
        const { secrets, model } = q.needs;
        const granted = secrets.flatMap((need) => {
            const id = vault.grants[q.appKey]?.[need.name];
            return vault.entriesCovering(need.origins).some((e) => e.id === id) ? [[need.name, id]] : [];
        });
        return {
            secrets, entries: vault.entries, granted: Object.fromEntries(granted),
            model: q.model || model ? (q.own || vault.modelAllowed(q.appKey) ? "met" : "asked") : null,
            answer: (picks) => needsAsk.settle(name, picks),
        };
    }

    /** @returns {import("./app-host.js").CallsQuestion | null} */
    get calls() {
        const { name } = this;
        const paused = appAgent.paused[name];
        return paused === undefined ? null
            : { calls: paused.calls, model: paused.model, goOn: () => appAgent.goOn(name), stop: () => paused.answer(false) };
    }
}
