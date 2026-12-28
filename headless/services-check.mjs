// One session's agent asks another's app, whose handlers run in a real
// Chromium worker with that session's database.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { step, use } from "./check/scripted.mjs";
import { createChromiumRunner } from "./chromium/index.js";
import { openRuntime } from "./runtime.mjs";
import { openHubStore } from "./store.mjs";

const FILES = {
    "app/index.html": "<h1>Calendar</h1>",
    "app/lib/events.js": `export const on = (db, day) => db.query("SELECT title FROM events WHERE day = ? ORDER BY id", [day]);\n`,
    "app/api/events.js": `import * as host from 'host'
import { on } from '../lib/events.js'
const { db } = host
export async function GET(request) {
  const { rows } = await on(db, new URL(request.url).searchParams.get('day'))
  return Response.json({ titles: rows.map((row) => row.title), reaches: Object.keys(host).sort() })
}
export async function POST(request) {
  const { title, day } = await request.json()
  if (!title) return Response.json({ error: 'private detail' }, { status: 422 })
  await db.query('INSERT INTO events (title, day) VALUES (?, ?)', [title, day])
  return Response.json({ added: title }, { status: 201 })
}
`,
    "shared/calendar/ABOUT.md": "The family calendar.\n",
    "shared/calendar/service.toml": `[service]\nroutes = ["GET /api/events", "POST /api/events"]\n`,
};

const CHECK = `import * as host from 'host'
import { POST } from './app/api/events.js'
const { db } = host
const kept = await db.checkpoint('before').catch((error) => error.message)
await POST(new Request('http://app/api/events', { method: 'POST', body: '{"title":"Code","day":"x"}' }))
console.log((await db.query('SELECT title FROM events')).rows.map((row) => row.title).join(), kept, Object.keys(host).sort().join())`;

test("an agent asks another session's app", { timeout: 60000 }, async (t) => {
    await using resources = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "services-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const storage = await openHubStore(join(root, "hub"), { init: true });
    resources.defer(() => storage.close());
    for (const [name, files] of Object.entries({ cal: FILES, home: { ...FILES, "check.ts": CHECK } })) {
        const ws = await storage.store.open(name);
        for (const [path, text] of Object.entries(files)) await ws.files.write(path, text);
        await ws.close();
    }
    const runner = createChromiumRunner({ executablePath: process.env.CHROME });
    resources.defer(() => runner.close());
    let calls = [];
    const model = new ScriptedProvider(() => calls.length ? calls.shift() : step({ text: "Done" }));
    const runtime = await openRuntime({ ...storage, model, runner });
    resources.defer(() => runtime.close());
    const { hub } = runtime.studio;
    await hub.openSession("home");
    const db = await runtime.apps.database("cal");
    await db.query("CREATE TABLE events (id INTEGER PRIMARY KEY NOT NULL, title TEXT NOT NULL, day TEXT NOT NULL)");
    await db.query("INSERT INTO events (title, day) VALUES ('Dentist', '2026-04-02')");

    /** What the terminal answers the agent. */
    async function run(command) {
        calls = [use("terminal", { command })];
        const ended = Promise.withResolvers();
        const { runId } = await runtime.send("home", "Go", crypto.randomUUID());
        const stop = hub.watch("home", (update) => { if (update.type === "ended" || (update.type === "snapshot" && !update.live)) ended.resolve(); });
        await ended.promise;
        stop();
        const { messages } = (await hub.getRuns("home")).find((run) => run.runId === runId);
        return messages.flatMap(({ parts }) => parts).find(({ kind }) => kind === "tool_result").content;
    }

    assert.match(await run("ws-sessions directory"), /cal:shared\/calendar "The family calendar\." GET \/api\/events, POST \/api\/events/);
    // It reaches its own database, and none of the hosts the agent there has.
    assert.match(await run("ws-service call cal:shared/calendar GET '/api/events?day=2026-04-02'"), /\{"titles":\["Dentist"\],"reaches":\["cache","db","env","fs"\]\}/);
    assert.match(await run(`ws-service call cal:shared/calendar POST /api/events --json '{"title":"Swimming","day":"2026-04-02"}'`), /\{"added":"Swimming"\}/);
    assert.deepEqual((await db.query("SELECT title FROM events ORDER BY id")).rows.map(({ title }) => title), ["Dentist", "Swimming"]);

    // A test run changes copies alone, its own app's included.
    const add = `POST /api/events --json '{"title":"Rehearsal","day":"2026-04-02"}'`;
    assert.match(await run(`ws-env run --copy-live ws-service call cal:shared/calendar ${add}`), /\{"added":"Rehearsal"\}/);
    const own = await runtime.apps.database("home");
    await own.query("CREATE TABLE events (id INTEGER PRIMARY KEY NOT NULL, title TEXT NOT NULL, day TEXT NOT NULL)");
    await own.query("INSERT INTO events (title, day) VALUES ('Mine', '2026-04-02')");
    assert.match(await run(`ws-service call home:shared/calendar ${add}`), /Try it on a copy of its data: ws-env run --copy-live/);
    assert.match(await run(`ws-env run --copy-live ws-service call home:shared/calendar ${add}`), /\{"added":"Rehearsal"\}/);
    assert.match(await run(`ws-env run ws-service call home:shared/calendar ${add}`), /no such table[^]*empty test data/);
    assert.match(await run("ws-env run --copy-live run-ts check.ts"), /Mine,Code A test copy of the database can't take checkpoints cache,db,env,fs/);
    assert.deepEqual((await own.query("SELECT title FROM events")).rows.map(({ title }) => title), ["Mine"]);
    assert.deepEqual((await db.query("SELECT title FROM events ORDER BY id")).rows.map(({ title }) => title), ["Dentist", "Swimming"]);
    assert.deepEqual((await storage.store.sessions()).sort(), ["cal", "home"]);
    const left = (await readdir(root, { recursive: true })).filter((path) => path.includes(".tests/"));
    assert.deepEqual(left, []);

    const refused = await run(`ws-service call cal:shared/calendar POST /api/events --json '{}'`);
    assert.match(refused, /service request failed \(HTTP 422\)/);
    assert.doesNotMatch(refused, /private detail/);
    // Its agent never woke.
    await hub.openSession("cal");
    assert.deepEqual(await hub.getRuns("cal"), []);

    const { port1, port2 } = new MessageChannel();
    runtime.serve(port1);
    resources.defer(() => port2.close());
    const spoke = new RemoteHub();
    await spoke.connect(port2);
    await spoke.trashSession("cal");
    assert.match(await run("ws-service call cal:shared/calendar GET /api/events"), /service unavailable/);
});
