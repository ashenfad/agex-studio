// Create, rename, fork, undo, trash and restore on a real SQLite Hub, over
// the same port a device uses. Only the provider and the clock are scripted.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ScriptedProvider } from "agex-ts";
import { noWorker, step } from "./check/scripted.mjs";
import { dbOf, shareDb } from "../src/lib/app-db.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { createRegistry } from "./providers/registry.mjs";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const due = Date.parse("2026-04-01T12:00:00Z");
const minute = 60000;
const reply = text => step({ text });

async function setup(t, model = new ScriptedProvider(() => reply("Done")), options = {}) {
    const root = await mkdtemp(join(tmpdir(), "hub-manage-"));
    const directory = join(root, "home");
    const clients = new Set();
    const hub = { directory, model, now: due - minute };
    async function start(init) {
        hub.storage = await openHubStore(directory, { init });
        if (init) for (const name of ["home", "other"]) await (await hub.storage.store.open(name)).close();
        hub.runtime = await openRuntime({
            ...hub.storage, model, runner: noWorker, scheduling: { now: () => hub.now, interval: 0 }, ...options,
        });
    }
    async function stop() {
        for (const client of clients) client.disconnect();
        clients.clear();
        await hub.runtime?.close();
        hub.runtime = null;
        hub.storage?.close();
    }
    t.after(async () => {
        await stop();
        await rm(root, { recursive: true, force: true });
    });
    await start(true);
    return Object.assign(hub, {
        async restart() { await stop(); await start(false); },
        async connect(session) {
            const { port1, port2 } = new MessageChannel();
            hub.runtime.serve(port1);
            const client = new RemoteHub();
            clients.add(client);
            await client.connect(port2);
            if (session) await client.openSession(session);
            return client;
        },
        async tick(at) {
            hub.now = at;
            const fires = await hub.runtime.clock.tick();
            return Promise.all(fires.map(async fire => [fire.session, fire.name, (await fire.result).state]));
        },
        async write(session, path, text) {
            const { ws } = hub.runtime.studio.opened(session);
            await ws.files.write(path, text);
            await ws.commit({});
        },
    });
}

const listed = async client => (await client.replicaRoster()).sessions.map(s => s.name).sort();
const text = async (client, name, path) => new TextDecoder().decode(await client.readFile(name, path));

/** Settled, as every viewer hears of it. */
async function say(client, name, prompt) {
    const ended = Promise.withResolvers();
    const leave = client.watch(name, update => { if (update.type === "ended") ended.resolve(update.status); });
    const result = await client.send(name, prompt);
    assert.equal(result.type, "started", JSON.stringify(result));
    const status = await ended.promise;
    leave();
    return { runId: result.runId, status };
}

test("a new session, its name, and a repeated request", async t => {
    const hub = await setup(t);
    const client = await hub.connect();
    const name = await client.createSession("once");
    assert.equal(await client.createSession("once"), name);
    assert.match(name, /^[a-z]+(-[a-z]+){1,2}$/);
    assert.deepEqual(await listed(client), ["home", "other", name].sort());
    await client.renameSession(name, "  Trip plans ");
    assert.equal((await client.openSession(name)).title, "Trip plans");
    await assert.rejects(client.renameSession(name, "  "), /Enter a name/);
    await assert.rejects(client.renameSession("absent", "Name"), /No such session/);
    // The first message titles only a session with no name.
    await say(client, name, "Where to?");
    assert.equal((await client.listSessions()).find(s => s.name === name).title, "Trip plans");
});

test("a rename beside a running turn outlasts it", async t => {
    const blocked = Promise.withResolvers();
    const hub = await setup(t, new ScriptedProvider(() => blocked.promise));
    const client = await hub.connect("home");
    const turn = say(client, "home", "Slow question");
    for (let i = 0; !hub.model.seen.length && i < 200; i++) await delay(10);
    await client.renameSession("home", "Renamed");
    await assert.rejects(client.forkSession("home", "full"), /A turn is running/);
    blocked.resolve(reply("Done"));
    assert.equal((await turn).status, "completed");
    assert.equal((await client.openSession("home")).title, "Renamed");
});

