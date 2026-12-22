// A send can settle after the chat has unmounted or been opened again.
// Keep one composer per Hub and session for the lifetime of this page.
class Draft {
    #key;
    #text = $state("");
    /** Files the next message names, already on the Hub.
     *  @type {string[]} */
    #attached = $state.raw([]);

    /** @param {string} key */
    constructor(key) {
        this.#key = key;
        try {
            this.#text = sessionStorage.getItem(key) ?? "";
            this.#attached = JSON.parse(sessionStorage.getItem(key + "-files") ?? "[]");
        }
        catch { /* In-memory drafts still work with storage disabled. */ }
    }

    get text() { return this.#text; }

    set text(value) {
        this.#text = value;
        this.#keep(this.#key, value);
    }

    get attached() { return this.#attached; }

    set attached(paths) {
        this.#attached = paths;
        this.#keep(this.#key + "-files", paths.length ? JSON.stringify(paths) : "");
    }

    /** @param {string} key @param {string} value */
    #keep(key, value) {
        try {
            if (value) sessionStorage.setItem(key, value);
            else sessionStorage.removeItem(key);
        } catch { /* Keep this tab's copy. */ }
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
