// Every version a session's files and chat have had stays in the store,
// so old ones go by themselves. What a session holds now, what it has
// tagged and its app databases stay at any age (`Store.expire`).

export const HISTORY_DAYS = 7;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** `HUB_HISTORY_DAYS`: 0 keeps all of it. @param {string | undefined} value */
export function historyDays(value) {
    const days = value?.trim() ? Number(value) : HISTORY_DAYS;
    if (!Number.isFinite(days) || days < 0) throw new Error("Expected HUB_HISTORY_DAYS to be 0 or more days");
    return days;
}

/** The commits `ws` has mounted, which the store can't see it needs.
 *  @param {import("@agex-ts/world").Workspace} ws */
export const mounted = ws => Object.values(ws.files.attachments()).map(ref => ref.slice(ref.lastIndexOf("@") + 1));

/**
 * Lets go of history more than `days` old, a while after `start` and then
 * once a day. It waits until the Hub is `idle`, though not past `patience`:
 * one that never is would keep everything.
 */
export class HistoryExpiry {
    #store;
    #days;
    #keep;
    #idle;
    #timing;
    #closed = false;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #timer;
    /** @type {Promise<void> | undefined} */
    #running;

    /**
     * @param {{
     *   store: Pick<import("@agex-ts/world").Store, "expire">,
     *   days: number,
     *   keep: () => string[],
     *   idle: () => boolean,
     *   first?: number, every?: number, retry?: number, patience?: number,
     * }} options `keep`: commits still wanted that the store can't tell are.
     */
    constructor({ store, days, keep, idle, first = 10 * MINUTE, every = DAY, retry = MINUTE, patience = 60 * MINUTE }) {
        this.#store = store;
        this.#days = days;
        this.#keep = keep;
        this.#idle = idle;
        this.#timing = { first, every, retry, patience };
    }

    start() {
        if (this.#days > 0 && !this.#closed && !this.#timer) this.#due(this.#timing.first);
    }

    /** @param {number} delay @param {number} [waited] for the Hub to be idle */
    #due(delay, waited = 0) {
        if (this.#closed) return;
        this.#timer = setTimeout(() => {
            const { every, retry, patience } = this.#timing;
            if (waited < patience && !this.#idle()) return this.#due(retry, waited + retry);
            this.#running = this.#expire().finally(() => this.#due(every));
        }, delay);
        this.#timer.unref();
    }

    async #expire() {
        try {
            const count = await this.#store.expire({ olderThan: this.#days * DAY / 1000, keep: this.#keep() });
            if (count) console.log(`Let go of history more than ${this.#days} ${this.#days === 1 ? "day" : "days"} old.`);
        } catch (error) {
            console.warn("Letting go of old history failed. The Hub tries again tomorrow.", error);
        }
    }

    async close() {
        this.#closed = true;
        clearTimeout(this.#timer);
        await this.#running;
    }
}
