import { SvelteMap, SvelteSet } from "svelte/reactivity";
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

/** Times to ask for a session that moves on as it's fetched. A busy one
 *  saves with every step. */
const TRIES = 3;
/** @param {unknown} error */
const movedOn = error => /Session changed/.test(errorText(error));
/** Whether another tab, or its removal here, got ahead of a scan.
 *  @param {unknown} error */
const overtaken = error => /Download (changed|removed)/.test(errorText(error));

/** Downloads share one connection. More at once only delays them all. */
const AT_ONCE = 3;

/**
 * Only the roster is automatic on a new installation. A successful
 * download opts that session into future pulls. Serialize one page's
 * scans. Explicit downloads run beside them, a few at a time, so one
 * large session holds up neither the others nor new turns. The store
 * arbitrates between them, and between tabs.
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
    /** Sessions at work (see `status.js`), as the Hub last said. Kept apart from
     *  the roster, which is saved for when there's no Hub to ask.
     *  @type {ReadonlySet<string>} */
    running = $state.raw(new Set());
    /** The sessions another session's note waits in, as the Hub last said.
     *  @type {ReadonlySet<string>} */
    noted = $state.raw(new Set());
    problem = $state("");
    syncing = $state(false);
    /** What the Hub has in its trash. Empty while it can't say.
     *  @type {import("./port-host.js").Trashed[]} */
    trash = $state.raw([]);
    /** Told of each copy dropped because its session was deleted.
     *  @type {(rows: { name: string, title: string }[]) => void} */
    onDrop = () => {};
    /** Whether the Hub says when what's here may be out of date. */
    told = $state(false);
    /** What to do then. */
    onNews = () => void this.refresh();
    /** Sessions being downloaded, and how far each is from 0 to 1. Null
     *  while it waits its turn or for the Hub to prepare it.
     *  @type {Record<string, number | null>} */
    downloading = $state({});
    /** Refreshes worth showing. Null until the Hub gives a size.
     *  @type {SvelteMap<string, number | null>} */
    updating = new SvelteMap();
    /** A transfer cut short, including a chat ahead of the saved roster.
     *  @type {SvelteSet<string>} */
    interrupted = new SvelteSet();
    /** @type {Map<string, { head: string, work: Promise<void> }>} */
    #pulls = new Map();

    /** @type {Remote | null} */
    #connection = null;
    /** @type {string | null} */
    #id = null;
    #open;
    #tail = Promise.resolve();
    /** @type {Promise<void> | null} */
    #pending = null;
    #closed = false;
    /** @type {Map<string, Promise<void>>} */
    #downloads = new Map();
    #running = 0;
    /** @type {(() => void)[]} */
    #waiting = [];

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

    /** @param {Remote} remote @returns {Promise<Roster>} */
    async #ask(remote) {
        const { busy = [], noted = [], ...roster } = await remote.replicaRoster();
        if (remote === this.#connection) this.noted = new Set(noted);
        if (remote === this.#connection && (busy.length !== this.running.size || !busy.every((name) => this.running.has(name)))) {
            this.running = new Set(busy);
        }
        return roster;
    }

    /** What following session `name` showed, until the Hub is asked again.
     *  @param {string} name @param {boolean} busy */
    ran(name, busy) {
        if (!this.remote || busy === this.running.has(name)) return;
        const running = new Set(this.running);
        if (busy) running.add(name);
        else running.delete(name);
        this.running = running;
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
                await this.#listen(remote);
                const roster = await this.#ask(remote);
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
                    await this.#drop(library, remote, roster);
                    this.roster = roster;
                } finally {
                    if (library !== this.library) await library.close();
                }
                if (remote !== this.#connection) return;
                this.remote = remote;
                if (await this.#update(library, remote, roster)) void this.refresh();
            } catch (error) {
                if (remote === this.#connection) this.disconnect();
                throw error;
            }
        });
    }

    /** Before the first roster, so nothing after it goes unheard.
     *  @param {Remote} remote */
    async #listen(remote) {
        if (!remote.capabilities.includes("news")) return;
        await remote.listen(() => {
            // Once what's under way is done, which may have read it already.
            void this.#tail.then(() => { if (remote === this.remote) this.onNews(); });
        });
        if (remote === this.#connection) this.told = true;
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
                // One still moving on after that is left to a later scan.
                for (let tries = 1; await this.#scan(library, remote) && tries < TRIES;) tries++;
            } catch (error) {
                // A lost connection shows as one, and isn't a problem of its own.
                if (remote === this.#connection) this.problem = errorText(error);
            }
        });
    }

    /** Whether any session moved on meanwhile, so this missed its latest.
     * @param {Library} library @param {Remote} remote */
    async #scan(library, remote) {
        const roster = await this.#ask(remote);
        if (remote !== this.#connection) return false;
        if (roster.id !== this.roster?.id || roster.id !== rememberedHub()) {
            this.disconnect();
            this.problem = "Hub changed. Reload Studio.";
            return false;
        }
        // Another tab may have written an older roster while
        // this page was hidden. Reconcile the shared record too.
        const next = JSON.stringify(roster);
        if (JSON.stringify(await library.roster()) !== next) await library.saveRoster(roster);
        await this.#drop(library, remote, roster);
        if (JSON.stringify(this.roster) !== next) this.roster = roster;
        return this.#update(library, remote, roster);
    }

    /** An open chat and a scan often ask for the same revision. Only the
     *  latest request for a session may report progress or clear it.
     *  @param {Library} library @param {Remote} remote @param {Roster["sessions"][number]} row */
    #pull(library, remote, row) {
        if (remote !== this.#connection) return;
        const { name, head } = row;
        const existing = this.#pulls.get(name);
        if (existing?.head === head) return existing.work;

        /** @type {number | null} */
        let fraction = null;
        const current = () => this.#pulls.get(name)?.work === work;
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        const work = library.pull(remote, row, {
            refresh: true,
            progress: done => {
                fraction = done || null;
                // A no-op never reports progress, even if its local check is slow.
                timer ??= setTimeout(() => {
                    if (current()) this.updating.set(name, fraction);
                }, 300);
                if (this.updating.has(name) && current()) this.updating.set(name, fraction);
            },
        }).then(copy => {
            // Publish this one now. The scan still reconciles other tabs at the end.
            if (!current()) return;
            this.interrupted.delete(name);
            if (!copy || !this.copies.some(c => c.name === name && c.head !== head)) return;
            this.copies = this.copies.map(c => c.name === name ? copy : c);
        }, error => {
            if (current()) this.interrupted.add(name);
            throw error;
        }).finally(() => {
            clearTimeout(timer);
            if (current()) {
                this.#pulls.delete(name);
                this.updating.delete(name);
            }
        });
        this.#pulls.set(name, { head, work });
        return work;
    }

    /** Bring one downloaded session up to date beside the others' scan,
     * so a turn that ended shows without waiting for them. They follow.
     * @param {string} name */
    async bring(name) {
        const { remote, library } = this;
        if (!remote || !library || !this.copies.some(row => row.name === name)) return this.refresh();
        try {
            for (let tries = 0; ; tries++) {
                const roster = await this.#ask(remote);
                const row = roster.sessions.find(s => s.name === name);
                if (remote !== this.#connection || roster.id !== this.#id || !row) return this.refresh();
                await library.saveRoster(roster);
                try {
                    await this.#pull(library, remote, row);
                    break;
                } catch (error) {
                    // It moved on, or a scan brought it here first.
                    if (tries === TRIES - 1) throw error;
                }
            }
            await this.#recount(library);
        } catch {
            // The scan tries again, and says what's wrong.
            return this.refresh();
        }
        void this.refresh();
    }

    /**
     * Drop the copies of sessions deleted from any device. Only of those
     * the Hub names: one merely missing from its roster stays here. Read
     * after the roster, so one restored in between isn't dropped. Call
     * while `this.roster` still has their titles.
     * @param {Library} library @param {Remote} remote @param {Roster} roster
     */
    async #drop(library, remote, roster) {
        if (!remote.capabilities.includes("manage")) {
            this.trash = [];
            return;
        }
        let trash;
        try {
            trash = await remote.trash();
        } catch (error) {
            // The sessions still sync. A later scan asks again.
            console.warn("reading the Hub's trash failed:", error);
            return;
        }
        if (remote !== this.#connection) return;
        const { sessions, gone } = trash;
        if (JSON.stringify(sessions) !== JSON.stringify(this.trash)) this.trash = sessions;
        const live = new Set(roster.sessions.map(row => row.name));
        const deleted = new Set([...sessions.map(row => row.name), ...gone].filter(name => !live.has(name)));
        const dropped = (await library.downloads()).filter(row => deleted.has(row.name));
        if (!dropped.length) return;
        for (const { name } of dropped) await library.remove(name);
        const titled = [...sessions, ...this.roster?.sessions ?? []];
        this.copies = await library.downloads();
        this.onDrop(dropped.map(({ name }) => ({ name, title: titled.find(row => row.name === name)?.title ?? "" })));
    }

    /** Whether any moved on since `roster`, which is no problem.
     * @param {Library} library @param {Remote} remote @param {Roster} roster */
    async #update(library, remote, roster) {
        const copies = await library.downloads();
        const saved = new Map(copies.map(row => [row.name, row.head]));
        for (const name of this.interrupted) {
            if (!saved.has(name) || roster.sessions.some(row => row.name === name && row.head === saved.get(name))) {
                this.interrupted.delete(name);
            }
        }
        let problem = "";
        let moved = false;
        for (const row of roster.sessions) {
            if (remote !== this.#connection) break;
            if (!saved.has(row.name) || saved.get(row.name) === row.head) continue;
            try {
                await this.#pull(library, remote, row);
            } catch (error) {
                // `bring` was ahead of this scan.
                const now = (await library.downloads()).find(copy => copy.name === row.name);
                if (now && now.head !== saved.get(row.name)) continue;
                if (movedOn(error) || overtaken(error)) {
                    moved = true;
                    continue;
                }
                // Leave the last complete copy readable. A later scan
                // will retry this session even if no more turns arrive.
                problem ||= (row.title || row.name) + " · " + errorText(error);
            }
        }
        await this.#recount(library);
        if (remote !== this.#connection) return false;
        this.problem = problem;
        return moved;
    }

    /** A chat subscribes and refreshes when first opened. Preserve its
     * selection on a no-op refresh to avoid re-subscribing.
     * @param {Library} library */
    async #recount(library) {
        const updated = await library.downloads();
        if (JSON.stringify(updated) !== JSON.stringify(this.copies)) this.copies = updated;
    }

    /** Asking again for one under way joins it.
     *  @param {string} name @param {string} [forkOf] the session it was just forked from */
    download(name, forkOf) {
        const existing = this.#downloads.get(name);
        if (existing) return existing;
        const remote = this.remote;
        this.downloading[name] = null;
        const work = this.#download(name, remote, forkOf).finally(() => {
            this.#downloads.delete(name);
            delete this.downloading[name];
        });
        this.#downloads.set(name, work);
        return work;
    }

    /** @param {string} name @param {Remote | null} remote @param {string} [forkOf] */
    async #download(name, remote, forkOf) {
        if (this.#running >= AT_ONCE) await new Promise(resolve => this.#waiting.push(() => resolve(undefined)));
        else this.#running++;
        try {
            for (let tries = 0; ; tries++) {
                const row = this.roster?.sessions.find(s => s.name === name);
                const { library } = this;
                if (this.#closed || !remote || remote !== this.#connection || !library) {
                    throw new Error("Connect to download this session.");
                }
                if (!row) throw new Error("It’s no longer on the Hub.");
                if (this.#id !== rememberedHub()) throw new Error("Hub changed. Reload Studio.");
                try {
                    await library.pull(remote, row, { forkOf, progress: done => { this.downloading[name] = done; } });
                    break;
                } catch (error) {
                    // A turn ended there since the last roster.
                    if (!movedOn(error)) throw error;
                    if (tries === TRIES - 1) throw new Error("This session is changing. Try again in a moment.");
                    await this.refresh();
                }
            }
            const { library } = this;
            if (library) this.copies = await library.downloads();
        } finally {
            const next = this.#waiting.shift();
            if (next) next();
            else this.#running--;
        }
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
        for (const name of this.#pulls.keys()) this.interrupted.add(name);
        this.#pulls.clear();
        this.updating.clear();
        this.told = false;
        this.#pending = null;
        this.trash = [];
        this.running = new Set();
        this.noted = new Set();
        this.problem = "";
        remote?.disconnect();
    }

    // A deliberate switch, after removing local copies. No mutation of
    // a Hub session, Local Studio, an installed app or its pending edits.
    forget() {
        this.disconnect();
        return this.#queue(async () => {
            await Promise.allSettled(this.#downloads.values());
            if (this.library && (await this.library.downloads()).length) throw new Error("Remove downloaded sessions first.");
            await remember(this.#id, null);
            this.#id = null;
            await this.library?.close();
            this.library = this.roster = null;
            this.copies = [];
            this.interrupted.clear();
            this.problem = "";
        });
    }

    async close() {
        this.#closed = true;
        this.disconnect();
        await Promise.allSettled([this.#tail, ...this.#downloads.values()]);
        await this.library?.close();
    }
}
