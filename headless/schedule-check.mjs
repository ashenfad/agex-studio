// Exercise a real SQLite Hub with a deterministic clock. Only the provider
// and time are scripted. Schedule definitions and turns use the public APIs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ScriptedProvider } from "agex-ts";
import { noWorker, step, use } from "./check/scripted.mjs";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const due = Date.parse("2026-04-01T12:00:00Z");
const hour = 3600000;
const reply = text => step({ text });

async function setup(t, steps, jobs, capacity = 10, options = {}) {
    const root = await mkdtemp(join(tmpdir(), "hub-schedules-"));
    const directory = join(root, "home");
    const model = new ScriptedProvider(steps);
    const clients = new Set();
    let now = due - 10000;
    let runtime;
    let storage = await openHubStore(directory, { init: true });
    function disconnect() {
        for (const client of clients) client.disconnect();
        clients.clear();
    }
    async function stop() {
        disconnect();
        await runtime?.close();
        runtime = undefined;
        storage.close();
    }
    t.after(async () => {
        await stop();
        await rm(root, { recursive: true, force: true });
    });
    for (const [session, name, when, command] of jobs) {
        const ws = await storage.store.open(session);
        await ws.files.write(`cron/${name}.cron`, `# home=${session} since=2026-03-01T00:00Z\n${when} ${command}\n`);
        await ws.close();
    }
    async function start(interval = 0) {
        runtime = await openRuntime({ ...storage, model, runner: noWorker, ...options, scheduling: { now: () => now, interval, capacity, patience: 100 } });
    }
    await start();
    return {
        model, disconnect,
        async restart(at, interval) {
            await stop();
            now = at;
            storage = await openHubStore(directory);
            await start(interval);
        },
        async connect(session = "home") {
            const { port1, port2 } = new MessageChannel();
            runtime.serve(port1);
            const client = new RemoteHub();
            clients.add(client);
            await client.connect(port2);
            await client.openSession(session);
            return client;
        },
        async tick(at) {
            now = at;
            const fires = await runtime.clock.tick();
            return Promise.all(fires.map(async fire => [fire.name, (await fire.result).state]));
        },
        async runs(session, count) {
            for (let i = 0; i < 250; i++) {
                const chat = runtime.studio.opened(session);
                if (chat) {
                    const runs = await runtime.studio.hub.getRuns(session);
                    if (runs.length === count) return runs;
                }
                await delay(20);
            }
            assert.fail(`Expected ${count} stored turns in ${session}`);
        },
    };
}

const once = "@at 2026-04-01T12:00:00Z";

test("one clock for two viewers and no viewers, including an unopened session at startup", async t => {
    const hub = await setup(t, [reply("briefing")], [
        ["home", "record", once, "echo once >> journal"],
        ["unseen", "report", "@at 2026-04-01T12:01:00Z", "ws-wake 'Report due'"],
    ]);
    const a = await hub.connect();
    const b = await hub.connect();
    assert.deepEqual(await hub.tick(due), [["record", "ok"]]);
    assert.deepEqual(await hub.tick(due), []);
    for (const client of [a, b]) {
        assert.equal(new TextDecoder().decode(await client.readFile("home", "journal")), "once\n");
        assert.equal((await client.schedules("home")).budget.left, 10);
    }
    hub.disconnect();
    await hub.restart(due + 90000, 50);
    const [run] = await hub.runs("unseen", 1);
    assert.equal(run.status, "completed");
    assert.match(run.messages[0].parts[0].text, /Report due/);
    const reopened = await hub.connect("unseen");
    assert.equal((await reopened.getRuns("unseen"))[0].runId, run.runId);
    assert.equal((await reopened.schedules("unseen")).budget.left, 9);
    assert.equal(hub.model.seen.length, 1);
    assert.equal(new TextDecoder().decode(await (await hub.connect()).readFile("home", "journal")), "once\n");
});

test("a session is at work until the delegate its turn left running answers", async t => {
    const answer = Promise.withResolvers();
    let turns = 0;
    const hub = await setup(t, async sent => {
        if (sent.some(([, text]) => text.includes("you are a delegate of"))) { await answer.promise; return reply("Three."); }
        return turns++ ? reply("ok") : use("terminal", { command: "ws-sessions ask --name scout 'Look'" });
    }, [["home", "later", "@at 2026-05-01T12:00:00Z", "echo later"]]);
    const client = await hub.connect();
    await client.send("home", "Count them");
    await hub.runs("home", 1);
    assert.deepEqual((await client.replicaRoster()).busy, ["home"]);
    answer.resolve();
    for (let i = 0; i < 250 && (await client.replicaRoster()).busy.length; i++) await delay(20);
    assert.deepEqual((await client.replicaRoster()).busy, []);
});

