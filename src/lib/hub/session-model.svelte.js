import { errorText } from "../errors.js";
import { isModelSpec } from "./protocol.js";

// One editor per open session and connection. A poll updates the displayed
// choice, never the revision the user started editing.
export class SessionModel {
    #hub;
    #name;
    #read = 0;
    #reading = false;
    #closed = false;
    /** @type {import("./remote.js").ModelOptions | null} */
    options = $state.raw(null);
    /** @type {{provider: string, model: string, revision: string} | null} */
    draft = $state(null);
    saving = $state(false);
    problem = $state("");
    readError = $state("");

    /** @param {import("./remote.js").RemoteHub} hub @param {string} name */
    constructor(hub, name) {
        this.#hub = hub;
        this.#name = name;
    }

    close() {
        this.#closed = true;
        this.#read++;
    }

    refresh() {
        if (!this.saving) return this.#refresh();
    }

    async #refresh() {
        if (this.#closed || this.#reading) return;
        const ticket = ++this.#read;
        this.#reading = true;
        try {
            const options = await this.#hub.modelOptions(this.#name);
            if (ticket !== this.#read) return;
            this.options = options;
            this.readError = "";
        } catch (error) {
            if (ticket === this.#read) this.readError = errorText(error);
        } finally {
            if (ticket === this.#read) this.#reading = false;
        }
    }

    edit() {
        if (!this.options || this.saving) return;
        const { current, revision, available } = this.options;
        const split = current.indexOf(":");
        // Never preselect a paid replacement for an unavailable provider.
        this.draft = {
            provider: available ? current.slice(0, split) : "",
            model: available ? current.slice(split + 1) : "",
            revision,
        };
        this.problem = "";
    }

    get provider() {
        return this.options?.providers.find(row => row.id === this.draft?.provider);
    }

    get spec() {
        return this.draft ? this.draft.provider + ":" + this.draft.model.trim() : "";
    }

    get invalid() {
        return !!this.provider && !!this.draft?.model.trim() && !isModelSpec(this.spec);
    }

    get stale() {
        return this.draft && this.options && this.draft.revision !== this.options.revision;
    }

    get canSave() {
        return !this.#closed && !this.saving && !this.readError && !this.stale &&
            !!this.provider && isModelSpec(this.spec) && this.spec !== this.options?.current;
    }

    async save() {
        if (!this.draft || !this.canSave) return;
        this.#read++;
        this.#reading = false;
        this.saving = true;
        this.problem = "";
        try {
            const options = await this.#hub.chooseModel(
                this.#name, this.spec, this.draft.revision, crypto.randomUUID(),
            );
            if (this.#closed) return;
            this.options = options;
            this.draft = null;
        } catch (error) {
            if (this.#closed) return;
            this.problem = errorText(error);
            // A rejected write may still have reached the Hub. Read back
            // its current choice before offering another explicit save.
            await this.#refresh();
        } finally {
            this.saving = false;
        }
    }
}
