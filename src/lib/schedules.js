/**
 * A clock for one live chat. One tab leads while idle. During a turn
 * the tab holding the turn lock ticks too, so a long turn elsewhere
 * doesn't stop the clock. Only the holder can dispatch. The world's
 * durable claims and heartbeat survive a change of tab.
 */
import { Scheduler, inboxAlerts, runFire } from "@agex-ts/world";
import { SessionBusy, turnLock } from "./gate.js";

const EVERY = 3000;

/** @typedef {import("@agex-ts/world").ScheduleSpec} ScheduleSpec */
/** @typedef {import("@agex-ts/world").FireResult} FireResult */

/** One local switch per name, outside the files an agent can change.
 * Read it afresh in every tab, including on admission to a real fire.
 * @param {string} session @param {string} name */
function pauseKey(session, name) {
    return `agex-studio:paused:${session}/${name}`;
}

/** Grants are local to this device and bound to the exact committed
 * schedule bytes. A new definition has no permission by default.
 * @param {string} session @param {Pick<ScheduleSpec, "name">} spec */
function grantKey(session, spec) {
    return `agex-studio:scheduled-delegation:${session}/${spec.name}`;
}

/** @param {string} session @param {Pick<ScheduleSpec, "name" | "home" | "revision">} spec */
export function canDelegate(session, spec) {
    try {
        return spec.home === session && !!spec.revision && localStorage.getItem(grantKey(session, spec)) === spec.revision;
    } catch {
        return false;
    }
}

/** Shared by the terminal, clock and panel. Without arguments, check
 * whether this device can run a clock at all. A failed read must never
 * silently let a paused command run.
 * @param {string} [session] @param {ScheduleSpec} [spec] */
export function scheduleHold(session, spec) {
    if (!globalThis.navigator?.locks) return "schedules need Web Locks in this browser";
    try {
        const key = session && spec ? pauseKey(session, spec.name) : "";
        const held = localStorage.getItem(key);
        return key && held !== null ? "Paused in Studio on this device" : null;
    } catch {
        return "Studio can’t read schedule pauses in this browser";
    }
}

export class SessionClock {
    #stop = new AbortController();
    /** @type {(() => void) | null} */
    #resign = null;
    /** @type {ReturnType<typeof setInterval> | null} */
    #timer = null;
    /** @type {Promise<void> | null} */
    #polling = null;
    /** @type {Set<Promise<FireResult>>} */
    #running = new Set();
    /** @type {(() => void) | null} */
    #unlock = null;
    #users = 0;
    #scheduler;
    /** @type {import("@agex-ts/world").ScheduledRunner} */
    #scheduledRunner;

    /**
     * @param {import("@agex-ts/world").Workspace} ws
     * @param {import("./gate.js").Gate} gate
     * @param {{ live: () => boolean, onWake: () => void, delegate: (schedule: string) => import("@agex-ts/world").SessionRunner, landed: () => Promise<void> }} host
     */
    constructor(ws, gate, host) {
        this.ws = ws;
        this.name = ws.session;
        this.gate = gate;
        this.host = host;
        this.#scheduledRunner = (_, spec) => {
            if (this.#stop.signal.aborted || !host.live() || !canDelegate(this.name, spec)) return null;
            return host.delegate(spec.name);
        };
        this.#scheduler = new Scheduler([ws], { hold: scheduleHold, onWake: host.onWake, scheduledRunner: this.#scheduledRunner });
    }

    /** @type {string | null} */
    issue = null;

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
            if (signal.aborted) return;
            this.issue = "Studio couldn’t start the schedule clock";
            console.warn(`${this.name}: couldn't lead its clock`, error);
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
                    this.#track(fire.result).catch((error) => console.warn(`${this.name}: schedule ${fire.name} failed`, error));
                }
            } finally {
                release();
            }
        } finally {
            idle?.();
        }
    }

    /** @param {Promise<FireResult>} fire */
    #track(fire, manual = false) {
        const release = this.#retain();
        const done = fire.then(async (result) => {
            // Scheduler already forwards automatic wakes to the host.
            if (manual && result.wake) this.host.onWake();
            if (result.commit && !this.#stop.signal.aborted) await this.host.landed();
            return result;
        }).finally(() => {
            this.#running.delete(done);
            release();
        });
        this.#running.add(done);
        return done;
    }

    /** Reject stale controls, including after a switch to a copied definition.
     * @param {ScheduleSpec} spec */
    async #check(spec) {
        const snapshot = await this.ws.store.schedules(this.name, { root: this.ws.root });
        const current = snapshot.specs.get(spec.name);
        if (current?.home !== this.name || current.revision !== spec.revision)
            throw new Error("The schedule changed. Check its definition and try again.");
        if (this.#stop.signal.aborted || !this.host.live()) throw new Error("The session is closing.");
        const problem = this.issue ?? scheduleHold();
        if (problem) throw new Error(problem);
    }

    /** A pause must work even when a fire in another tab owns the
     * turn lock. Touch only the local switch and shared call table.
     * @param {ScheduleSpec} spec @param {boolean} paused */
    async setPaused(spec, paused) {
        await this.#check(spec);
        const key = pauseKey(this.name, spec.name);
        if (!paused) return localStorage.removeItem(key);
        localStorage.setItem(key, "1");
        await this.#stopRunning(spec);
    }

    /** @param {ScheduleSpec} spec @param {boolean} enabled */
    async setDelegation(spec, enabled) {
        await this.#check(spec);
        const key = grantKey(this.name, spec);
        if (enabled) {
            localStorage.setItem(key, spec.revision);
        } else {
            localStorage.removeItem(key);
            await this.#stopRunning(spec);
        }
    }

    /** @param {ScheduleSpec} spec */
    async #stopRunning(spec) {
        const table = this.ws.store.calls(this.name);
        try {
            for (const row of await table.calls()) {
                if (row.fire?.name === spec.name && row.state === "running") await table.kill(row.id);
            }
        } finally {
            table.close();
        }
    }

    /** Keep the gate through admission and a share of the turn lock
     * through the last write, just like a tick. The session stays
     * responsive while the command runs.
     * @param {ScheduleSpec} spec */
    async runNow(spec) {
        const idle = await this.gate.take("sync", ["turn", "fold"]);
        if (!idle) throw new SessionBusy();
        try {
            const release = await this.takeTurn();
            if (!release) throw new Error("This session is busy in another tab. Try again when it’s free.");
            try {
                await this.#check(spec);
                const held = scheduleHold(this.name, spec);
                if (held) throw new Error(held);
                const fire = runFire(this.ws, spec.name, {
                    manual: true,
                    scheduledRunner: this.#scheduledRunner,
                    alert: inboxAlerts(this.ws.inbox()),
                    hold: (session, current) => current.revision === spec.revision
                        ? scheduleHold(session, current) : "The schedule changed before it could run.",
                });
                return this.#track(fire, true);
            } finally {
                release();
            }
        } finally {
            idle();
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
