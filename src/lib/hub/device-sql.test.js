import { expect, it } from "vitest";
import { KV_TABLE_SQL } from "../app-kv.js";
import { onDevice } from "./device-sql.js";

/** A database with a table, an index and an awkward name in it. */
const there = ["events", "by_day", 'odd "one"'];
const db = { query: async (_sql, [, name]) => ({ rows: there.some((n) => n.toLowerCase() === name.toLowerCase()) ? [{ 1: 1 }] : [] }) };
const plan = (...statements) => onDevice(statements, /** @type {any} */ (db));

it("runs row changes and reads here, and leaves table changes to the Hub", async () => {
    const rows = [["INSERT INTO events VALUES (?)", [1]], "  -- why\n SELECT 1", "/* a */ with x as (select 1) select * from x", "PRAGMA table_info(events)", "PRAGMA user_version;"];
    expect(await plan(...rows)).toEqual(rows.map((row) => (Array.isArray(row) ? row : [row])));
    for (const sql of [
        "CREATE TABLE more (id INTEGER PRIMARY KEY)", "ALTER TABLE events ADD COLUMN b", "DROP TABLE events", "PRAGMA user_version = 3",
        "PRAGMA user_version(3) = 4", "PRAGMA wal_checkpoint", "ATTACH 'x' AS y", "",
    ]) expect(await plan("SELECT 1", sql), sql).toBe(null);
});

it("skips making what's already there, so an app starts offline", async () => {
    const nothing = ["SELECT 1 WHERE 0"];
    expect(await plan(
        "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY)", "create unique index if not exists by_day on events (id)",
        'CREATE TABLE IF NOT EXISTS "odd ""one""" (id)', "CREATE TABLE IF NOT EXISTS main.Events(id);", "INSERT INTO events VALUES (1)",
    )).toEqual([nothing, nothing, nothing, nothing, ["INSERT INTO events VALUES (1)"]]);
    expect(await plan("CREATE TABLE IF NOT EXISTS other (id)")).toBe(null);
    expect(await plan("CREATE TABLE IF NOT EXISTS events (id); DROP TABLE events")).toBe(null);
    expect(await plan(KV_TABLE_SQL)).toBe(null);
});
