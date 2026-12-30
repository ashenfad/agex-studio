/**
 * Who has a session's workspace to itself: a turn, a fold, a sync (it
 * catches up with another tab, a Hub changes it, its clock ticks), or an
 * edit (an undo, a redo, files added, an interrupted turn set aside).
 * One at a time, so none runs beside another and reads or writes the
 * workspace under it.
 *
 * Each taker says what it gives way to: a message sent while a turn
 * holds the session rides that turn as a note, and a fold asked for
 * then isn't wanted at all; it waits for anything else to let go. The
 * check and the take are one step, so nothing can start between them.
 *
 * @typedef {"turn" | "fold" | "sync" | "edit"} Holder
 */

export class Gate {
    /** @type {Holder | null} */
    #holder = null;
    /** Settles when the holder lets go. */
    #free = Promise.resolve();
    /** Called each time the gate is let go. */
    onFree = () => {};
    /** Called with what holds the gate each time that changes: a kind
     *  as it is taken, null as it is let go.
     *  @type {(holder: Holder | null) => void} */
    onChange = () => {};

    /** What holds the session now, if anything. */
    get holder() {
        return this.#holder;
    }

    /**
     * Take the gate for `kind`, if nothing holds it: the function that
     * lets it go (once), or null.
     *
     * @param {Holder} kind
     * @returns {(() => void) | null}
     */
    tryTake(kind) {
        if (this.#holder !== null) return null;
        this.#holder = kind;
        this.onChange(kind);
        /** @type {() => void} */
        let open = () => {};
        this.#free = new Promise((resolve) => (open = resolve));
        let done = false;
        return () => {
            if (done) return;
            done = true;
            this.#holder = null;
            open();
            this.onChange(null);
            this.onFree();
        };
    }

    /**
     * Take the gate for `kind`, waiting for whatever holds it to let go;
     * null instead, at once, whenever one of `yieldTo` holds it, or when
     * `ready` says, as the gate comes free, there's nothing to do. Taken,
     * the taker goes ahead: nothing holds the session that won't run.
     *
     * @param {Holder} kind
     * @param {readonly Holder[]} [yieldTo]
     * @param {() => boolean} [ready]
     * @returns {Promise<(() => void) | null>}
     */
    async take(kind, yieldTo = [], ready = () => true) {
        for (;;) {
            if (this.#holder !== null && yieldTo.includes(this.#holder)) return null;
            if (this.#holder === null) return ready() ? this.tryTake(kind) : null;
            await this.#free;
        }
    }

    /**
     * Settles once none of `kinds` holds the gate.
     *
     * @param {readonly Holder[]} kinds
     */
    async clearOf(kinds) {
        while (this.#holder !== null && kinds.includes(this.#holder)) await this.#free;
    }
}

/** A session's workspace is a turn's or a fold's, so what asked for it
 *  doesn't run. */
export class SessionBusy extends Error {
    constructor() {
        super("a turn is running in that session; stop it first");
        this.name = "SessionBusy";
    }
}

/** The name of a session's turn lock, after this prefix. */
export const TURN_LOCK = "agex-studio:turn:";

/**
 * Hold session `session`'s turn lock, which a page holds while a turn
 * or a fold runs there, so two pages never run one session's turns at
 * once: the function that lets it go, or null while another page holds
 * it. Without Web Locks, always held.
 *
 * @param {string} session
 * @returns {Promise<(() => void) | null>}
 */
export function turnLock(session) {
    const locks = globalThis.navigator?.locks;
    if (locks === undefined) return Promise.resolve(() => {});
    return new Promise((resolve, reject) => {
        locks
            .request(`${TURN_LOCK}${session}`, { ifAvailable: true }, (lock) => {
                if (lock === null) return resolve(null);
                return new Promise((letGo) => resolve(() => letGo(undefined)));
            })
            .catch(reject);
    });
}

/**
 * Run `fn` (a change to session `session`) while no page runs a turn
 * or a fold on the session, none starting until it ends. Refused
 * (`SessionBusy`) while a page has one running.
 *
 * @template T
 * @param {string} session
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withoutTurns(session, fn) {
    const release = await turnLock(session);
    if (release === null) throw new SessionBusy();
    try {
        return await fn();
    } finally {
        release();
    }
}