test("a schedule's own delegate shows, without marking its session at work", async t => {
    const asked = Promise.withResolvers(), answer = Promise.withResolvers();
    const hub = await setup(t, async () => { asked.resolve(); await answer.promise; return reply("NOTHING\nQuiet"); }, [
        ["home", "delegate", once, "ws-sessions ask --wait --allow-nothing --raw check"],
    ]);
    const client = await hub.connect();
    const ticked = hub.tick(due);
    await asked.promise;
    const { delegates } = await client.activity("home");
    assert.deepEqual(delegates.map(row => [row.status, row.scheduled]), [["running", true]]);
    assert.deepEqual((await client.replicaRoster()).busy, []);
    answer.resolve();
    assert.deepEqual(await ticked, [["delegate", "ok"]]);
});

test("a quiet scheduled delegate spends the last wake, while shell jobs still run", async t => {
    const hub = await setup(t, [reply("NOTHING\nQuiet"), reply("Follow-up")], [
        ["home", "delegate", once, "ws-sessions ask --wait --allow-nothing --raw check && ws-wake follow-up"],
        ["home", "local", "@at 2026-04-01T12:01:00Z", "echo checked > check"],
    ], 1);
    const client = await hub.connect();
    assert.deepEqual(await hub.tick(due), [["delegate", "ok"]]);
    assert.deepEqual(await hub.tick(due + 60000), [["local", "ok"]]);
    assert.equal(hub.model.seen.length, 1);
    assert.deepEqual(await client.getRuns("home"), []);
    const status = await client.schedules("home");
    assert.deepEqual(status.budget, { capacity: 1, left: 0, nextAt: due + hour });
    hub.disconnect();
    await hub.tick(due + hour - 1);
    assert.equal(hub.model.seen.length, 1);
    await hub.tick(due + hour);
    const [run] = await hub.runs("home", 1);
    assert.match(run.messages[0].parts[0].text, /follow-up/);
    assert.equal(hub.model.seen.length, 2);
    assert.equal((await (await hub.connect()).schedules("home")).budget.left, 0);

    // In v1 only the allowance resets. Settled alerts stay settled.
    await hub.restart(due + hour + 10_000);
    assert.deepEqual(await hub.tick(due + hour + 10_000), []);
    assert.equal((await (await hub.connect()).schedules("home")).budget.left, 1);
    assert.equal(hub.model.seen.length, 2);
});

test("individual and global holds survive a deadline, with manual retry deduplicated across ports", async t => {
    const hub = await setup(t, [], [
        ["home", "held", once, "echo held >> log"],
        ["other", "allowed", once, "echo allowed >> log"],
    ]);
    const old = await hub.connect();
    const [spec] = (await old.schedules("home")).schedules;
    await old.controlSchedule("home", spec.name, spec.revision, "pause");
    await old.pauseBackground("home", true);
    await hub.restart(due + 30000);
    assert.deepEqual((await hub.tick(due + 30000)).filter(([, state]) => state === "ok"), []);
    const client = await hub.connect("other");
    assert.equal((await client.schedules("other")).globalPaused, true);
    await client.pauseBackground("other", false);
    assert.deepEqual(await hub.tick(due + 40000), [["allowed", "ok"]]);
    const reopened = await hub.connect();
    assert.equal((await reopened.schedules("home")).schedules[0].held, true);
    await reopened.controlSchedule("home", spec.name, spec.revision, "resume");
    assert.deepEqual(await hub.tick(due + 50000), [["held", "ok"]]);
    const run = client => client.controlSchedule("home", spec.name, spec.revision, "run", "same-id");
    assert.equal((await run(reopened)).state, "ok");
    await hub.restart(due + 55000);
    const retry = await hub.connect();
    assert.equal((await run(retry)).state, "ok");
    assert.equal(new TextDecoder().decode(await retry.readFile("home", "log")), "held\nheld\n");
});

test("a site nobody is there to allow doesn't hold up the next schedule, and can be allowed later", async t => {
    const ask = use("request_sites", { domains: ["example.org"], why: "Read the news" });
    const hub = await setup(t, [ask, reply("Couldn't reach example.org"), ask, reply("Read example.org")], [
        ["home", "tonight", once, "ws-wake 'Collect the news'"],
        ["home", "tomorrow", "@at 2026-04-02T12:00:00Z", "ws-wake 'Collect the news'"],
    ], 10, { browser: { tools: () => [] } });
    const answered = run => run.messages.flatMap(({ parts }) => parts).find(({ kind }) => kind === "tool_result").content;
    assert.deepEqual(await hub.tick(due), [["tonight", "ok"]]);
    const [first] = await hub.runs("home", 1);
    assert.equal(first.status, "completed");
    assert.match(answered(first), /Nobody answered/);

    // Back the next morning, before the next one.
    const client = await hub.connect();
    const [question, ...rest] = await client.approvals("home");
    assert.deepEqual(rest, []);
    assert.deepEqual(question, { id: question.id, kind: "sites", hostOnly: false, domains: ["example.org"], why: "Read the news", missed: true });
    await client.answer("home", question.id, true, "allow");
    assert.deepEqual(await client.approvals("home"), []);
    hub.disconnect();

    assert.deepEqual(await hub.tick(due + 24 * hour), [["tomorrow", "ok"]]);
    const [, second] = await hub.runs("home", 2);
    assert.equal(second.status, "completed");
    assert.match(answered(second), /already allowed/);
});
