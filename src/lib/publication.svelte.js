/** @typedef {import("./gist.js").GistRef} GistRef */
/** @typedef {GistRef & { url: string, replaced: boolean, size: number }} Published */

/**
 * One time through the publish page (`PublishPage.svelte`), for a session
 * this browser or a Hub runs: what the person chooses, and what came of it.
 */
export class Publication {
    #send;
    /** @type {import("./publishing.js").Shape} */
    shape = $state("current");
    /** Where it was published before: null for nowhere, undefined until known.
     *  @type {GistRef | null | undefined} */
    prior = $state.raw(undefined);
    /** @type {"existing" | "new"} */
    destination = $state("existing");
    understood = $state(false);
    /** @type {Published | null} */
    made = $state.raw(null);

    /** @param {(shape: import("./publishing.js").Shape, fresh: boolean) => Promise<Published>} send */
    constructor(send) {
        this.#send = send;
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
