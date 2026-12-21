// node headless/schedule-recovery/check.mjs
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fireId, scheduleStatuses } from "@agex-ts/world";
import { HubClock } from "../clock.mjs";
import { openHubStore } from "../store.mjs";

const when = "2026-01-01T00:00:00Z";
const due = Date.parse(when);
const id = fireId("send", due / 1000);

async function crash(directory, receipt) {
    const child = fork(new URL("./child.mjs", import.meta.url), [directory, receipt, when]);
    const exit = once(child, "exit");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    try {
        const [fire] = await Promise.race([
            once(child, "message"),
            exit.then(([code, signal]) => { throw new Error("Hub exited before the write: " + (signal ?? code)); }),
        ]);
        assert.equal(fire, "home/" + id);
        assert.ok(child.kill("SIGKILL"));
        assert.deepEqual(await exit, [null, "SIGKILL"]);
    } finally {
        clearTimeout(timer);
        if (!child.killed) child.kill("SIGKILL");
        await exit;
    }
}

async function reopen(directory, receipt) {
    const handle = await openHubStore(directory);
    let ws, clock;
    try {
        const report = async ({ args }) => { await appendFile(receipt, args[0] + "\n"); };
        ws = await handle.store.open("home", { profile: { commands: { report } } });
        clock = new HubClock({ workspaces: () => [ws], hold: () => null, interval: 0 });
        assert.deepEqual(await clock.tick(), []);
        assert.deepEqual(await clock.tick(), []);

        const status = (await scheduleStatuses(ws)).schedules.get("send");
        assert.equal(status.history.length, 1);
        assert.equal(status.last.id, id);
        assert.equal(status.last.state, "lost");
        assert.equal(status.last.commit, null);
        const notes = await ws.inbox().drainOpening();
        await ws.inbox().settle();
        return notes;
    } finally {
        await clock?.close();
        await ws?.close();
        handle.close();
    }
}

test("a scheduled external write survives process death without replay", { timeout: 45_000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), "hub-schedule-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const directory = join(root, "hub");
    const receipt = join(root, "receipt");
    await crash(directory, receipt);
    assert.equal(await readFile(receipt, "utf8"), `home/${id}\n`);

    // Advance both the lease and schedule clocks past the dead owner's
    // heartbeat while the one-shot is still inside its one-hour late window.
    t.mock.method(Date, "now", () => due + 120_000);
    const notes = await reopen(directory, receipt);
    assert.equal(notes.length, 1);
    assert.equal(notes[0].origin, "send");
    assert.match(notes[0].text, /Schedule send lost/);
    assert.deepEqual(await reopen(directory, receipt), []);
    assert.equal(await readFile(receipt, "utf8"), `home/${id}\n`);
});
