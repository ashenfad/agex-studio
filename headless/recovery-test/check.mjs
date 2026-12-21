// node headless/recovery-test/check.mjs
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { openHubStore } from "../store.mjs";
import { name, prompt, reply, requestId, sent, start } from "./fixture.mjs";

async function crash(path, phase) {
    const child = fork(new URL("./child.mjs", import.meta.url), [path, phase]);
    const exit = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    try {
        const [admission] = await Promise.race([
            once(child, "message"),
            exit.then(([code, signal]) => { throw new Error("Hub exited before " + phase + " (" + (signal ?? code) + ")"); }),
        ]);
        assert.equal(admission.type, "started");
        assert.ok(admission.runId);
        assert.ok(child.kill("SIGKILL"));
        const [, signal] = await exit;
        assert.equal(signal, "SIGKILL");
        return admission;
    } finally {
        clearTimeout(timer);
        if (!child.killed) child.kill("SIGKILL");
        await exit;
    }
}

async function continueTurn(runtime, turn) {
    const ended = Promise.withResolvers();
    const unwatch = runtime.studio.hub.watch(name, update => {
        if (update.type === "ended") ended.resolve(update);
    });
    try {
        const admission = await runtime.resume(name, turn.runId, "continue");
        assert.equal(admission.type, "started");
        assert.equal(admission.runId, turn.runId);
        assert.equal((await ended.promise).status, "completed");
    } finally {
        unwatch();
    }
}

for (const phase of ["unbound", "generation", "round", "effect", "committed"]) {
    test("recover after process death at checkpoint " + phase, { timeout: 45_000 }, async (t) => {
        const root = await mkdtemp(join(tmpdir(), "agex-crash-"));
        let runtime, handle;
        t.after(async () => {
            try { await runtime?.close(); }
            finally {
                handle?.close();
                await rm(root, { recursive: true, force: true });
            }
        });
        const path = join(root, "hub");
        const admission = await crash(path, phase);

        handle = await openHubStore(path);
        const model = new ScriptedProvider([reply({ text: "Finished" })]);
        runtime = await start(handle, model);
        const runs = () => runtime.studio.hub.getRuns(name);
        const recovered = await runs();
        assert.equal(recovered.length, 1);
        const [turn] = recovered;
        assert.equal(turn.runId, admission.runId);
        assert.equal(turn.status, phase === "committed" ? "completed" : "interrupted");
        if (phase === "generation") {
            assert.match(turn.messages[0].parts[0].text, /Opening alert/);
            assert.equal(turn.messages[1].parts[0].text, prompt);
            const inbox = runtime.studio.opened(name).session.inbox;
            assert.deepEqual(await inbox.delivered(), []);
            assert.deepEqual(await inbox.pending(), []);
        } else assert.equal(turn.messages[0].parts[0].text, prompt);
        assert.deepEqual(await runtime.send(name, prompt, requestId), admission);
        await assert.rejects(runtime.send(name, "different prompt", requestId), /different payload/);
        assert.equal(model.seen.length, 0);

        if (phase === "committed") {
            assert.equal(turn.messages.at(-1).parts[0].text, "Already finished");
            return;
        }

        await assert.rejects(runtime.send(name, prompt, "new-id"), /resume or abandon/i);
        assert.equal(model.seen.length, 0);
        if (phase === "effect") {
            assert.match(turn.messages.at(-1).parts[0].content, /outcome unknown/i);
            await runtime.abandon(name, turn.runId, "discard");
            assert.equal(model.seen.length, 0);
            assert.equal(await readFile(sent(path), "utf8"), "sent\n");
        } else {
            await continueTurn(runtime, turn);
            assert.equal(model.seen.length, 1);
            if (phase === "round") {
                const ws = await handle.store.resolve(name);
                try {
                    assert.equal(await ws.files.readText("report"), "once\n");
                } finally {
                    await ws.close();
                }
                assert.ok(turn.messages.some(m => m.role === "tool" && m.parts[0].name === "terminal"));
            }
        }
        const finished = await runs();
        assert.equal(finished.length, 1);
        assert.equal(finished[0].runId, turn.runId);
        assert.equal(finished[0].status, phase === "effect" ? "failed" : "completed");
    });
}
