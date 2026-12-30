/**
 * Word that what `replicaRoster` lists changed: a session started or
 * stopped working, moved on, came or went. It doesn't say what, so the
 * devices that hear it ask, each for no more than it keeps. Changes that
 * come together are told once more after the first.
 */
export class News {
    /** @type {Set<() => void>} */
    #listeners = new Set();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #resting;
    #more = false;
    #rest;

    /** @param {number} [rest] how long after telling it waits to tell again, in milliseconds */
    constructor(rest = 250) {
        this.#rest = rest;
    }

    /** @param {() => void} listener */
    listen(listener) {
        this.#listeners.add(listener);
        return () => { this.#listeners.delete(listener); };
    }

    changed() {
        if (this.#resting !== undefined) {
            this.#more = true;
            return;
        }
        for (const listener of this.#listeners) {
            try { listener(); }
            catch (error) { console.warn("a listener for the Hub's news failed", error); }
        }
        this.#resting = setTimeout(() => {
            this.#resting = undefined;
            if (!this.#more) return;
            this.#more = false;
            this.changed();
        }, this.#rest);
        /** @type {any} */ (this.#resting).unref?.();
    }

    close() {
        clearTimeout(this.#resting);
        this.#listeners.clear();
    }
}
