/** @typedef {import("./contract.js").Observation} Observation */
/** @typedef {import("./contract.js").TurnEvent} TurnEvent */
/** @typedef {{ hubId: string, name: string, runId: string, sequence: number }} Cursor */
/**
 * @typedef {(
 *   | { type: "reset", cursor: Cursor | null, live: import("./contract.js").LiveTurn | null }
 *   | { type: "update", cursor: Cursor | null, update: Observation }
 * )} Frame
 */
/** @typedef {{ emit: (frame: Frame) => void, pending: Frame[], sending: boolean }} Viewer */

/**
 * One subscription per opened chat, independent of connected viewers.
 * Retain a bounded suffix for replay and the current turn for a fresh
 * view. A reset tells the client to refresh stored runs too. Cursors
 * belong to this journal's lifetime. Rotate the Hub ID on a fresh host.
 */
export class TurnJournal {
    #hubId;
    #name;
    #limit;
    #leave;
    #sequence = 0;
    /** @type {Cursor | null} */
    #cursor = null;
    /** @type {{ prompt: string, events: TurnEvent[] } | null} */
    #live = null;
    /** @type {Frame[]} */
    #history = [];
    /** @type {Set<Viewer>} */
    #viewers = new Set();

    /**
     * @param {string} hubId
     * @param {string} name
     * @param {Pick<import("./contract.js").Hub, "watch">} hub
     * @param {number} [limit] Number of missing updates a viewer can recover.
     */
    constructor(hubId, name, hub, limit = 256) {
        if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError("invalid journal limit");
        this.#hubId = hubId;
        this.#name = name;
        this.#limit = limit;
        this.#leave = hub.watch(name, (update) => this.#record(structuredClone(update)));
    }

    // Keep the final cursor for replay even after the turn has settled.
    get currentRunId() {
        return this.#live ? this.#cursor?.runId ?? null : null;
    }

    /** @param {Cursor | null} cursor @param {(frame: Frame) => void} emit */
    watch(cursor, emit) {
        if (!this.#leave) throw new Error("the journal is closed");
        if (cursor && (cursor.hubId !== this.#hubId || cursor.name !== this.#name)) {
            throw new Error("cursor belongs to another Hub or session");
        }
        const viewer = { emit, pending: this.#resume(cursor), sending: false };
        this.#viewers.add(viewer);
        this.#flush(viewer);
        return () => { this.#viewers.delete(viewer); };
    }

    close() {
        this.#viewers.clear();
        this.#leave?.();
        this.#leave = null;
        this.#live = this.#cursor = null;
        this.#history = [];
    }

    /** @param {Cursor | null} cursor @returns {Frame[]} */
    #resume(cursor) {
        if (cursor && this.#cursor && cursor.runId === this.#cursor.runId && Number.isSafeInteger(cursor.sequence)) {
            const missing = this.#cursor.sequence - cursor.sequence;
            if (missing >= 0 && missing <= this.#history.length) {
                return this.#history.slice(this.#history.length - missing);
            }
        }
        return [this.#reset()];
    }

    /** @returns {Frame} */
    #reset() {
        const live = this.#live && { prompt: this.#live.prompt, events: this.#live.events.slice() };
        return { type: "reset", cursor: this.#cursor, live };
    }

    /** @param {string} runId */
    #nextCursor(runId) {
        return { hubId: this.#hubId, name: this.#name, runId, sequence: ++this.#sequence };
    }

    /** @param {Observation} update */
    #record(update) {
        if (update.type === "snapshot") {
            this.#history = [];
            this.#live = update.live && { prompt: update.live.prompt, events: [...update.live.events] };
            const start = this.#live?.events.find((event) => event.kind === "RunStarted");
            this.#cursor = start ? this.#nextCursor(start.runId) : null;
            this.#broadcast(this.#reset());
            return;
        }
        // Before RunStarted (including a turn that never gets an ID)
        // clients can attach by snapshot, but cannot resume by cursor.
        if (update.type === "started") {
            this.#live = { prompt: update.prompt, events: [] };
            this.#history = [];
            this.#cursor = null;
        } else if (update.type === "ended") {
            this.#live = null;
        } else if (this.#live) {
            if (update.prompt !== undefined) this.#live.prompt = update.prompt;
            const event = update.event;
            const events = this.#live.events;
            const last = events.at(-1);
            // As in ChatSession, join adjacent deltas in snapshots only.
            if ((event.kind === "TextDelta" || event.kind === "ThinkingDelta") && last?.kind === event.kind) {
                events[events.length - 1] = { ...last, text: last.text + event.text };
            } else events.push(event);
        }

        // A new RunStarted sets the earliest resumable cursor. Even a
        // resumed run with the same ID cannot reuse an older sequence.
        const start = update.type === "event" && update.event.kind === "RunStarted" ? update.event : null;
        if (start) this.#history = [];
        const id = start?.runId ?? this.#cursor?.runId;
        const cursor = id === undefined ? null : this.#nextCursor(id);
        this.#cursor = cursor;
        /** @type {Frame} */
        const frame = { type: "update", cursor, update };
        if (cursor && !start) {
            this.#history.push(frame);
            if (this.#history.length > this.#limit) this.#history.shift();
        }
        this.#broadcast(frame);
    }

    /** Enqueue for everyone before invoking any listener. A listener
     *  can synchronously admit another update, even during replay.
     *  @param {Frame} frame */
    #broadcast(frame) {
        const viewers = [...this.#viewers];
        for (const viewer of viewers) viewer.pending.push(frame);
        for (const viewer of viewers) this.#flush(viewer);
    }

    /** @param {Viewer} viewer */
    #flush(viewer) {
        if (viewer.sending) return;
        viewer.sending = true;
        for (const frame of viewer.pending) {
            if (!this.#viewers.has(viewer)) break;
            try {
                viewer.emit(structuredClone(frame));
            } catch (error) {
                console.warn("a journal observer failed:", error);
            }
        }
        viewer.pending = [];
        viewer.sending = false;
    }
}