test("undo and redo for every viewer, and only of what the person saw", async t => {
    const hub = await setup(t);
    const client = await hub.connect("home");
    const other = await hub.connect("home");
    const first = await say(client, "home", "One");
    await hub.write("home", "notes.txt", "before two");
    const second = await say(client, "home", "Two");
    await hub.write("home", "notes.txt", "after two");
    const seen = await client.head("home");
    const told = Promise.withResolvers();
    other.watch("home", update => { if (update.type === "ended") told.resolve(update.status); });
    await assert.rejects(client.undo("home", second.runId, "0".repeat(40)), /Stale workspace head/);
    await assert.rejects(client.undo("home", "absent", seen), /Unknown run/);
    const at = await client.undo("home", second.runId, seen);
    assert.equal(await told.promise, "cancelled");
    assert.deepEqual((await client.getRuns("home")).map(r => r.runId), [first.runId]);
    assert.equal(await text(client, "home", "notes.txt"), "before two");
    await assert.rejects(client.redo("home", seen), /nothing to redo/);
    await client.redo("home", at);
    assert.deepEqual((await client.getRuns("home")).map(r => r.runId), [first.runId, second.runId]);
    assert.equal(await text(client, "home", "notes.txt"), "after two");
    // A new turn replaces what was undone.
    const back = await client.undo("home", first.runId, await client.head("home"));
    const third = await say(client, "home", "Instead");
    assert.deepEqual((await client.getRuns("home")).map(r => r.runId), [third.runId]);
    await assert.rejects(client.redo("home", back), /nothing to redo/);
});

test("an interrupted turn can be undone", async t => {
    const hub = await setup(t, new ScriptedProvider([{ ...reply(""), fail: "provider" }, reply("Fresh")]));
    const client = await hub.connect("home");
    const { runId, status } = await say(client, "home", "Cut short");
    assert.equal(status, "interrupted");
    await client.undo("home", runId, await client.head("home"));
    assert.deepEqual(await client.getRuns("home"), []);
    assert.equal((await say(client, "home", "Again")).status, "completed");
    assert.equal((await client.getRuns("home")).length, 1);
});

test("forks keep what they're asked to, with app data and a model of their own", async t => {
    const registry = createRegistry({
        HUB_MODEL: "compatible:base", HUB_MODELS: "compatible:better", COMPATIBLE_BASE_URL: "http://localhost:9999/v1", COMPATIBLE_API_KEY: "key",
    });
    registry.model = () => new ScriptedProvider(() => reply("Done"));
    const hub = await setup(t, undefined, { registry });
    const client = await hub.connect("home");
    const { revision, providers } = await client.modelOptions("home");
    const spec = providers.flatMap(p => p.models.map(m => `${p.id}:${m}`)).find(s => s !== "compatible:base");
    await client.chooseModel("home", spec, revision);
    const { runId } = await say(client, "home", "Build it");
    await client.renameSession("home", "Journal");
    await hub.write("home", "app.txt", "the app");
    const db = await hub.runtime.apps.database("home");
    await db.query("CREATE TABLE notes (body TEXT PRIMARY KEY NOT NULL)");
    await db.query("INSERT INTO notes VALUES ('shared past')");

    const size = await client.sessionSize("home");
    assert.ok(size.current > 0 && size.history > 0 && size.freed > 0, "a session's size");
    const names = {};
    for (const inherit of ["full", "compact", "fresh"]) names[inherit] = await client.forkSession("home", inherit);
    await assert.rejects(client.forkSession("home", "all"), /Unknown kind/);
    const titles = Object.fromEntries((await client.listSessions()).map(s => [s.name, s.title]));
    assert.deepEqual(Object.values(names).map(n => titles[n]), ["Journal (fork)", "Journal (compact)", "Journal (files)"]);
    for (const [inherit, name] of Object.entries(names)) {
        await client.openSession(name);
        assert.equal(await text(client, name, "app.txt"), "the app");
        assert.deepEqual((await client.getRuns(name)).map(r => r.runId), inherit === "fresh" ? [] : [runId]);
        assert.equal((await client.modelOptions(name)).current, spec);
        const own = await hub.runtime.apps.database(name);
        await own.query("INSERT INTO notes VALUES (?)", [inherit]);
        assert.deepEqual((await own.query("SELECT body FROM notes")).rows.map(r => r.body), ["shared past", inherit]);
    }
    assert.equal((await db.query("SELECT body FROM notes")).rows.length, 1);
    // Its history came along, or didn't.
    await client.undo(names.full, runId, await client.head(names.full));
    assert.deepEqual(await client.getRuns(names.full), []);
    await assert.rejects(client.undo(names.compact, runId, await client.head(names.compact)), /isn’t recorded/);
    // Only the three forks and their parent, no scratch branches.
    assert.equal((await hub.storage.store.sessions()).length, 5);
    await hub.restart();
    const later = await hub.connect(names.fresh);
    assert.equal((await later.modelOptions(names.fresh)).current, spec);
    assert.equal((await (await hub.runtime.apps.database(names.fresh)).query("SELECT body FROM notes")).rows.length, 2);
});

