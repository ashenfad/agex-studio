/**
 * Web Locks for tests: what `navigator.locks` does in a browser, for
 * every tab of one origin, on any Node (Node 22 has none). Shared and
 * exclusive modes, `ifAvailable`, requests granted in the order they
 * were made, and `query()`. `drop` lets go of locks as a tab that closes
 * does, whatever its callbacks are still waiting on.
 */

/** @typedef {{ name: string, mode: "shared" | "exclusive" }} LockInfo */
/** @typedef {LockInfo & { release: () => void }} Held */
/** @typedef {LockInfo & { grant: () => void }} Waiting */

export class FakeLocks {
    /** @type {Held[]} */
    #held = [];
    /** @type {Waiting[]} */
    #waiting = [];

    /**
     * @param {string} name
     * @param {any} options `{ mode, ifAvailable }`, or the callback
     * @param {(lock: LockInfo | null) => unknown} [callback]
     */
    async request(name, options, callback) {
        const fn = /** @type {(lock: LockInfo | null) => unknown} */ (callback ?? options);
        const opts = callback === undefined ? {} : (options ?? {});
        /** @type {"shared" | "exclusive"} */
        const mode = opts.mode === "shared" ? "shared" : "exclusive";
        /** @type {Held} */
        const lock = { name, mode, release: () => this.#release(lock) };
        if (this.#free(name, mode, null)) this.#held.push(lock);
        else {
            if (opts.ifAvailable) return fn(null);
            // held the moment it's granted, so the next waiter checked sees it
            await new Promise((resolve) => {
                this.#waiting.push({
                    name,
                    mode,
                    grant: () => {
                        this.#held.push(lock);
                        resolve(undefined);
                    },
                });
            });
        }
        try {
            return await fn({ name, mode });
        } finally {
            lock.release();
        }
    }

    async query() {
        const info = (/** @type {LockInfo} */ { name, mode }) => ({ name, mode, clientId: "test" });
        return { held: this.#held.map(info), pending: this.#waiting.map(info) };
    }

    /** Let go of every lock held whose name `matches`, as a tab closing
     *  does: what waits for one is granted it. @param {(name: string) => boolean} matches */
    drop(matches) {
        for (const lock of this.#held.filter((l) => matches(l.name))) lock.release();
    }

    /** Whether a lock `name` in `mode` could be held now, ahead of every
     *  request still waiting but `self`.
     *  @param {string} name @param {"shared" | "exclusive"} mode @param {Waiting | null} self */
    #free(name, mode, self) {
        const conflicts = (/** @type {LockInfo} */ l) => l.name === name && (l.mode === "exclusive" || mode === "exclusive");
        if (this.#held.some(conflicts)) return false;
        // first come, first served: a request doesn't pass one that waits before it
        const ahead = self === null ? this.#waiting : this.#waiting.slice(0, this.#waiting.indexOf(self));
        return !ahead.some(conflicts);
    }

    /** @param {Held} lock */
    #release(lock) {
        const at = this.#held.indexOf(lock);
        if (at < 0) return;
        this.#held.splice(at, 1);
        for (const waiting of [...this.#waiting]) {
            if (!this.#free(waiting.name, waiting.mode, waiting)) continue;
            this.#waiting.splice(this.#waiting.indexOf(waiting), 1);
            waiting.grant();
        }
    }
}

/**
 * Put `locks` where pages find them (`navigator.locks`), keeping the
 * rest of `navigator`; what puts the old one back.
 *
 * @param {FakeLocks} locks
 */
export function installLocks(locks) {
    const before = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const navigator = globalThis.navigator;
    Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: new Proxy(navigator ?? {}, {
            get: (target, key) => (key === "locks" ? locks : Reflect.get(target, key)),
        }),
    });
    return () => {
        if (before) Object.defineProperty(globalThis, "navigator", before);
        else delete (/** @type {any} */ (globalThis).navigator);
    };
}
