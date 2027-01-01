import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "agex-ts";
import { CAPABILITIES } from "../src/lib/hub/protocol.js";
import { openRuntime } from "./runtime.mjs";
import { openHubStore } from "./store.mjs";
import { RemoteHub } from "../src/lib/hub/remote.js";

const runner = { worker: { target: "browser", factory: async () => { throw new Error("unexpected worker"); } } };
const reply = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });

async function fixture(t, model) {
    const root = await mkdtemp(join(tmpdir(), "runtime-"));
    const storage = await openHubStore(join(root, "home"), { init: true });
    const seed = await storage.store.open("home");
    await seed.close();
    const runtime = await openRuntime({ ...storage, model, runner });
    t.after(async () => {
        await runtime.close();
        storage.close();
        await rm(root, { recursive: true });
    });
    return async () => {
        const { port1, port2 } = new MessageChannel();
        runtime.serve(port1);
        const spoke = new RemoteHub();
        await spoke.connect(port2);
        // This fixture has one scripted model and no provider registry, browser or GitHub.
        const unavailable = ["models", "catalog", "autoFold", "chatgpt", "browser", "publish", "publishApp"];
        assert.deepEqual(spoke.capabilities, CAPABILITIES.filter(name => !unavailable.includes(name)));
        await spoke.openSession("home");
        return spoke;
    };
}

test("the host keeps a turn and its admission across disconnected Spokes", { timeout: 15000 }, async t => {
    const blocked = Promise.withResolvers();
    const model = new ScriptedProvider(() => blocked.promise);
    const connect = await fixture(t, model);
    const first = await connect();
    const result = await first.send("home", "Test", "request");
    assert.equal(result.type, "started");
    first.disconnect();
    const second = await connect();
    const duplicate = await second.send("home", "Test", "request");
    assert.deepEqual(duplicate, result);
    // Another message waits for the turn running, until it's taken back.
    const other = await second.send("home", "Other", "different");
    assert.equal(other.type, "queued");
    assert.deepEqual((await second.activity("home")).queued, [{ id: other.id, text: "Other" }]);
    assert.equal(await second.withdraw("home", other.id), true);
    const live = Promise.withResolvers();
    const end = Promise.withResolvers();
    second.watch("home", update => {
        if (update.type === "snapshot") live.resolve(update.live);
        if (update.type === "ended") end.resolve(update.status);
    });
    assert.equal((await live.promise).prompt, "Test");
    blocked.resolve(reply({ text: "Done" }));
    assert.equal(await end.promise, "completed");
    assert.equal(model.seen.length, 1);
    const [run] = await second.getRuns("home");
    assert.equal(run.runId, result.runId);
    assert.equal(run.messages.at(-1).parts[0].text, "Done");
    assert.equal((await second.listSessions())[0].title, "Test");
    await assert.rejects(second.abandon("home", run.runId), /interrupted/);
    second.disconnect();
});

test("replicas keep the installation identity and the committed head across Hub restarts", async t => {
    const root = await mkdtemp(join(tmpdir(), "replica-"));
    const directory = join(root, "hub");
    t.after(() => rm(root, { recursive: true }));
    async function inspect(init) {
        const storage = await openHubStore(directory, { init, name: init ? "Home Studio" : undefined });
        if (init) {
            const ws = await storage.store.open("home");
            await ws.files.write("calendar.txt", "Friday");
            await ws.close();
        }
        const runtime = await openRuntime({ ...storage, model: new ScriptedProvider([]), runner });
        const spoke = new RemoteHub();
        try {
            const { port1, port2 } = new MessageChannel();
            runtime.serve(port1);
            await spoke.connect(port2);
            const roster = await spoke.replicaRoster();
            assert.equal(roster.id, storage.identity.id);
            assert.equal(roster.name, "Home Studio");
            const [row] = roster.sessions;
            assert.equal(row.name, "home");
            const commits = await Array.fromAsync(spoke.replicaCommits("home", row.head));
            assert.equal(commits.at(-1).hash, row.head);
            const [header] = await Array.fromAsync(spoke.replicaChanges("home", row.head));
            assert.equal(header.base, null);
            assert.match(header.state, /^[0-9a-f]{64}$/);
            return { roster, connection: spoke.hubId };
        } finally {
            spoke.disconnect();
            await runtime.close();
            storage.close();
        }
    }

    const before = await inspect(true);
    const after = await inspect(false);
    assert.deepEqual(before.roster, after.roster);
    assert.notEqual(before.connection, after.connection);
});

test("every device hears of a turn another started, its end, and a session made", { timeout: 15000 }, async t => {
    const blocked = Promise.withResolvers();
    const connect = await fixture(t, new ScriptedProvider(() => blocked.promise));
    const [one, two] = [await connect(), await connect()];
    let heard = 0;
    await two.listen(() => { heard++; });
    /** The Hub's list once it's as awaited, asked for only when told to. */
    async function told(work, as) {
        let from = heard;
        await work();
        for (;;) {
            while (heard === from) await new Promise(resolve => setTimeout(resolve, 5));
            from = heard;
            const roster = await two.replicaRoster();
            if (as(roster)) return;
        }
    }
    await told(() => one.send("home", "Test"), ({ busy }) => busy.includes("home"));
    await told(() => blocked.resolve(reply({ text: "Done" })), ({ busy, sessions }) => !busy.length && sessions[0].title === "Test");
    await told(() => one.createSession(), ({ sessions }) => sessions.length === 2);
    await told(() => one.renameSession("home", "Mine"), ({ sessions }) => sessions.some(({ title }) => title === "Mine"));
    one.disconnect();
    two.disconnect();
});
