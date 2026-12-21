import { turnCommands } from "./commands.js";
import { sendFailure } from "./contract.js";
import { sessionDirectory } from "./directory.js";
import { turnEvents } from "./events.js";

/** @typedef {import("./contract.js").Hub} Hub */
/** @typedef {import("../session.svelte.js").ChatSession} ChatSession */

/**
 * One host per Studio. Opening hands the chat's lifetime to the host,
 * even if Studio already had it open. A view only owns its subscription.
 * Studio keeps the single registry, including the retention locks.
 *
 * closeSession and shutdown belong to the host, outside the Spoke's Hub
 * contract. Both drain work. Use stop explicitly to interrupt a turn.
 *
 * @implements {Hub}
 */
export class LocalHub {
    #studio;
    #directory;
    #commands;
    #events;
    // A delete and reopen under the same name doesn't transfer ownership.
    /** @type {WeakSet<ChatSession>} */
    #managed = new WeakSet();
    /** @type {Map<string, Set<Promise<unknown>>>} */
    #pending = new Map();
    /** @type {Map<string, Promise<void>>} */
    #closing = new Map();
    /** @type {Promise<void> | null} */
    #shutdown = null;

    /** @param {import("../studio.svelte.js").Studio} studio */
    constructor(studio) {
        this.#studio = studio;
        this.#directory = sessionDirectory(studio, (session) => this.#managed.add(session));
        this.#commands = turnCommands((name) => this.#opened(name));
        this.#events = turnEvents((name) => this.#opened(name));
    }

    /** @param {string} name */
    #opened(name) {
        const session = this.#studio.opened(name);
        return session && this.#managed.has(session) ? session : undefined;
    }

    /** @param {string} [name] */
    #check(name) {
        if (this.#shutdown) throw new Error("the Hub is shut down");
        if (name !== undefined && this.#closing.has(name)) throw new Error("the session is closing");
    }

    /** Opening and prompt admission can both be in flight before a turn
     *  holds the gate. A close must wait for both, including inbox writes.
     *  @template T
     *  @param {string} name @param {Promise<T>} work */
    async #track(name, work) {
        const pending = this.#pending.get(name) ?? new Set();
        this.#pending.set(name, pending);
        pending.add(work);
        try {
            return await work;
        } finally {
            pending.delete(work);
            if (!pending.size) this.#pending.delete(name);
        }
    }

    async listSessions() {
        this.#check();
        return this.#directory.listSessions();
    }

    /** @param {string} name */
    async openSession(name) {
        this.#check(name);
        return this.#track(name, this.#directory.openSession(name));
    }

    /** @param {string} name */
    async getRuns(name) {
        this.#check();
        return this.#directory.getRuns(name);
    }

    /** @param {string} name @param {(update: import("./contract.js").Observation) => void} listener */
    watch(name, listener) {
        this.#check(name);
        return this.#events.watch(name, listener);
    }

    /** @param {string} name @param {string} prompt */
    send(name, prompt) {
        return this.#submit(name, prompt, false);
    }

    /** A remote admission that starts a turn must include its runtime ID.
     *  @param {string} name @param {string} prompt */
    sendTracked(name, prompt) {
        return this.#submit(name, prompt, true);
    }

    /** @param {string} name @param {string} prompt @param {boolean} tracked */
    async #submit(name, prompt, tracked) {
        try {
            this.#check(name);
        } catch (error) {
            return sendFailure("not-sent", error);
        }
        return this.#track(name, this.#commands.send(name, prompt, tracked));
    }

    /** Stop stays available while a close waits for a running turn.
     *  @param {string} name */
    stop(name) {
        return this.#commands.stop(name);
    }

    /** Release this chat and its lock, leaving the stored session intact.
     *  @param {string} name */
    closeSession(name) {
        const closing = this.#closing.get(name);
        if (closing) return closing;
        const done = this.#drain(name).finally(() => this.#closing.delete(name));
        this.#closing.set(name, done);
        return done;
    }

    /** @param {string} name */
    async #drain(name) {
        await Promise.allSettled(this.#pending.get(name) ?? []);
        const session = this.#opened(name);
        if (session) await this.#studio.retire(session);
    }

    /** Terminal. Include opens still waiting for the store or a lock. */
    shutdown() {
        return this.#shutdown ??= this.#drainAll();
    }

    async #drainAll() {
        const names = new Set([...this.#pending.keys(), ...this.#closing.keys()]);
        for (const session of this.#studio.openSessions()) {
            if (this.#managed.has(session)) names.add(session.name);
        }
        const results = await Promise.allSettled([...names].map((name) => this.closeSession(name)));
        const errors = results.filter((r) => r.status === "rejected").map((r) => r.reason);
        if (errors.length) throw new AggregateError(errors, "couldn't close every Hub session");
    }
}
