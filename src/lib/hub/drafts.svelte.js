// A send can settle after the chat has unmounted or been opened again.
// Keep one composer per Hub and session for the lifetime of this page.
class Draft {
    #key;
    #text = $state("");
    sending = $state(false);

    /** @param {string} key */
    constructor(key) {
        this.#key = key;
        try { this.#text = sessionStorage.getItem(key) ?? ""; }
        catch { /* In-memory drafts still work with storage disabled. */ }
    }

    get text() { return this.#text; }

    set text(value) {
        this.#text = value;
        try {
            if (value) sessionStorage.setItem(this.#key, value);
            else sessionStorage.removeItem(this.#key);
        } catch { /* Keep this tab's copy. */ }
    }

    /** @param {import("./spoke.svelte.js").Spoke} view */
    async send(view) {
        const sent = this.text;
        this.sending = true;
        this.text = "";
        try {
            const result = await view.send(sent.trim());
            // An uncertain result may already have started a turn.
            if (result.type === "not-sent") {
                this.text = this.text ? sent + "\n\n" + this.text : sent;
            }
            return result;
        } finally {
            this.sending = false;
        }
    }
}

export class HubDrafts {
    /** @type {Map<string, Draft>} */
    #drafts = new Map();

    /** @param {string} id @param {string} name */
    get(id, name) {
        const key = JSON.stringify(["hub-draft", id, name]);
        let draft = this.#drafts.get(key);
        if (!draft) {
            draft = new Draft(key);
            this.#drafts.set(key, draft);
        }
        return draft;
    }
}
