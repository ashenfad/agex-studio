import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { noWorker } from "../check/scripted.mjs";
import { RemoteHub } from "../../src/lib/hub/remote.js";
import { openRuntime } from "../runtime.mjs";
import { openHubStore } from "../store.mjs";
import { createRegistry } from "./registry.mjs";

test("session choices survive concurrent views, restart and provider removal", { timeout: 20000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "studio-models-"));
    const reply = Promise.withResolvers();
    const calls = [];
    const sockets = [];
    let storage, runtime;
    async function stop() {
        for (const spoke of sockets.splice(0)) spoke.disconnect();
        await runtime?.close();
        storage?.close();
        storage = runtime = null;
    }
    t.after(async () => {
        reply.resolve();
        await stop();
        await rm(root, { recursive: true });
    });
    async function start(init) {
        storage = await openHubStore(join(root, "hub"), { init });
        if (init) for (const name of ["home", "other"]) await (await storage.store.open(name)).close();
        const registry = createRegistry({
            HUB_MODEL: "compatible:base", COMPATIBLE_BASE_URL: "http://localhost:9999/v1",
            COMPATIBLE_API_KEY: "private-token", OPENROUTER_API_KEY: init ? "private-router" : "",
        }, { fetch: async () => Response.json({ data: [{ id: "base", max_model_len: 32000 }] }) });
        registry.model = (spec, name) => new ScriptedProvider(async () => {
            calls.push([spec, name]);
            await reply.promise;
            return { kind: "model", text: "Answer", thinking: "", tool_calls: [], fail: "", input_tokens: 0 };
        });
        runtime = await openRuntime({ ...storage, registry, runner: noWorker });
    }
    async function connect() {
        const { port1, port2 } = new MessageChannel();
        runtime.serve(port1);
        const spoke = new RemoteHub();
        sockets.push(spoke);
        await spoke.connect(port2, { requires: ["sessions", "turns", "models"] });
        await spoke.openSession("home");
        return spoke;
    }

    await start(true);
    const first = await connect();
    const second = await connect();
    const initial = await first.modelOptions("home");
    assert.equal(initial.inherited, true);
    assert.doesNotMatch(JSON.stringify(initial), /localhost|private-/);
    const ended = Promise.withResolvers();
    first.watch("home", update => {
        if (update.type === "ended") ended.resolve(update.status);
    });
    assert.equal((await first.send("home", "Hold open")).type, "started");
    const next = "openrouter:org/model:free";
    await assert.rejects(second.chooseModel("home", next, initial.revision), /busy/);
    await assert.rejects(second.chooseFold("home", 0, initial.revision), /busy/);
    reply.resolve();
    assert.equal(await ended.promise, "completed");
    assert.equal((await first.context("home")).budget, 24000);
    const pin = await second.chooseFold("home", 50000, initial.revision, "pin");
    assert.deepEqual(pin.folding, { defaultBudget: 150000, override: 50000, window: 32000, effective: 24000 });
    assert.deepEqual(await first.chooseFold("home", 50000, initial.revision, "pin"), pin);
    await assert.rejects(first.chooseFold("home", 0, initial.revision), /changed/);
    const saved = await second.chooseModel("home", next, pin.revision, "switch");
    assert.equal(saved.folding.effective, 50000);
    assert.equal((await first.context("home")).budget, 50000);
    assert.equal(saved.current, next);
    assert.equal(saved.inherited, false);
    assert.deepEqual(await first.modelOptions("home"), saved);
    await assert.rejects(first.chooseModel("home", "compatible:old", initial.revision), /changed/);
    await first.openSession("other");
    assert.equal((await first.modelOptions("other")).current, initial.current);
    await stop();

    await start(false);
    const restarted = await connect();
    const missing = await restarted.modelOptions("home");
    assert.equal(missing.current, next);
    assert.equal(missing.folding.override, 50000);
    assert.equal(missing.available, false);
    assert.equal((await restarted.getRuns("home")).length, 1);
    const refused = await restarted.send("home", "No fallback");
    assert.equal(refused.type, "error");
    assert.match(refused.message, /unavailable/);
    assert.deepEqual(calls, [["compatible:base", "home"]]);
    const restored = await restarted.chooseModel("home", null, missing.revision);
    assert.equal(restored.inherited, true);
    assert.equal(restored.current, missing.defaultModel);
    assert.equal(restored.available, true);
    const off = await restarted.chooseFold("home", 0, restored.revision);
    assert.equal((await restarted.context("home")).budget, 0);
    const follow = await restarted.chooseFold("home", null, off.revision);
    assert.equal(follow.folding.override, null);
    assert.equal((await restarted.send("home", "Continue")).type, "started");
});
