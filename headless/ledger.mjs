import { DatabaseSync } from "node:sqlite";
import { deserialize, serialize } from "node:v8";
import { errorText } from "../src/lib/errors.js";
import { requestKey } from "../src/lib/hub/admission.js";

/**
 * An admission without its reply.
 * @typedef {{ requestId: string, payload: { method: string, name: string, args: unknown }, runId: string | null }} Pending
 */

/**
 * One private SQLite file per Hub, outside versioned workspaces. Contains
 * request arguments and responses, so keep it with the Hub's private data.
 * Closing this file releases the single writer lock. A new owner can then
 * treat any remaining open admission as uncertain, even before bindRun.
 *
 * A stored result is the command's reply (for send, the admission), not
 * completion of an agent turn. The run's checkpoint and final commit
 * remain the authority for how a turn actually ended.
 */
export class DurableRequestLedger {
    #db;
    /** @type {Map<string, Promise<Uint8Array>>} */
    #active = new Map();

    /** @param {string} filename */
    constructor(filename) {
        this.#db = new DatabaseSync(filename);
        try {
            // Hold an exclusive lock across the short autocommit writes.
            // Never hold an uncommitted transaction while awaiting work.
            this.#db.exec(`
                PRAGMA locking_mode = EXCLUSIVE;
                PRAGMA synchronous = FULL;
                BEGIN EXCLUSIVE;
                CREATE TABLE IF NOT EXISTS admissions (
                    id TEXT PRIMARY KEY,
                    payload TEXT NOT NULL,
                    run_id TEXT,
                    reply BLOB
                ) STRICT;
                COMMIT;
            `);
        } catch (error) {
            this.#db.close();
            throw error;
        }
    }

    /** Match RequestLedger.run, including independent copies of replies.
     * JSON-quote identifiers to round trip embedded NULs through SQLite.
     * @template T
     * @param {string} requestId @param {unknown} payload @param {() => Promise<T> | T} execute
     * @returns {Promise<T>} */
    async run(requestId, payload, execute) {
        const key = requestKey(requestId, payload);
        const id = JSON.stringify(requestId);
        const prior = this.#db.prepare("SELECT payload, reply FROM admissions WHERE id = ?").get(id);
        /** @type {Uint8Array | Promise<Uint8Array>} */
        let reply;
        if (prior) {
            if (prior.payload !== key) throw new Error("request ID reused with a different payload");
            reply = /** @type {Uint8Array | null} */ (prior.reply) ?? this.#active.get(id);
            if (!reply) throw new Error("request outcome uncertain after restart");
        } else {
            this.#db.prepare("INSERT INTO admissions (id, payload) VALUES (?, ?)").run(id, key);
            // Publish before dispatch, including for reentrant calls.
            reply = Promise.resolve().then(async () => {
                /** @type {Uint8Array} */
                let bytes;
                try {
                    bytes = serialize({ value: structuredClone(await execute()) });
                } catch (error) {
                    bytes = serialize({ error: errorText(error) });
                }
                this.#settle(id, bytes);
                return bytes;
            }).finally(() => this.#active.delete(id));
            this.#active.set(id, reply);
        }
        // V8 may return typed arrays backed by the serialized input itself.
        const outcome = deserialize(Uint8Array.from(await reply));
        if (Object.hasOwn(outcome, "error")) throw new Error(outcome.error);
        return outcome.value;
    }

    /** Call synchronously before allowing the run's first model request.
     * @param {string} requestId @param {string} runId */
    bindRun(requestId, runId) {
        const id = JSON.stringify(requestId);
        if (typeof runId !== "string" || !runId.trim()) throw new Error("missing run ID");
        if (!this.#active.has(id)) throw new Error("request is not active");
        const run = JSON.stringify(runId);
        const update = this.#db.prepare(`
            UPDATE admissions SET run_id = ?
            WHERE id = ? AND reply IS NULL AND (run_id IS NULL OR run_id = ?)
        `);
        if (update.run(run, id, run).changes !== 1) throw new Error("request already bound to a different run");
    }

    /** Unresolved admissions from a previous process. @returns {Pending[]} */
    pending() {
        const rows = /** @type {{ id: string, payload: string, run_id: string | null }[]} */ (
            this.#db.prepare("SELECT id, payload, run_id FROM admissions WHERE reply IS NULL").all());
        return rows.filter(row => !this.#active.has(row.id)).map(row => ({
            requestId: JSON.parse(row.id),
            payload: JSON.parse(row.payload),
            runId: row.run_id === null ? null : JSON.parse(row.run_id),
        }));
    }

    /** Record a verified reply or explicit failure. Never rerun a mutation
     * to find its outcome. Leave it pending if reconciliation must wait.
     * @param {string} requestId @param {{ value?: unknown, error?: string }} outcome */
    recover(requestId, outcome) {
        const id = JSON.stringify(requestId);
        if (this.#active.has(id)) throw new Error("request is still active");
        if (!outcome || typeof outcome !== "object" ||
            Object.hasOwn(outcome, "error") === Object.hasOwn(outcome, "value") ||
            (Object.hasOwn(outcome, "error") && typeof outcome.error !== "string")) {
            throw new Error("expected a recovered value or error");
        }
        this.#settle(id, serialize(structuredClone(outcome)));
    }

    /** @param {string} id @param {Uint8Array} bytes */
    #settle(id, bytes) {
        const update = this.#db.prepare("UPDATE admissions SET reply = ? WHERE id = ? AND reply IS NULL");
        if (update.run(bytes, id).changes !== 1) throw new Error("no pending request to settle");
    }

    close() {
        if (this.#active.size) throw new Error("requests still active");
        this.#db.close();
    }
}
