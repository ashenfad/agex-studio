import { errorText } from "../errors.js";
import { readLocal, writeLocal } from "../local.js";
import { openReplicas } from "./session-replicas.js";

/** @typedef {import("./remote.js").RemoteHub} Remote */
/** @typedef {import("./replica-source.js").ReplicaRoster} Roster */
/** @typedef {Awaited<ReturnType<typeof openReplicas>>} Library */

const key = "agex-connected-hub";

export function rememberedHub() {
    return readLocal(key) || null;
}

/** One installation per browser profile. Never use the display name,
 * URL or a port's rotating event identity to reopen the library.
 * @param {string | null} previous @param {string | null} next */
async function remember(previous, next) {
    await navigator.locks.request(key, () => {
        const current = rememberedHub();
        if (current !== previous && current !== next) throw new Error("The selected Hub changed in another tab. Reload Studio.");
        if (!writeLocal(key, next ?? "")) throw new Error("Unable to save the Hub on this device.");
    });
}

/**
 * Only the roster is automatic on a new installation. A successful
 * download opts that session into future pulls. Serialize one page's
 * scans and explicit downloads. The store arbitrates between tabs.
 */
export class ReplicaSync {
    /** @type {Library | null} */
    library = $state.raw(null);
    /** @type {Roster | null} */
    roster = $state.raw(null);
    /** @type {Awaited<ReturnType<Library["downloads"]>>} */
    copies = $state.raw([]);
    /** @type {Remote | null} */
    remote = $state.raw(null);
    problem = $state("");
    syncing = $state(false);

    /** @type {Remote | null} */
    #connection = null;
    /** @type {string | null} */
    #id = null;
    #open;
    #tail = Promise.resolve();
    /** @type {Promise<void> | null} */
    #pending = null;
    #closed = false;

    /** @param {typeof openReplicas} open */
    constructor(open = openReplicas) {
        this.#open = open;
    }

    /** @param {() => Promise<void>} work */
    #queue(work) {
        const done = this.#tail.then(async () => {
            if (this.#closed) return;
            this.syncing = true;
            try { await work(); }
            finally { this.syncing = false; }
        });
        this.#tail = done.catch(() => {});
        return done;
    }

    restore() {
        return this.#queue(async () => {
            const id = rememberedHub();
            if (!id || this.library) return;
            const library = await this.#open(id);
            this.library = library;
            this.#id = id;
            this.roster = await library.roster();
            this.copies = await library.downloads();
        });
    }

    /** Pass a freshly authenticated port, including on reconnect.
     * @param {Remote} remote @param {string} [expected] */
    attach(remote, expected) {
        if (this.#closed || this.#connection) throw new Error("Hub already connected or closed");
        this.#connection = remote;
        return this.#queue(async () => {
            if (remote !== this.#connection) return;
            try {
                const roster = await remote.replicaRoster();
                if (remote !== this.#connection) return;
                const prior = rememberedHub();
                if ((expected && expected !== roster.id) || (prior && prior !== roster.id) || (this.#id && this.#id !== roster.id)) {
                    throw new Error("Different Hub. Connect to the saved Hub or forget it first.");
                }
                const library = this.library ?? await this.#open(roster.id);
                try {
                    await library.saveRoster(roster);
                    if (remote !== this.#connection) return;
                    await remember(prior, roster.id);
                    this.#id = roster.id;
                    this.library = library;
                    this.roster = roster;
                } finally {
                    if (library !== this.library) await library.close();
                }
                if (remote !== this.#connection) return;
                this.remote = remote;
                await this.#update(library, remote, roster);
            } catch (error) {
                if (remote === this.#connection) this.disconnect();
                throw error;
            }
        });
    }

    /** Refresh immutable snapshots. An ended event arriving during a
     * scan always gets a subsequent scan, even if the timer also fires. */
    refresh() {
        const remote = this.remote;
        if (!remote) return Promise.resolve();
        return this.#pending ??= this.#queue(async () => {
            if (remote !== this.#connection) return;
            this.#pending = null;
            const library = this.library;
            if (!library) return;
            try {
                const roster = await remote.replicaRoster();
                if (remote !== this.#connection) return;
                if (roster.id !== this.roster?.id || roster.id !== rememberedHub()) {
                    this.disconnect();
                    throw new Error("Hub changed. Reload Studio.");
                }
                // Another tab may have written an older roster while
                // this page was hidden. Reconcile the shared record too.
                const next = JSON.stringify(roster);
                if (JSON.stringify(await library.roster()) !== next) await library.saveRoster(roster);
                if (JSON.stringify(this.roster) !== next) this.roster = roster;
                await this.#update(library, remote, roster);
            } catch (error) {
                this.problem = errorText(error);
            }
        });
    }

    /** @param {Library} library @param {Remote} remote @param {Roster} roster */
    async #update(library, remote, roster) {
        const copies = await library.downloads();
        const saved = new Map(copies.map(row => [row.name, row.head]));
        let problem = "";
        for (const row of roster.sessions) {
            if (remote !== this.#connection) break;
            if (!saved.has(row.name) || saved.get(row.name) === row.head) continue;
            try {
                await library.pull(remote, row, { refresh: true });
            } catch (error) {
                // Leave the last complete copy readable. A later scan
                // will retry this session even if no more turns arrive.
                problem ||= (row.title || row.name) + " · " + errorText(error);
            }
        }
        // A chat subscribes and refreshes when first opened. Preserve
        // its selection on a no-op refresh to avoid re-subscribing.
        const updated = await library.downloads();
        if (JSON.stringify(updated) !== JSON.stringify(this.copies)) this.copies = updated;
        if (remote === this.#connection) this.problem = problem;
    }

    /** @param {string} name */
    download(name) {
        const remote = this.remote;
        return this.#queue(async () => {
            const row = this.roster?.sessions.find(s => s.name === name);
            if (!remote || remote !== this.#connection || !row || !this.library) throw new Error("Connect to download this session.");
            if (this.#id !== rememberedHub()) throw new Error("Hub changed. Reload Studio.");
            await this.library.pull(remote, row);
            this.copies = await this.library.downloads();
        });
    }

    /** @param {string} name */
    remove(name) {
        return this.#queue(async () => {
            if (!this.library) return;
            await this.library.remove(name);
            this.copies = await this.library.downloads();
        });
    }

    disconnect() {
        const remote = this.#connection;
        this.#connection = this.remote = null;
        this.#pending = null;
        remote?.disconnect();
    }

    // A deliberate switch, after removing local copies. No mutation of
    // a Hub session, Local Studio, an installed app or its pending edits.
    forget() {
        this.disconnect();
        return this.#queue(async () => {
            if (this.library && (await this.library.downloads()).length) throw new Error("Remove downloaded sessions first.");
            await remember(this.#id, null);
            this.#id = null;
            await this.library?.close();
            this.library = this.roster = null;
            this.copies = [];
            this.problem = "";
        });
    }

    async close() {
        this.#closed = true;
        this.disconnect();
        await this.#tail;
        await this.library?.close();
    }
}
