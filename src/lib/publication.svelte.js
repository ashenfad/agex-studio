/** @typedef {import("./publishing.js").Shape} Shape */
/** @typedef {import("./gist.js").GistRef} GistRef */
/** Where a session and its app alone were published before.
 *  @typedef {{ session: GistRef | null, app: GistRef | null }} Priors */
/** @typedef {GistRef & { url: string, replaced: boolean, size: number }} Published */

/**
 * One time through the publish page (`PublishPage.svelte`), for a session
 * this browser or a Hub runs: what the person chooses, and what came of it.
 */
export class Publication {
    #send;
    /** @type {Shape} */
    shape = $state("current");
    /** Undefined until known. @type {Priors | undefined} */
    priors = $state.raw(undefined);
    /** @type {"existing" | "new"} */
    destination = $state("existing");
    /** Whether what was agreed to is the app alone; null before.
     *  @type {boolean | null} */
    #agreed = $state(null);
    /** @type {Published | null} */
    made = $state.raw(null);

    /**
     * @param {(shape: Shape, fresh: boolean) => Promise<Published>} send
     * @param {{ app?: boolean }} [offers] `app`: the app alone too, which
     *   an earlier Hub can't
     */
    constructor(send, { app = true } = {}) {
        this.#send = send;
        this.app = app;
    }

    /** The person knows who can see what they chose, not something else. */
    get understood() {
        return this.#agreed === (this.shape === "app");
    }
    set understood(yes) {
        this.#agreed = yes ? this.shape === "app" : null;
    }

    /** Where what's chosen was published before: null for nowhere,
     *  undefined until known. */
    get prior() {
        return this.priors?.[this.shape === "app" ? "app" : "session"];
    }

    /** The page's own button. */
    get submit() {
        return {
            label: this.prior && this.destination === "existing" ? "Update link" : "Publish",
            disabled: !this.understood || this.prior === undefined,
        };
    }

    async publish() {
        this.made = await this.#send(this.shape, this.destination === "new");
    }
}
