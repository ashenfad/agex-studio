// The Hub owns one log per database. Session names and grants come from
// trusted Hub code. A Spoke receives only a scoped M3 exchange port.
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Repo } from "@agex-ts/kvgit";
import { deleteLog, openDetached, openLog } from "@agex-ts/kvsql";
import { NodeDirectory } from "@agex-ts/kvsql/node";
import { hostFactory, typedHost } from "@agex-ts/world";
import { DatabaseTools, dbMethods } from "../../src/lib/agent-db-core.js";
import { KV_PROCEDURES } from "../../src/lib/app-kv.js";
import { dbBranch, dbOf, dropDbRecord, ensureDb, nameDb, newDbId, unlinkDb } from "../../src/lib/app-db.js";
import { announceDbChange } from "../../src/lib/hub/db-notices.js";
import { serveGrantedDatabase } from "../../src/lib/hub/db-port.js";
import { identifier } from "../../src/lib/hub/protocol.js";

const isDatabase = ref => /^db-[0-9a-f]{16}$/.test(ref.id) && ref.branch === dbBranch(ref.id);

export class HubDatabases {
    #root;
    #trashed;
    #store;
    #hubId;
    #opening = new Map();
    #registry = Promise.resolve();
    /** What ends each device's connection, and the session it was for. */
    #connections = new Map();
    #pending = new Set();
    #closing;

