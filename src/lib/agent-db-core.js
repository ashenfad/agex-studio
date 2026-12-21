// Shared by the browser and Node. Restore requires a separate approval path.
import { z } from "zod";

/** @typedef {import("@agex-ts/kvsql/client").Checkpoint} Checkpoint */

/** A checkpoint as the agent's code sees it: its time as an ISO string. @param {Checkpoint} c */
export const shown = (c) => ({ id: c.id, label: c.label, auto: c.auto, time: new Date(c.time).toISOString(), seq: c.seq });

export class DatabaseTools {
    /** @param {() => Promise<Pick<import("@agex-ts/kvsql/client").DatabaseClient, "query" | "transaction" | "checkpoint" | "checkpoints">>} getClient */
    constructor(getClient) {
        this._getClient = getClient;
    }

    /**
     * Run one statement as a transaction: `{ rows, changes,
     * lastInsertRowid }`.
     *
     * @param {string} sql
     * @param {unknown[] | Record<string, unknown> | null} [params]
     */
    query = async (sql, params = null) => (await this._getClient()).query(sql, /** @type {any} */ (params ?? null));

    /**
     * Run statements as one transaction, all or none: each one's result.
     * A statement is `[sql, params?]`, or its SQL alone.
     *
     * @param {(string | [string, (unknown[] | Record<string, unknown> | null)?])[]} statements
     */
    transaction = async (statements) =>
        (await this._getClient()).transaction(/** @type {any} */ (statements.map((s) => (typeof s === "string" ? [s] : s))));

    /**
     * The app's tables, views, indexes and triggers, each with its SQL:
     * `sqlite_schema` without SQLite's own (`sqlite_*`) and the log's
     * (`_kvsql_*`), which can't be queried.
     */
    tables = async () => {
        const { rows } = await (await this._getClient()).query(
            "SELECT type, name, tbl_name AS \"table\", sql FROM sqlite_schema WHERE substr(name, 1, 7) NOT IN ('sqlite_', '_kvsql_') ORDER BY tbl_name, type = 'table' DESC, name",
        );
        return rows;
    };

    /**
     * Name the database's state now, to `restore` to later: `{ id,
     * label, auto, time, seq }`.
     *
     * @param {string} [label] what it's before, say
     */
    checkpoint = async (label = "") => shown(await (await this._getClient()).checkpoint(label));

    /**
     * The database's checkpoints, oldest first: those taken with
     * `checkpoint`, and the last ten the database took itself before
     * schema changes (`auto`, labelled with the change).
     */
    checkpoints = async () => (await (await this._getClient()).checkpoints()).map(shown);
}

const params = z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).nullish();

export const dbMethods = {
    query: { args: { sql: z.string(), params } },
    transaction: {
        args: { statements: z.array(z.union([z.string(), z.tuple([z.string()]).rest(z.unknown())])) },
    },
    tables: {},
    checkpoint: { args: { label: z.string().optional() } },
    checkpoints: {},
};
