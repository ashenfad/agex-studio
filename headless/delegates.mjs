import { Agent } from "agex-ts";

// One instance per top-level session for the life of the Hub. Reserve a
// start synchronously so a fire and an inbox wake can never spend it twice.
export class Allowance {
    #now;
    #capacity;
    #interval;
    #left;
    #nextAt = null;

    constructor({ now = Date.now, capacity = 10, interval = 3_600_000 } = {}) {
        if (!Number.isSafeInteger(capacity) || capacity < 1 ||
            !Number.isSafeInteger(interval) || interval < 1) {
            throw new RangeError("Expected a positive capacity and interval");
        }
        this.#now = now;
        this.#capacity = this.#left = capacity;
        this.#interval = interval;
    }

    #replenish(now) {
        if (this.#nextAt === null || now < this.#nextAt) return;
        const earned = 1 + Math.floor((now - this.#nextAt) / this.#interval);
        this.#left = Math.min(this.#capacity, this.#left + earned);
        this.#nextAt = this.#left === this.#capacity ? null : this.#nextAt + earned * this.#interval;
    }

    take() {
        const now = this.#now();
        this.#replenish(now);
        if (!this.#left) return false;
        this.#left--;
        this.#nextAt ??= now + this.#interval;
        return true;
    }

    heard() {
        this.#left = this.#capacity;
        this.#nextAt = null;
    }

    status() {
        this.#replenish(this.#now());
        return { left: this.#left, capacity: this.#capacity, nextAt: this.#nextAt };
    }
}

// World owns the child branch, the per-occurrence scope and quiet answers.
// Each new ask or resume enters run once. There are no child wake loops.
export function scheduledRunner({ model, modelFor, compaction = null, allowance, hold }) {
    const agentFor = model => new Agent({
        model, settings: { maxTokens: 16000 }, maxToolCalls: 60, compaction,
        primer: "You are running an unattended check. Report findings in your reply. File changes stay on your branch. Database writes are live. You have no browser, approval tools, scheduling or further delegation.",
    });
    const fixed = modelFor ? null : agentFor(model);
    return (home, spec) => ({
        async run(name, task, { signal }) {
            signal.throwIfAborted();
            // Start from a closed set of capabilities. Only the managed
            // worker and the Hub's session-scoped, restore-free DB carry over.
            const { code, hostObjects } = home.settings.profile;
            if (code?.worker?.target !== "browser" || typeof code.worker.factory !== "function") {
                throw new Error("Scheduled delegation requires a managed Chromium worker");
            }
            const db = hostObjects?.db;
            // A long command may reach its first ask after the owner
            // paused the job, before cancellation reaches the command.
            const reason = hold?.(home.session, spec);
            if (reason) throw new Error(reason);
            // Inherit the home choice, with separate provider affinity
            // for the child. Pin it before opening the child branch.
            const agent = fixed ?? agentFor(modelFor(home.session, name));
            if (!allowance(home.session).take()) throw new Error("Background start allowance exhausted");
            const child = await home.store.open(name, {
                ...home.settings,
                profile: { code, hostObjects: db ? { db } : {} },
            });
            let delegate;
            const stop = () => delegate.cancel("stopped");
            try {
                signal.throwIfAborted();
                delegate = agent.session(child, { toolOptions: { vision: true, detach: false } });
                signal.addEventListener("abort", stop, { once: true });
                const result = await delegate.say(`[Scheduled check for ${home.session}, ${spec.name}]\n\n${task}`);
                if (result.status === "completed") return result.text;
                return { status: "failed", text: result.message ?? result.status };
            } finally {
                signal.removeEventListener("abort", stop);
                try { await delegate?.close(); }
                finally { await child.close(); }
            }
        },
    });
}
