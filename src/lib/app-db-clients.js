/**
 * The page's side of the app databases: the tab's database worker
 * (`db-worker.js`), started on first use, and a client for each
 * database a session here has used, connected on first use and kept
 * until no session here needs it.
 *
 * Which database a session uses is the registry's to say (`app-db.js`):
 * a fork shares its parent's or takes a copy of its own, and deleting a
 * session drops its entry. A
 * delegate (`lead.scout`) works for the session it was asked by, and
 * uses that session's database: the registry names top-level sessions
 * only.
 * The database itself, its file and its log, stays after the last
 * session naming it is deleted, for a sweep of the databases no session
 * names to delete (`sweepUnnamed`).
 */

import { hasSyncHead } from "@agex-ts/kvgit";
import { connect } from "@agex-ts/kvsql/client";
import { DB_BRANCHES, REGISTRY, dbBranch, dbOf, dropDbRecord, ensureDb, nameDb, newDbId, sessionsNaming, shareDb, unlinkDb, unnamedDbs } from "./app-db.js";
import { mayHaveWritten } from "./app-db-bridge.js";
import { dbRestores } from "./db-restore.svelte.js";
import { announceDbChange } from "./hub/db-notices.js";
import { withDbLock } from "./hub/device-db.js";
import { askPersist } from "./persist.js";
import { openStore } from "./store.js";
import { sweepTestDbs } from "./test-dbs.js";

/** @typedef {import("@agex-ts/kvsql/client").DatabaseClient} DatabaseClient */
/** @typedef {import("@agex-ts/kvsql/client").WorkerLike} WorkerLike */
/** @typedef {import("./app-db.js").DbRef} DbRef */
/** @typedef {import("@agex-ts/kvsql/client").Checkpoint} Checkpoint A checkpoint of a database. */
/** @typedef {import("@agex-ts/kvsql/client").RestoreResult} RestoreResult */

/** How a database names itself in its errors. */
export const DB_LABEL = "agex.db";

/**
 * The session whose database session `name` uses: itself, or for a
 * delegate (`lead.scout.notes`), the top-level session it works for.
 * @param {string} name
 */
export const dbOwner = (name) => name.split(".")[0] ?? name;

/** @param {string} id */
export const hostDbKey = (id) => "host:" + id;

/** @type {WeakMap<DatabaseClient, {id: string, raw: DatabaseClient}>} */
const clients = new WeakMap();

/** @param {PropertyKey} op @param {unknown[]} args @param {any} value */
function changed(op, args, value) {
    if (op === "query" || op === "transaction") return mayHaveWritten({ op, args }, { value, error: null });
    if (op === "call" && typeof args[0] === "string" && args[0].startsWith("kv.")) {
        return mayHaveWritten({ op: "kv", args: [args[0].slice(3)] }, { value, error: null });
    }
    if (op === "restore") return value.how !== "none";
    if (op === "rebase" || op === "adopt") return value.status !== "up-to-date" && value.status !== "conflict";
    return op === "newEpoch";
}

/**
 * kvsql elects a worker across tabs. A Hub operation makes several
 * calls to that worker, so ordinary clients have to take the same Web
 * Lock for each call. Keep detached test copies independent.
 * @type {typeof connect}
 */
function connectStudio(worker, config, options) {
    const raw = connect(worker, config, options);
    if (config.detached) return raw;
    const key = hostDbKey(config.id);
    const client = new Proxy(raw, {
        get(target, property) {
            const member = Reflect.get(target, property);
            if (typeof member !== "function" || Object.hasOwn(Object.prototype, property)) return member;
            return (/** @type {unknown[]} */ ...args) => withDbLock(key, async () => {
                const value = await Reflect.apply(member, target, args);
                try {
                    if (changed(property, args, value)) announceDbChange(key);
                } catch { /* Never turn a successful write into an error. */ }
                return value;
            });
        },
    });
    clients.set(client, { id: config.id, raw });
    return client;
}

/** Use only inside a host operation taking hostDbKey(id) itself.
 *  Check the actual worker binding too: a registry change in another
 *  tab can leave this page holding an older client.
 *  @param {DatabaseClient} client @param {string} id */