test("the trash stops a session everywhere and gives it back whole", async t => {
    const blocked = Promise.withResolvers();
    const hub = await setup(t, new ScriptedProvider(() => blocked.promise));
    const client = await hub.connect("home");
    const other = await hub.connect("home");
    await hub.write("home", "cron/tick.cron", "# home=home since=2026-03-01T00:00Z\n* * * * * echo ran\n");
    await hub.write("home", "cron/held.cron", "# home=home since=2026-03-01T00:00Z\n* * * * * echo held\n");
    const held = (await client.schedules("home")).schedules.find(s => s.name === "held");
    await client.controlSchedule("home", "held", held.revision, "pause");
    const db = await hub.runtime.apps.database("home");
    await db.query("CREATE TABLE notes (body TEXT PRIMARY KEY NOT NULL)");
    const { identity } = hub.storage;
    const grant = { session: "home", hubId: identity.id, databaseId: db.databaseId };
    const installed = new MessageChannel();
    await hub.runtime.apps.serve(installed.port1, grant);
    const cut = new Promise(resolve => installed.port2.addEventListener("close", resolve));
    installed.port2.start();

    // From here on it's due every minute.
    await hub.tick(due);
    assert.deepEqual(await hub.tick(due + minute), [["home", "tick", "ok"]]);

    // Mid-turn, from a device that isn't looking at it.
    const ended = Promise.withResolvers();
    other.watch("home", update => { if (update.type === "ended") ended.resolve(update.status); });
    assert.equal((await client.send("home", "A long job")).type, "started");
    const lister = await hub.connect();
    const waiting = lister.trashSession("home");
    for (let i = 0; !hub.runtime.trash.has("home") && i < 200; i++) await delay(10);
    blocked.resolve(reply("Too late"));
    await waiting;
    assert.equal(await ended.promise, "cancelled");
    await cut;

    assert.deepEqual(await listed(lister), ["other"]);
    assert.deepEqual((await lister.listSessions()).map(s => s.name), ["other"]);
    const { sessions, gone } = await lister.trash();
    assert.deepEqual([sessions.map(s => [s.name, s.title]), gone], [[["home", "A long job"]], []]);
    assert.equal((await other.send("home", "Hello?")).type, "error");
    for (const attempt of [
        () => other.openSession("home"), () => other.getRuns("home"), () => lister.trashSession("home"),
        () => lister.renameSession("home", "x"), () => lister.sessionSize("home"), () => lister.forkSession("home", "full"),
        () => hub.runtime.apps.serve(new MessageChannel().port1, grant),
        () => Array.fromAsync(lister.replicaChanges("home", "a".repeat(40))),
    ]) await assert.rejects(attempt());
    assert.deepEqual(await hub.tick(due + 2 * minute), []);

    await hub.restart();
    assert.deepEqual(await hub.tick(due + 3 * minute), []);
    const again = await hub.connect();
    assert.deepEqual(await listed(again), ["other"]);
    await again.restoreSession("home");
    await assert.rejects(again.restoreSession("home"), /no longer in the trash/);
    assert.deepEqual(await again.trash(), { sessions: [], gone: [] });
    await again.openSession("home");
    assert.equal((await again.getRuns("home"))[0].status, "cancelled");
    await hub.tick(due + 10 * minute);
    assert.deepEqual(await hub.tick(due + 11 * minute), [["home", "tick", "ok"]]);
    const status = await again.schedules("home");
    assert.equal(status.schedules.find(s => s.name === "held").held, true);
    assert.equal((await (await hub.runtime.apps.database("home")).query("SELECT count(*) AS n FROM notes")).rows[0].n, 0);
    assert.equal((await say(again, "home", "Welcome back")).status, "completed");
});

