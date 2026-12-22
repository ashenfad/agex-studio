// One clock per resident Hub. World owns occurrence claims, catch-up,
// landing and alert receipts. Neither a Spoke nor a timer owns a fire.
import { Scheduler, inboxAlerts, runFire } from "@agex-ts/world";

export class HubClock {
    #workspaces;
    #hold;
    #scheduledRunner;
    #onWake;
    #afterTick;
    #scheduler;
    #now;
    #interval;
    #timer;
    #ticks = Promise.resolve();
    #controls = new Set();
    /** Work under way by session, for one to be let go of. */
    #running = new Map();
    #closing;

    constructor({ workspaces, hold = () => null, scheduledRunner, onWake, afterTick, now, interval = 3000 }) {
        this.#workspaces = workspaces;
        this.#hold = hold;
        this.#scheduledRunner = scheduledRunner;
        this.#onWake = onWake;
        this.#afterTick = afterTick;
        this.#now = now;
        this.#interval = interval;
        this.#scheduler = new Scheduler(workspaces, {
            hold, scheduledRunner, onWake: name => this.#wake(name),
        });
    }

    async #wake(name) {
        if (this.#closing) return;
        // A failed nudge must not fail an already settled manual run.
        // The next scan can still see the durable note.
        try {
            await this.#onWake?.(name);
        } catch (error) {
            console.warn("Hub wake failed", error);
        }
    }

    start() {
        if (this.#closing) throw new Error("Hub clock closed");
        if (this.#timer || !this.#interval) return;
        let polling = false;
        const poll = async () => {
            if (polling || this.#closing) return;
            polling = true;
            try { await this.tick(); }
            catch (error) { console.warn("Hub clock failed to tick", error); }
            finally { polling = false; }
        };
        this.#timer = setInterval(poll, this.#interval);
        void poll();
    }

    // Serialize scans, including the host's inbox check. Don't wait on
    // commands here, so that even a long command can be stopped mid-run.
    tick() {
        if (this.#closing) return Promise.reject(new Error("Hub clock closed"));
        const tick = this.#ticks.then(async () => {
            // Only pin the time for deterministic hosts. In production
            // World checks the wall clock again at admission.
            const fires = await this.#scheduler.tick(this.#now ? this.#now() / 1000 : undefined);
            for (const { session, name, result } of fires) {
                result.catch(error => console.warn(`${session}: schedule ${name} failed`, error));
                this.#track(session, result);
            }
            if (!this.#closing) await this.#afterTick?.();
            return fires;
        });
        this.#ticks = tick.catch(() => {});
        return tick;
    }

    #track(session, work) {
        const running = this.#running.get(session) ?? new Set();
        this.#running.set(session, running.add(work));
        void work.catch(() => {}).finally(() => {
            running.delete(work);
            if (!running.size && this.#running.get(session) === running) this.#running.delete(session);
        });
    }

    get busy() { return this.#running.size > 0; }

    // The Scheduler drains its own work. Also drain explicit requests
    // before the host releases the workspace, hold store and inbox.
    #control(fn) {
        if (this.#closing) return Promise.reject(new Error("Hub clock closed"));
        const task = fn();
        this.#controls.add(task);
        return task.finally(() => this.#controls.delete(task));
    }

    runNow(ws, spec) {
        return this.#control(async () => {
            if (spec.home !== ws.session || !spec.revision) throw new Error("Invalid schedule");
            // A file pause suppresses automatic runs only. Hub holds
            // apply to both and World checks again after claiming.
            const fire = runFire(ws, spec.name, {
                manual: true,
                now: this.#now ? this.#now() / 1000 : undefined,
                alert: inboxAlerts(ws.inbox()),
                scheduledRunner: this.#scheduledRunner,
                hold: (name, current) => current.revision === spec.revision
                    ? this.#hold(name, current) : "The schedule changed before it could run.",
            });
            this.#track(ws.session, fire);
            const result = await fire;
            if (result.wake) void this.#wake(ws.session);
            return result;
        });
    }

    // The host writes the hold first. An admission that hasn't published
    // its row yet will observe the hold on World's post-claim check.
    cancel(ws, spec) {
        return this.#control(() => stopFires(ws, row => row.fire.name === spec.name));
    }

    // Before a session's workspace closes. The host holds its schedules
    // first, so once a scan already under way is through, no more start.
    retire(ws) {
        return this.#control(async () => {
            await this.#ticks;
            await stopFires(ws, () => true);
            await Promise.allSettled(this.#running.get(ws.session) ?? []);
        });
    }

    cancelAll() {
        return this.#control(async () => {
            const workspaces = await this.#workspaces();
            const stops = await Promise.allSettled(workspaces.map(ws => stopFires(ws, () => true)));
            const failed = stops.find(stop => stop.status === "rejected");
            if (failed) throw failed.reason;
        });
    }

    close() {
        clearInterval(this.#timer);
        return this.#closing ??= Promise.allSettled([this.#ticks, ...this.#controls])
            .then(() => this.#scheduler.close());
    }
}

async function stopFires(ws, matches) {
    const table = ws.store.calls(ws.session);
    try {
        for (const row of await table.calls()) {
            if (row.fire && row.state === "running" && matches(row)) await table.kill(row.id);
        }
    } finally {
        table.close();
    }
}
