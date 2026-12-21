import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "agex-ts";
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
        assert.deepEqual(spoke.capabilities, ["sessions", "turns", "files", "recovery", "schedules", "background"]);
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
    assert.equal((await second.send("home", "Other", "different")).type, "not-sent");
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
