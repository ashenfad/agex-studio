/**
 * A clock for one live chat. One tab leads while idle. During a turn
 * the tab holding the turn lock ticks too, so a long turn elsewhere
 * doesn't stop the clock. Only the holder can dispatch. The world's
 * durable claims and heartbeat survive a change of tab.
 */
import { Scheduler } from "@agex-ts/world";
import { turnLock } from "./gate.js";

const EVERY = 3000;

/** Also shown by the terminal when a timer would be unsafe. */
export function scheduleHold() {
    return globalThis.navigator?.locks ? null : "schedules need Web Locks in this browser";
}

export class SessionClock {
    #stop = new AbortController();
    /** @type {(() => void) | null} */
    #resign = null;
    /** @type {ReturnType<typeof setInterval> | null} */
    #timer = null;
    /** @type {Promise<void> | null} */
    #polling = null;
    /** @type {Set<Promise<void>>} */
    #running = new Set();
    /** @type {(() => void) | null} */
    #unlock = null;
    #users = 0;
    #scheduler;

    /**
     * @param {import("@agex-ts/world").Workspace} ws
     * @param {import("./gate.js").Gate} gate
     * @param {{ live: () => boolean, onWake: () => void, landed: () => Promise<void> }} host
     */
    constructor(ws, gate, host) {
        this.name = ws.session;
        this.gate = gate;
        this.host = host;
        this.#scheduler = new Scheduler([ws], { hold: scheduleHold, onWake: host.onWake });
    }

    start() {
        const { signal } = this.#stop;
        // Queue once. Closing a follower cancels its request, closing
        // the leader grants the next tab an immediate catch-up tick.
        void navigator.locks.request(`agex-studio:clock:${this.name}`, { signal }, async () => {
            if (signal.aborted) return;
            await new Promise((resolve) => {
                this.#resign = () => resolve(undefined);
                this.#arm();
                this.#tick();
            });
        }).catch((error) => {
            if (!signal.aborted) console.warn(`${this.name}: couldn't lead its clock`, error);
        });
    }

    #arm() {
        if (this.#stop.signal.aborted || (!this.#resign && !this.#users)) {
            if (this.#timer !== null) clearInterval(this.#timer);
            this.#timer = null;
        } else this.#timer ??= setInterval(() => this.#tick(), EVERY);
    }

    /**
     * A turn and a fire on the same workspace can share the turn lock.
     * Each keeps it through its last write. A first acquisition is always
     * under the gate. A tick beside a turn borrows an existing lock only.
     */
    async takeTurn() {
        this.#unlock ??= await turnLock(this.name);
        return this.#unlock ? this.#retain() : null;
    }

    // Each accepted command takes its own share before the poll lets go.
    #retain() {
        this.#users++;
        this.#arm();
        return () => {
            if (--this.#users === 0) {
                this.#unlock?.();
                this.#unlock = null;
                this.#arm();
            }
        };
    }

    #tick() {
        if (this.#stop.signal.aborted || this.#polling || !this.host.live()) return;
        this.#polling = this.#poll()
            .catch((error) => console.warn(`${this.name}: couldn't tick its clock`, error))
            .finally(() => { this.#polling = null; });
    }

    async #poll() {
        const idle = this.gate.tryTake("sync");
        if (!idle && !(this.gate.holder === "turn" && this.#unlock)) return;
        try {
            const release = await this.takeTurn();
            if (!release) return;
            try {
                if (this.#stop.signal.aborted || !this.host.live()) return;
                for (const fire of await this.#scheduler.tick()) {
                    // Keep polling during a slow command. A subsequent
                    // tick may cancel it after a pause or deletion.
                    const done = this.#finish(fire).finally(() => this.#running.delete(done));
                    this.#running.add(done);
                }
            } finally {
                release();
            }
        } finally {
            idle?.();
        }
    }

    /** @param {import("@agex-ts/world").ScheduledFire} fire */
    async #finish(fire) {
        const release = this.#retain();
        try {
            const result = await fire.result;
            if (result.commit && !this.#stop.signal.aborted) await this.host.landed();
        } catch (error) {
            console.warn(`${this.name}: schedule ${fire.name} failed`, error);
        } finally {
            release();
        }
    }

    async close() {
        this.#stop.abort();
        this.#arm();
        try {
            await this.#polling;
            await this.#scheduler.close();
            await Promise.allSettled(this.#running);
        } finally {
            this.#resign?.();
        }
    }
}
