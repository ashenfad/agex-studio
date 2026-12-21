import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { exchangeRemote } from "../../src/lib/hub/exchange.js";
import { openHub } from "./fixture.mjs";

const session = "calendar";

async function fixture(t) {
    const root = await mkdtemp(join(tmpdir(), "headless-calendar-"));
    const hub = await openHub(join(root, "home"), true);
    t.after(async () => {
        await hub.close();
        await rm(root, { force: true, recursive: true });
    });
    return hub;
}

test("one database for concurrent callers, code and an approved port", async t => {
    const { apps, store, hubId } = await fixture(t);
    const profile = { hostObjects: { db: apps.dbHost(session) } };
    const ws = await store.open(session, { profile });
    try {
        const [db, again] = await Promise.all([apps.database(session), apps.database(session)]);
        assert.equal(db, again);
        await db.query("CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT)");
        // Trusted literal fixture. Production code uses the isolated Chromium worker.
        const run = await ws.runCode(`
            await db.query("INSERT INTO events VALUES (?, ?)", [1, "Dentist"])
            await db.checkpoint("booking")
            return typeof db.restore
        `);
        assert.equal(run.error, null);
        assert.match(run.value, /undefined/);
        assert.equal((await db.checkpoints()).at(-1).label, "booking");
        assert.equal((await db.query("SELECT title FROM events")).rows[0].title, "Dentist");
        const { port1, port2 } = new MessageChannel();
        const grant = { session, hubId, databaseId: db.databaseId };
        await apps.serve(port1, grant);
        const remote = exchangeRemote(port2, { hubId, dbId: db.databaseId });
        const tip = await remote.prepare();
        await db.query("INSERT INTO events VALUES (2,'Birthday')");
        assert.equal(await remote.accept(tip), false);
        assert.notEqual((await remote.prepare()).head, tip.head);
        await apps.close();
        await assert.rejects(remote.prepare(), /disconnect/);
        await assert.rejects(db.query("SELECT 1"), /closed/);
    } finally {
        await ws.close();
    }
});

test("rejects unknown sessions, wrong database grants and inherited host objects", async t => {
    const { apps, store, hubId } = await fixture(t);
    await assert.rejects(apps.database("absent"), /Unknown/);
    await (await store.open(session)).close();
    const { databaseId } = await apps.database(session);
    for (const extra of [{ hubId: "other" }, { databaseId: "other" }, { session: "calendar.child" }]) {
        const { port1, port2 } = new MessageChannel();
        await assert.rejects(apps.serve(port1, { hubId, session, databaseId, ...extra }), /grant|session/);
        port2.close();
    }
    const other = await store.open("other", { profile: { hostObjects: { db: apps.dbHost(session) } } });
    try {
        const run = await other.runCode('return await db.query("SELECT 1")');
        assert.match(JSON.stringify(run.error), /Wrong database session/);
    } finally {
        await other.close();
    }
});

test("a process exit before close leaves committed rows and releases ownership", async t => {
    const root = await mkdtemp(join(tmpdir(), "calendar-exit-"));
    t.after(() => rm(root, { force: true, recursive: true }));
    const home = join(root, "home");
    const child = spawnSync(process.execPath, [...process.execArgv, "--input-type=module", "-e", `
        import { openHub } from "./fixture.mjs";
        const host = await openHub(process.argv[1], true);
        await (await host.store.open("calendar")).close();
        const db = await host.apps.database("calendar");
        await db.query("CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT)");
        await db.query("INSERT INTO events VALUES (1,'Dentist')");
        process.exit(42);
    `, home], { cwd: import.meta.dirname, timeout: 30000, encoding: "utf8" });
    assert.equal(child.status, 42, child.stderr);
    const hub = await openHub(home);
    try {
        const db = await hub.apps.database(session);
        assert.equal((await db.query("SELECT title FROM events")).rows[0].title, "Dentist");
        await db.flush();
        assert.equal((await db.info()).pendingCount, 0);
    } finally {
        await hub.close();
    }
});
