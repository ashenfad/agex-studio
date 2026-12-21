/**
 * `db`, a host object: the session's app database, for the agent's
 * code. It is the database the session's app reaches as `agex.db`
 * (`app-db-clients.js`), so the agent can see what the app stored,
 * debug it, seed it and migrate it. Its writes go through the same
 * worker, lock and log as the app's.
 *
 * A delegate's code reaches its lead's database, as its app does. A
 * world that isn't a studio session (a task's scratch world, which can
 * inherit the agent's host objects) has none: its calls are refused
 * rather than naming a database for it.
 *
 * Checkpoints are kvsql's: `checkpoint(label)` names the database's
 * state now, and the database takes one itself before each schema
 * change. `restore(id)` goes back to one, discarding everything written
 * since, so it waits for the person to allow it (`db-restore.svelte.js`);
 * the app reloads after.
 */

import { hostFactory, typedHost } from "@agex-ts/world";
import { z } from "zod";
import { DatabaseTools, dbMethods, shown } from "./agent-db-core.js";
import { appDbs as defaultDbs, dbOwner } from "./app-db-clients.js";
import { dbRestores } from "./db-restore.svelte.js";
import { openStore } from "./store.js";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("@agex-ts/kvsql/client").DatabaseClient} DatabaseClient */
/** One session's app database, as the agent's code reaches it. */
export class AgentDb extends DatabaseTools {
    /** @type {Promise<DatabaseClient> | null} */
    #client = null;

    /**
     * @param {Workspace} ws
     * @param {{ allowRestore?: boolean, dbs?: Pick<import("./app-db-clients.js").AppDbs, "dbFor" | "idOf" | "restore">, store?: () => Promise<import("@agex-ts/world").Store>, ask?: typeof dbRestores.ask }} [deps]
     */
    constructor(ws, { allowRestore = true, dbs = defaultDbs, store = openStore, ask = (id, asker, cp) => dbRestores.ask(id, asker, cp) } = {}) {
        super(() => this._db());
        this._ws = ws;
        this._allowRestore = allowRestore;
        this._dbs = dbs;
        this._store = store;
        this._ask = ask;
    }

    /** The session's database client: once its session is known to be
     *  one of the studio's. A lookup that failed is tried again. */
    _db() {
        const opening = (this.#client ??= (async () => {
            const owner = dbOwner(this._ws.session);
            const store = await this._store();
            if (!(await store.repo.branches.has(owner))) {
                throw new Error("db: this world isn't a studio session, so it has no app database");
            }
            return this._dbs.dbFor(owner);
        })());
        opening.catch(() => {
            if (this.#client === opening) this.#client = null;
        });
        return opening;
    }

    /**
     * Bring the database back to checkpoint `id`, discarding everything
     * written since: once the person allows it, which they are asked to
     * in the app's tab. A database already there is left as it is, with
     * no asking. The app reloads after. `{ how, undone }`: how many
     * transactions were undone.
     *
     * @param {string} id
     */
    restore = async (id) => {
        if (!this._allowRestore) throw new Error("db.restore is unavailable for scheduled delegates.");
        const db = await this._db();
        const checkpoint = (await db.checkpoints()).find((c) => c.id === id);
        if (checkpoint === undefined) {
            throw new Error(`db.restore: there's no checkpoint ${JSON.stringify(id)}; db.checkpoints() lists them`);
        }
        const info = await db.info();
        // at the checkpoint already: nothing to lose, so nothing is
        // restored either (a write landing after this look would be)
        if (info.base === checkpoint.commit && info.pendingCount === 0) {
            return { how: "none", undone: 0, checkpoint: shown(checkpoint) };
        }
        const dbId = await this._dbs.idOf(this._ws.session);
        const { label, auto, time } = checkpoint;
        if (dbId === null || !(await this._ask(dbId, this._ws.session, { id, label, auto, time }))) {
            throw new Error(
                "db.restore: the person kept the database as it is: they didn't allow the restore (or the turn ended before they answered). Don't ask again unless they say so.",
            );
        }
        const result = await this._dbs.restore(this._ws.session, id);
        return { how: result.how, undone: result.undone, checkpoint: shown(result.checkpoint) };
    };
}

/** `db` as the profile grants it: one per session, its arguments
 *  checked (the database checks the rest). */
export function dbHost({ allowRestore = true } = {}) {
    return typedHost(hostFactory((ws) => new AgentDb(ws, { allowRestore })), {
        ...dbMethods,
        restore: { args: { id: z.string() } },
    });
}