export function hostDbClient(client, id) {
    const binding = clients.get(client);
    if (!binding || binding.id !== id) throw new Error("Wrong database client");
    return binding.raw;
}

/** The OPFS directory every database's directory is in (`db-worker.js`). */
const DB_ROOT = "agex-db";

/** Whether database `id` has a directory in OPFS. @param {string} id */
async function hasFiles(id) {
    try {
        await (await (await navigator.storage.getDirectory()).getDirectoryHandle(DB_ROOT)).getDirectoryHandle(id);
        return true;
    } catch (e) {
        if (e instanceof DOMException && e.name === "NotFoundError") return false;
        throw e;
    }
}

/**
 * The part of the Web Locks API the sweep reads.
 * @typedef {{ query(): Promise<{ held?: { name?: string }[], pending?: { name?: string }[] }> }} LockQuery
 */

/** The tab's database worker, as Vite bundles it. */
async function startWorker() {
    const { default: url } = await import("./db-worker.js?worker&url");
    return new Worker(url, { type: "module", name: "agex-db" });
}

/**
 * A database as the session dialog shows it: its id, its file's size,
 * its tables, and the sessions naming it.
 * @typedef {{ id: string, bytes: number, tables: string[], sessions: string[] }} DbSummary
 */

/**
 * A database's client, and the sessions here that have asked for it.
 * @typedef {{ ref: DbRef, client: Promise<DatabaseClient>, users: Set<string> }} Held
 */

export class AppDbs {
    /** @type {() => Promise<import("@agex-ts/world").Store>} */
    #store;
    /** @type {() => Promise<WorkerLike>} */
    #start;
    /** @type {typeof connect} */
    #connect;
    /** @type {() => Promise<boolean>} */
    #persist;
    /** @type {() => Promise<unknown>} */
    #sweep;
    /** @type {(id: string) => void} */
    #restored;
    /** @type {() => LockQuery} */
    #locks;
    /** @type {(id: string) => Promise<boolean>} */
    #files;
    /** The sweep of unnamed databases running in this page. @type {Promise<unknown>} */
    #sweeping = Promise.resolve();
    /** Whether this page has swept the copies closed tabs left. */
    #swept = false;
    /** @type {Promise<WorkerLike> | null} */
    #worker = null;
    /** Whether persistent storage has been asked for on this page. */
    #askedPersist = false;
    /** By database id. @type {Map<string, Held>} */
    #held = new Map();
    /** Each session's database, once looked up. @type {Map<string, Promise<DbRef>>} */
    #refs = new Map();
    /** Sessions deleted here, whose databases are never asked for again. @type {Set<string>} */
    #forgotten = new Set();

    /**
     * @param {{ store?: () => Promise<import("@agex-ts/world").Store>, start?: () => Promise<WorkerLike>, connect?: typeof connect, persist?: () => Promise<boolean>, sweep?: () => Promise<unknown>, restored?: (id: string) => void, locks?: () => LockQuery, files?: (id: string) => Promise<boolean> }} [deps]
     *   the store the registry is on, how the worker starts, how a
     *   client connects to it, how persistent storage is asked for, how
     *   test copies left by closed tabs are swept, how a restore is
     *   announced to the apps on the database, which Web Locks the tabs
     *   hold, and whether a database has files here (each replaceable
     *   in tests)
     */
    constructor({
        store = openStore,
        start = startWorker,
        connect: connectTo = connectStudio,
        persist = askPersist,
        sweep = sweepTestDbs,
        restored = (id) => dbRestores.announce(id),
        locks = () => navigator.locks,
        files = hasFiles,
    } = {}) {
        this.#store = store;
        this.#start = start;
        this.#connect = connectTo;
        this.#persist = persist;
        this.#sweep = sweep;
        this.#restored = restored;
        this.#locks = locks;
        this.#files = files;
    }