test("a schedule under way stops when its session goes", async t => {
    const hub = await setup(t);
    const client = await hub.connect("home");
    await hub.write("home", "cron/slow.cron", "# home=home since=2026-03-01T00:00Z\n@at 2026-04-01T12:00:00Z sleep 60; echo finished > finished\n");
    hub.now = due;
    const [fire] = await hub.runtime.clock.tick();
    assert.equal(fire.name, "slow");
    for (let i = 0; !(await client.schedules("home")).schedules[0].running && i < 200; i++) await delay(10);
    const before = Date.now();
    await client.trashSession("home");
    assert.ok(Date.now() - before < 10000, "waited for the command");
    assert.equal((await fire.result).state, "killed");
    await client.restoreSession("home");
    await client.openSession("home");
    await assert.rejects(client.readFile("home", "finished"));

    // Claimed, but not started yet.
    await hub.write("home", "cron/next.cron", "# home=home since=2026-03-01T00:00Z\n@at 2026-04-01T12:05:00Z echo next > next\n");
    hub.now = due + 5 * minute;
    const [next] = await hub.runtime.clock.tick();
    await client.trashSession("home");
    assert.equal((await next.result).state, "skipped");
});

test("emptying deletes what was shown, for good, and keeps shared data", async t => {
    const hub = await setup(t);
    const { store } = hub.storage;
    const client = await hub.connect("home");
    const own = await client.forkSession("home", "full");
    const file = ref => join(hub.directory, "databases", ref.id);
    // One database both "home" and "other" use, as imported forks do.
    const shared = await hub.runtime.apps.database("home");
    await shared.query("CREATE TABLE notes (body TEXT PRIMARY KEY NOT NULL)");
    await shareDb(store, "home", "other");
    await (await hub.runtime.apps.database(own)).query("CREATE TABLE mine (body TEXT PRIMARY KEY NOT NULL)");
    const refs = { home: await dbOf(store, "home"), own: await dbOf(store, own) };
    assert.ok(existsSync(file(refs.home)) && existsSync(file(refs.own)));

    for (const name of ["home", own]) await client.trashSession(name);
    const late = await client.createSession();
    await client.trashSession(late);
    await client.emptyTrash(["home", own, "other"]);
    const { sessions, gone } = await client.trash();
    assert.deepEqual([sessions.map(s => s.name), gone.sort()], [[late], ["home", own].sort()]);
    assert.deepEqual((await store.sessions()).sort(), [late, "other"].sort());
    assert.ok(existsSync(file(refs.home)));
    assert.ok(!existsSync(file(refs.own)));
    assert.deepEqual((await store.repo.branches.list()).filter(b => b.startsWith("db/" + refs.own.id)), []);
    assert.equal((await (await hub.runtime.apps.database("other")).query("SELECT count(*) AS n FROM notes")).rows[0].n, 0);
    await assert.rejects(client.restoreSession("home"), /no longer in the trash/);

    await hub.restart();
    const again = await hub.connect();
    assert.deepEqual((await again.trash()).gone.sort(), ["home", own].sort());
    // Imported again under its old name, it's an ordinary session.
    await (await hub.storage.store.open("home")).close();
    assert.deepEqual((await again.trash()).gone, [own]);
    assert.deepEqual(await listed(again), ["home", "other"]);
    await again.openSession("home");
    // Its name stays taken, for what still mentions it.
    assert.ok(await hub.storage.store.repo.store.has("studio/named/" + own));
});

test("a Hub that stops on the way to the trash finishes there", async t => {
    const hub = await setup(t, new ScriptedProvider([{ ...reply(""), fail: "provider" }]));
    const client = await hub.connect("home");
    await say(client, "home", "Cut short");
    // As after a crash: recorded, with a run still checkpointed.
    await hub.runtime.trash.put("home");
    await hub.restart();
    const again = await hub.connect();
    assert.equal(hub.runtime.studio.opened("home"), undefined);
    await again.restoreSession("home");
    await again.openSession("home");
    assert.equal((await again.getRuns("home")).length, 1);
});

test("an earlier Spoke connects as before", async t => {
    const hub = await setup(t);
    const { port1, port2 } = new MessageChannel();
    hub.runtime.serve(port1);
    const welcome = await new Promise(resolve => {
        port2.onmessage = ({ data }) => resolve(data);
        port2.postMessage({ type: "hello", version: 1, requires: ["sessions", "turns"], supports: ["models"] });
    });
    assert.equal(welcome.type, "welcome");
    assert.ok(!welcome.capabilities.includes("manage"));
    const refused = await new Promise(resolve => {
        port2.onmessage = ({ data }) => resolve(data);
        port2.postMessage({ type: "call", id: "1", hubId: welcome.hubId, method: "trashSession", name: "home", args: [], requestId: "r" });
    });
    assert.match(refused.message, /capability unavailable/);
    port2.close();
});
