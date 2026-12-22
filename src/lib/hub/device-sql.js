/**
 * Which of an app's statements run on a device's copy of its database.
 * Rows change here and sync. The Hub owns the tables, so a change to
 * those goes to it. Apps make sure of their tables each time they start
 * (`CREATE TABLE IF NOT EXISTS`), which changes nothing once they're there
 * and has to work offline.
 */

const ROWS = /^(SELECT|VALUES|INSERT|UPDATE|DELETE|REPLACE|WITH|EXPLAIN)\b/i;
/** Those that only read. One given a value changes something. */
const READS = /^PRAGMA\s+(?:\w+\.)?(table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|user_version|application_id)\s*(\([^)]*\))?\s*;?\s*$/i;
const NAME = String.raw`(?:"((?:[^"]|"")+)"|\[([^\]]+)\]|` + "`([^`]+)`" + String.raw`|([\p{L}_][\p{L}\p{N}_$]*))`;
const ENSURES = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+|VIRTUAL\s+)?(TABLE|INDEX|VIEW|TRIGGER)\s+IF\s+NOT\s+EXISTS\s+(?:main\s*\.\s*)?` + NAME, "iu");
/** Gives nothing back, as making a table does. */
const NOTHING = /** @type {Statement} */ (["SELECT 1 WHERE 0"]);

/** A statement without what comes before its first word. @param {string} sql */
const bare = (sql) => sql.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, "");

/** @typedef {[string, unknown?]} Statement */
/** @typedef {Pick<import("@agex-ts/kvsql/client").DatabaseClient, "query">} Db */

/**
 * `statements` as they can run on the copy here, or null when they need
 * the Hub.
 * @param {readonly unknown[]} statements @param {Db} db
 * @returns {Promise<Statement[] | null>}
 */
export async function onDevice(statements, db) {
    /** @type {Statement[]} */
    const plan = [];
    for (const statement of statements) {
        const given = Array.isArray(statement) ? statement[0] : statement;
        // The database says what's wrong with it.
        if (typeof given !== "string") return /** @type {Statement[]} */ ([...statements]);
        const sql = bare(given);
        if (ROWS.test(sql) || READS.test(sql)) {
            plan.push(/** @type {Statement} */ (Array.isArray(statement) ? statement : [given]));
            continue;
        }
        const ensures = ENSURES.exec(sql);
        // Something after it could be anything.
        if (!ensures || /;\s*\S/.test(sql)) return null;
        const name = ensures[2]?.replaceAll('""', '"') ?? ensures[3] ?? ensures[4] ?? ensures[5];
        const { rows } = await db.query("SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ? COLLATE NOCASE", [ensures[1].toLowerCase(), name]);
        if (!rows.length) return null;
        plan.push(NOTHING);
    }
    return plan;
}