    /** The worker, started once; a start that failed is tried again next time. */
    #workerNow() {
        const starting = (this.#worker ??= this.#start());
        starting.catch(() => {
            if (this.#worker === starting) this.#worker = null;
        });
        return starting;
    }

    /** Session `name`'s database as the registry names it (named now if
     *  none is yet). @param {string} name */
    #refOf(name) {
        let ref = this.#refs.get(name);
        if (ref === undefined) {
            ref = this.#store().then((store) => ensureDb(store, name));
            this.#refs.set(name, ref);
            ref.catch(() => {
                if (this.#refs.get(name) === ref) this.#refs.delete(name);
            });
        }
        return ref;
    }

    /**
     * Session `name`'s database client: its database named in the
     * registry if it has none yet, the worker started and the client
     * connected on first use. Sessions naming the same database share
     * one client, as do a session and its delegates (`dbOwner`). A
     * deleted session has none.
     *
     * @param {string} session
     * @param {string} [user] who uses it: the session, by default; the
     *   sync borrows it as `sync:<session>`, and releases that
     * @returns {Promise<DatabaseClient>}
     */
    async dbFor(session, user) {
        const name = dbOwner(session);
        this.#refuseForgotten(name);
        const ref = await this.#refOf(name);
        // deleted while its database was looked up: `forget` unlinks it
        this.#refuseForgotten(name);
        let held = this.#held.get(ref.id);
        if (held === undefined) {
            // the browser's storage is the database's only copy until sync
            // carries it: ask that it be kept, once a page, when an app
            // first keeps data
            if (!this.#askedPersist) {
                this.#askedPersist = true;
                void this.#persist().catch(() => {});
            }
            /** @type {Held} */
            const made = {
                ref,
                client: this.#workerNow().then((worker) =>
                    this.#connect(worker, { id: ref.id, branch: ref.branch, label: DB_LABEL }, {
                        onFlushError: (e) => console.warn(`${DB_LABEL} (${ref.id}): a flush failed; it is retried later:`, e),
                    }),
                ),
                users: new Set(),
            };
            made.client.catch(() => {
                if (this.#held.get(ref.id) === made) this.#held.delete(ref.id);
            });
            this.#held.set(ref.id, made);
            held = made;
        }
        held.users.add(user ?? name);
        return held.client;
    }

    /** @param {string} name */
    #refuseForgotten(name) {
        if (this.#forgotten.has(name)) throw new Error(`${DB_LABEL}: session ${name} is deleted`);
    }

    /**
     * A database of a test's own: a copy of session `name`'s (a
     * delegate's lead's) as it stands now, transactions not yet flushed
     * included, or an empty one if the session has none yet or `empty`
     * is asked. It is detached: what the test writes is recorded in no
     * log and never reaches the session's database. The caller deletes
     * it (`delete()`) when the test ends.
     *
     * @param {string} name
     * @param {{ empty?: boolean }} [options]
     * @returns {Promise<DatabaseClient>}
     */
    async testDb(name, { empty = false } = {}) {
        if (!this.#swept) {
            this.#swept = true;
            void this.#sweep().catch((e) => console.warn(`${DB_LABEL}: sweeping old test copies failed:`, e));
        }
        const bytes = crypto.getRandomValues(new Uint8Array(8));
        const id = `test-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
        const config = { id, label: DB_LABEL, detached: true };
        const owner = dbOwner(name);
        // looking names no database: a session without one tests on an empty one
        if (!empty && !this.#forgotten.has(owner) && (await dbOf(await this.#store(), owner)) !== null) {
            // made by the worker holding the session's database, in OPFS
            await (await this.dbFor(owner)).copy(config);
        }
        return this.#connect(await this.#workerNow(), config);
    }

    /**
     * Session `name`'s database as the session dialog shows it, or null
     * if it has none yet (looking names none).
     *
     * @param {string} name
     * @returns {Promise<DbSummary | null>}
     */
    async describe(name) {
        const owner = dbOwner(name);
        const store = await this.#store();
        const ref = await dbOf(store, owner);
        if (ref === null) return null;
        const db = await this.dbFor(owner);
        const [size, tables, sessions] = await Promise.all([
            db.query("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()"),
            // the app's own: not SQLite's (`sqlite_*`) nor the log's (`_kvsql_*`)
            db.query("SELECT name FROM sqlite_schema WHERE type = 'table' AND substr(name, 1, 7) NOT IN ('sqlite_', '_kvsql_') ORDER BY name"),
            sessionsNaming(store, ref.id),
        ]);
        return {
            id: ref.id,
            bytes: Number(size.rows[0]?.bytes ?? 0),
            tables: tables.rows.map((r) => String(r.name)),
            sessions,
        };
    }

    /**
     * The id of session `name`'s database (a delegate's, its lead's), or
     * null if it has none yet. Names none.
     *
     * @param {string} name
     */
    async idOf(name) {
        return (await dbOf(await this.#store(), dbOwner(name)))?.id ?? null;
    }

    /**
     * Session `name`'s database's checkpoints, oldest first; none if it
     * has no database yet (looking names none).
     *
     * @param {string} name
     * @returns {Promise<Checkpoint[]>}
     */
    async checkpoints(name) {
        if ((await this.idOf(name)) === null) return [];
        return (await this.dbFor(name)).checkpoints();
    }

    /**
     * Checkpoint session `name`'s database, labelled `label`.
     *
     * @param {string} name @param {string} [label]
     * @returns {Promise<Checkpoint>}
     */
    async checkpoint(name, label = "") {
        return (await this.dbFor(name)).checkpoint(label);
    }

    /** Delete checkpoint `id` of session `name`'s database. @param {string} name @param {string} id */
    async deleteCheckpoint(name, id) {
        await (await this.dbFor(name)).deleteCheckpoint(id);
    }

    /**
     * Restore session `name`'s database to checkpoint `id`: everything
     * written since is gone. The apps on the database reload, in every
     * tab. Ask the person first, unless they asked for it.
     *
     * @param {string} name @param {string} id
     * @returns {Promise<RestoreResult>}
     */
    async restore(name, id) {
        const db = await this.dbFor(name);
        const ref = await this.#refOf(dbOwner(name));
        const result = await db.restore(id);
        if (result.how !== "none") this.#restored(ref.id);
        return result;
    }

    /**
     * Session `name`'s database as a standalone SQLite file, without the
     * log's own tables, for any SQLite tool to open.
     *
     * @param {string} name
     */
    async exportFile(name) {
        return (await this.dbFor(name)).export();
    }

    /** The database ids this page holds a client for, each with the
     *  sessions using it. */
    held() {
        return new Map([...this.#held].map(([id, h]) => [id, [...h.users].sort()]));
    }

    /**
     * Session `name` no longer needs its database here (it was closed
     * or deleted): the client goes once no session here uses it, which
     * flushes and, in the tab writing the database, closes the file.
     *
     * @param {string} name
     */
    async release(name) {
        this.#refs.delete(name);
        /** @type {Held[]} */
        const unused = [];
        for (const [id, held] of this.#held) {
            if (!held.users.delete(name) || held.users.size > 0) continue;
            this.#held.delete(id);
            unused.push(held);
        }
        await Promise.all(
            unused.map(async ({ ref, client }) => {
                const open = await client.catch(() => null);
                await open?.close().catch((e) => console.warn(`${DB_LABEL} (${ref.id}): closing failed:`, e));
            }),
        );
    }

    /**
     * Fork `to` of session `from` names the same database as `from`. A
     * database this page looked up for `to` before is let go, so `to`'s
     * next use connects to `from`'s.
     *
     * Another tab that looked `to` up first keeps what it found, so
     * share before the fork exists, when no tab can have used it.
     *
     * @param {string} from
     * @param {string} to
     */
    async share(from, to) {
        await shareDb(await this.#store(), from, to);
        await this.release(to);
    }

    /**
     * Fork `to` of session `from` takes a copy of `from`'s database as
     * it stands now, transactions not yet flushed included, as a
     * database of its own: a new id, its log a branch starting where
     * `from`'s log stands, so what either writes after stays its own.
     * Made by the worker holding `from`'s database, which may be
     * another tab's. With no database for `from` yet, there is nothing
     * to copy, and `to` names one of its own on first use. Whether a
     * copy was made.
     *
     * Copy before the fork exists, as for `share`.
     *
     * @param {string} from
     * @param {string} to
     */
    async copyTo(from, to) {
        const owner = dbOwner(from);
        this.#refuseForgotten(owner);
        const store = await this.#store();
        if ((await dbOf(store, owner)) === null) return false;
        const id = newDbId();
        /** @type {DbRef} */
        const ref = { id, branch: dbBranch(id) };
        await (await this.dbFor(owner)).copy({ ...ref, label: DB_LABEL });
        try {
            await nameDb(store, to, ref);
        } catch (e) {
            // unnamed, nothing would ever find the copy again
            await this.#drop(ref).catch((d) => console.warn(`${DB_LABEL} (${ref.id}): deleting a copy no session names failed:`, d));
            throw e;
        }
        await this.release(to);
        return true;
    }

    /**
     * Delete the databases no session names (`unnamedDbs`): file and
     * log here, then their copies in the sync repo (`remote`, which the
     * sync passes: true once they're gone), then the registry record. A
     * record stays while a copy in the repo may: without `remote`, unless
     * the registry never synced. One some tab has open (its Web Lock held
     * or waited for) stays for a later sweep. A device whose registry
     * didn't know of a session naming one yet uploads its own copy again
     * when it syncs. One sweep at a time in this page; returns the ids
     * whose records went.
     *
     * @param {{ remote?: (ref: DbRef) => Promise<boolean> }} [options]
     * @returns {Promise<string[]>}
     */
    sweepUnnamed(options = {}) {
        const run = this.#sweeping.then(() => this.#sweepUnnamed(options));
        this.#sweeping = run.catch(() => undefined);
        return run;
    }

    /** @param {{ remote?: (ref: DbRef) => Promise<boolean> }} options */
    async #sweepUnnamed({ remote }) {
        const store = await this.#store();
        const unnamed = await unnamedDbs(store);
        if (unnamed.length === 0) return [];
        // never synced, the registry's records name copies here only
        const local = !(await hasSyncHead(store.repo.store, REGISTRY));
        const locks = await this.#locks().query();
        const open = new Set([...(locks.held ?? []), ...(locks.pending ?? [])].map((lock) => lock.name));
        const branches = await store.repo.branches.list();
        /** @type {string[]} */
        const dropped = [];
        for (const ref of unnamed) {
            if (this.#held.has(ref.id) || open.has(`kvsql:${ref.id}`)) continue;
            try {
                if (branches.some((b) => b.startsWith(`${DB_BRANCHES}${ref.id}/`)) || (await this.#files(ref.id))) {
                    const db = await this.#connect(await this.#workerNow(), { id: ref.id, branch: ref.branch, label: DB_LABEL });
                    await db.delete();
                }
                if (remote === undefined ? !local : !(await remote(ref))) continue;
                if (await dropDbRecord(store, ref.id)) dropped.push(ref.id);
            } catch (e) {
                console.warn(`${DB_LABEL} (${ref.id}): deleting a database no session names failed:`, e);
            }
        }
        return dropped;
    }

    /** Delete database `ref`, file and log, by the worker holding it. @param {DbRef} ref */
    async #drop(ref) {
        const db = await this.#connect(await this.#workerNow(), { id: ref.id, branch: ref.branch, label: DB_LABEL });
        await db.delete();
    }

    /**
     * Session `name` is deleted: its registry entry goes and its client
     * here is released. Its database, named by no other session, goes in
     * a sweep of the databases no session names (`sweepUnnamed`), which
     * this starts; or now, file and log, if `drop` says it is a copy made
     * for a fork that wasn't made. A
     * lookup still in flight lands first, so the entry it makes goes
     * too, and the session's database is never asked for here again.
     *
     * @param {string} name
     * @param {{ drop?: boolean }} [options]
     */
    async forget(name, { drop = false } = {}) {
        this.#forgotten.add(name);
        await this.#refs.get(name)?.catch(() => null);
        const unlinked = await unlinkDb(await this.#store(), name);
        await this.release(name);
        if (drop && unlinked !== null && !unlinked.named) await this.#drop(unlinked.ref);
        // named by no other session, it goes, unless it's still open, when
        // a later sweep takes it
        else if (unlinked !== null && !unlinked.named) {
            void this.sweepUnnamed().catch((e) => console.warn(`${DB_LABEL}: sweeping databases no session names failed:`, e));
        }
    }
}

/** This page's app databases. */
export const appDbs = new AppDbs();
