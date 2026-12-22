// An app's requests with a key (`agex.fetch`), sent from the Hub, so the
// key never reaches the app or the device showing it.
import { answerFetch } from "../../src/lib/app-fetch.js";
import { NEEDS_PATH, parseNeeds } from "../../src/lib/app-needs.js";
import { Questions } from "../../src/lib/questions.js";

const APP_FILE = `/workspace/${NEEDS_PATH}`;

/** What the app in `files` says it needs. */
export async function needsOf(files) {
    let text = null;
    try { text = new TextDecoder().decode(await files.read(APP_FILE)); } catch { /* it declares nothing */ }
    return parseNeeds(text).needs;
}

/** What the app under test sends, with the keys its preview was given.
 *  It asks nobody. */
export const testFetch = ({ name, keys, network, files }) => async (call, { signal }) =>
    answerFetch(call, { needs: await needsOf(files), fetch: network, signal, grantFor: async need => keys.appKey(name, need)?.value ?? null });

/**
 * One open preview's. A key the app wasn't given is asked for there, by an
 * event on the request that waits: everything it declares, settled at once.
 * What the person leaves out is refused until the preview opens again.
 */
export class AppKeys {
    #name;
    #keys;
    #network;
    #needs;
    #asking = {};
    #questions = new Questions(this.#asking);
    #declined = new Set();

    /** @param {{ name: string, keys: import("../keys.mjs").HubKeys, network: typeof fetch, needs: () => Promise<import("../../src/lib/app-needs.js").AppNeeds> }} options */
    constructor({ name, keys, network, needs }) {
        this.#name = name;
        this.#keys = keys;
        this.#network = network;
        this.#needs = needs;
    }

    async fetch(call, { signal, onEvent }) {
        const needs = await this.#needs();
        return answerFetch(call, { needs, fetch: this.#network, signal, grantFor: need => this.#valueFor(needs, need, { signal, onEvent }) });
    }

    async #valueFor(needs, need, { signal, onEvent }) {
        const value = () => this.#keys.appKey(this.#name, need)?.value ?? null;
        if (value() !== null || this.#declined.has(need.name)) return value();
        signal.throwIfAborted();
        const waiting = this.#questions.wait("app", { needs }, signal);
        onEvent({ type: "keys", question: this.#question(this.#asking.app.needs) });
        try { return await waiting ? value() : null; }
        finally { onEvent({ type: "keys", question: null }); }
    }

    #question(needs) {
        const granted = needs.secrets.flatMap(need => {
            const key = this.#keys.appKey(this.#name, need);
            return key ? [[need.name, key.id]] : [];
        });
        return { secrets: needs.secrets, entries: this.#keys.entries(), granted: Object.fromEntries(granted) };
    }

    /** The person's answer: a pick, or null for none, for each key they
     *  settled, or `picks` null for nothing at all. */
    answer(picks) {
        const open = this.#asking.app;
        if (!open) return;
        const { secrets } = open.needs;
        if (picks !== null) {
            const settled = secrets.filter(({ name }) => Object.hasOwn(picks, name));
            this.#keys.give(this.#name, "app", settled.map(need => [need, picks[need.name]]));
        }
        for (const need of secrets) {
            if (picks !== null && this.#keys.appKey(this.#name, need)) this.#declined.delete(need.name);
            else this.#declined.add(need.name);
        }
        open.answer(picks !== null);
    }
}