    constructor({ directory, store, identity, trash }) {
        this.#trashed = trash?.has ?? (() => false);
        this.#root = join(directory, "databases");
        // Left by a Hub that stopped during a test.
        rmSync(this.#tests, { recursive: true, force: true });
        this.#store = store;
        this.#hubId = identity.id;
    }

    get #tests() { return join(this.#root, ".tests"); }

    #start(work) {
        if (this.#closing) return Promise.reject(new Error("Hub databases closed"));
        const task = work();
        this.#pending.add(task);
        return task.finally(() => this.#pending.delete(task));
    }

    // Different sessions can mint their first database at the same time.
    // The registry has one shared head. Leave the lock before opening files.
    #registered(work) {
        const done = this.#registry.then(work);
        this.#registry = done.catch(() => {});
        return done;
    }

    async #resolve(session, grant) {
        if (!identifier(session) || /[.@/]/.test(session) || !await this.#store.repo.branches.has(session)) {
            throw new Error("Unknown Studio session");
        }
        if (this.#trashed(session)) throw new Error("This session is in the Hub’s trash.");
        const ref = await this.#registered(() => grant ? dbOf(this.#store, session) : ensureDb(this.#store, session));
        if (!ref || !isDatabase(ref) || (grant && (grant.hubId !== this.#hubId || grant.databaseId !== ref.id))) {
            throw new Error("Invalid Studio database grant");
        }
        let opening = this.#opening.get(ref.id);
        if (!opening) {
            opening = this.#open(ref).catch(error => {
                this.#opening.delete(ref.id);
                throw error;
            });
            this.#opening.set(ref.id, opening);
        }
        return opening;
    }

    async #open({ id, branch }) {
        // The workspace uses CBOR while kvsql logs store raw bytes on
        // their own branches of the same kvgit store.
        const repo = await Repo.open(this.#store.repo.store, { codec: "bytes" });
        const dir = await NodeDirectory.at(join(this.#root, id));
        const log = await openLog({ dir, repo, branch, name: "app.db", label: "agex.db" });
        const key = JSON.stringify([this.#hubId, id]);
        // Keep each acceptance atomic with respect to local writes. The
        // queue is never held while waiting for a Spoke to reply.
        let tail = Promise.resolve();
        const exclusive = (_, work) => {
            if (this.#closing) return Promise.reject(new Error("Hub databases closed"));
            const next = tail.then(work);
            tail = next.catch(() => {});
            return next;
        };
        const info = async () => ({
            branch: log.branch, base: log.base, schemaVersion: log.schemaVersion,
            pendingCount: log.pendingCount, seq: log.seq,
        });
        const call = method => (...args) => exclusive(key, async () => {
            const before = log.seq;
            const result = await log[method](...args);
            if (log.seq !== before) announceDbChange(key);
            return result;
        });
        const client = {
            databaseId: id, query: call("query"), transaction: call("transaction"),
            checkpoint: call("checkpoint"), checkpoints: call("checkpoints"),
            info: () => exclusive(key, info), flush: call("flush"),
        };
        return {
            client,
            // Transactions not flushed yet included. The copy's log starts
            // where this one stands, so later writes to either stay its own.
            copy: async ref => log.copy({
                dir: await NodeDirectory.at(join(this.#root, ref.id)), name: "app.db", repo, branch: ref.branch,
            }),
            // The file alone. Nothing written to it goes anywhere.
            detach: target => exclusive(key, () => log.copy(target)),
            exclusive: work => exclusive(key, work),
            portOptions: { repo, exclusive, key, db: {
                info, flush: () => log.flush(), rebase: head => log.rebase(head),
            } },
            close: async () => {
                await tail;
                await log.close();
            },
        };
    }

    database(session) {
        return this.#start(async () => (await this.#resolve(session)).client);
    }

    /** A copy of `session`'s data for a test to write to, or an empty
     *  database. `close()` deletes it. */
    testCopy(session, { empty = false } = {}) {
        return this.#start(async () => {
            const path = join(this.#tests, crypto.randomUUID());
            const remove = () => rm(path, { recursive: true, force: true });
            try {
                const target = { dir: await NodeDirectory.at(path), name: "app.db" };
                // Looking names no database: a session without one tests on an empty one.
                if (!empty && await this.#registered(() => dbOf(this.#store, session))) {
                    await (await this.#resolve(session)).detach(target);
                }
                const db = await openDetached({ ...target, label: "agex.db" });
                return {
                    query: (sql, params) => db.query(sql, params),
                    transaction: statements => db.transaction(statements),
                    call: (name, args) => {
                        if (!Object.hasOwn(KV_PROCEDURES, name)) throw new Error("Unknown database call");
                        return db.transact(tx => KV_PROCEDURES[name](tx, args));
                    },
                    close: async () => {
                        try { await db.close(); } finally { await remove(); }
                    },
                };
            } catch (error) {
                await remove();
                throw error;
            }
        });
    }

    // Only grant the database of the explicit session and its delegates.
    // Restore stays unavailable until there's an owner approval path.
    dbHost(session) {
        return typedHost(hostFactory(ws => new DatabaseTools(() => {
            if (ws.session.split(".")[0] !== session) throw new Error("Wrong database session");
            return this.database(session);
        })), dbMethods);
    }

    serve(port, { hubId, session, databaseId }) {
        let lost = false;
        const disconnect = () => { lost = true; };
        port.addEventListener("close", disconnect, { once: true });
        return this.#start(async () => {
            const { portOptions } = await this.#resolve(session, { hubId, databaseId });
            if (lost) throw new Error("Database port disconnected");
            const stop = serveGrantedDatabase(port, {
                ...portOptions, hubId, databaseId, onClose: () => this.#connections.delete(stop),
            });
            this.#connections.set(stop, session);
            return stop;
        }).catch(error => {
            port.close();
            throw error;
        }).finally(() => port.removeEventListener("close", disconnect));
    }

    /** Session `name` is going to the trash. Its data stays, but installed
     *  apps can't reach it until the session is back. */
    disconnect(name) {
        for (const [stop, session] of [...this.#connections]) if (session === name) stop();
    }

    /** Fork `to`, not made yet, gets a copy of `from`'s data, if any.
     *  Returns what discards it again. */
    copyTo(from, to) {
        return this.#start(async () => {
            if (!await this.#registered(() => dbOf(this.#store, from))) return async () => {};
            const source = await this.#resolve(from);
            const id = newDbId();
            const ref = { id, branch: dbBranch(id) };
            try {
                await source.exclusive(() => source.copy(ref));
                await this.#registered(() => nameDb(this.#store, to, ref));
            } catch (error) {
                await this.#erase(ref);
                throw error;
            }
            return () => this.forget(to);
        });
    }

    /** Session `name` is gone for good. So is its data, unless another
     *  session shares it. */
    forget(name) {
        return this.#start(async () => {
            const unlinked = await this.#registered(() => unlinkDb(this.#store, name));
            if (!unlinked || unlinked.named) return;
            const { ref } = unlinked;
            // Its ID names a directory.
            if (!isDatabase(ref)) throw new Error("Invalid Studio database");
            const open = this.#opening.get(ref.id);
            this.#opening.delete(ref.id);
            await (await open?.catch(() => null))?.close();
            await this.#erase(ref);
            await this.#registered(() => dropDbRecord(this.#store, ref.id));
        });
    }

    async #erase({ id, branch }) {
        const repo = await Repo.open(this.#store.repo.store, { codec: "bytes" });
        await deleteLog(repo, branch);
        await rm(join(this.#root, id), { recursive: true, force: true });
    }

    close() {
        return this.#closing ??= this.#shutdown();
    }

    async #shutdown() {
        await Promise.allSettled(this.#pending);
        for (const stop of [...this.#connections.keys()]) stop();
        const results = await Promise.allSettled([...this.#opening.values()].map(async open => (await open).close()));
        const failed = results.find(result => result.status === "rejected");
        if (failed) throw failed.reason;
    }
}
