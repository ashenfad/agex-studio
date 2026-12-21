// The Hub owns one log per database. Session names and grants come from
// trusted Hub code. A Spoke receives only a scoped M3 exchange port.
import { join } from "node:path";
import { Repo } from "@agex-ts/kvgit";
import { openLog } from "@agex-ts/kvsql";
import { NodeDirectory } from "@agex-ts/kvsql/node";
import { hostFactory, typedHost } from "@agex-ts/world";
import { DatabaseTools, dbMethods } from "../../src/lib/agent-db-core.js";
import { dbBranch, dbOf, ensureDb } from "../../src/lib/app-db.js";
import { announceDbChange } from "../../src/lib/hub/db-notices.js";
import { serveGrantedDatabase } from "../../src/lib/hub/db-port.js";
import { identifier } from "../../src/lib/hub/protocol.js";

export class HubDatabases {
    #root;
    #store;
    #hubId;
    #opening = new Map();
    #registry = Promise.resolve();
    #connections = new Set();
    #pending = new Set();
    #closing;

    constructor({ directory, store, identity }) {
        this.#root = join(directory, "databases");
        this.#store = store;
        this.#hubId = identity.id;
    }

    #start(work) {
        if (this.#closing) return Promise.reject(new Error("Hub databases closed"));
        const task = work();
        this.#pending.add(task);
        return task.finally(() => this.#pending.delete(task));
    }

    async #resolve(session, grant) {
        if (!identifier(session) || /[.@/]/.test(session) || !await this.#store.repo.branches.has(session)) {
            throw new Error("Unknown Studio session");
        }
        // Different sessions can mint their first database at the same time.
        // The registry has one shared head. Leave the lock before opening files.
        const lookup = this.#registry.then(() => grant ? dbOf(this.#store, session) : ensureDb(this.#store, session));
        this.#registry = lookup.catch(() => {});
        const ref = await lookup;
        if (!ref || !/^db-[0-9a-f]{16}$/.test(ref.id) || ref.branch !== dbBranch(ref.id)
            || (grant && (grant.hubId !== this.#hubId || grant.databaseId !== ref.id))) {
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
            this.#connections.add(stop);
            return stop;
        }).catch(error => {
            port.close();
            throw error;
        }).finally(() => port.removeEventListener("close", disconnect));
    }

    close() {
        return this.#closing ??= this.#shutdown();
    }

    async #shutdown() {
        await Promise.allSettled(this.#pending);
        for (const stop of this.#connections) stop();
        const results = await Promise.allSettled([...this.#opening.values()].map(async open => (await open).close()));
        const failed = results.find(result => result.status === "rejected");
        if (failed) throw failed.reason;
    }
}
