import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, scheduleCommands } from "@agex-ts/world";
import { expect, it, onTestFinished, vi } from "vitest";
import { PortHost } from "../src/lib/hub/port-host.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { DurableRequestLedger } from "./ledger.mjs";
import { ScheduleHolds, scheduleControls } from "./schedule-controls.mjs";

async function fixture() {
    const directory = mkdtempSync(join(tmpdir(), "schedule-holds-"));
    const store = await Store.open(new Memory());
    const chats = {};
    const budget = { left: 4, capacity: 10, nextAt: 1234000 };
    const allowance = () => ({ status: () => budget });
    const clock = {
        runNow: vi.fn(async () => ({ state: "ok", exit: 0, output: "private" })),
        cancel: vi.fn(), cancelAll: vi.fn(),
    };
    let holds, ledger, host;
    const chat = name => chats[name];
    function restart() {
        host?.close();
        ledger?.close();
        holds?.close();
        holds = new ScheduleHolds(directory);
        ledger = new DurableRequestLedger(join(directory, "admissions.sqlite"));
        const controls = scheduleControls({ holds, chat, allowance, clock });
        host = new PortHost({
            hub: { openSession: async name => ({ name }), watch: () => () => {} },
            opened: chat, beingDeleted: () => false,
        }, { controls, ledger });
    }
    restart();
    onTestFinished(async () => {
        host.close();
        ledger.close();
        holds.close();
        for (const { ws } of Object.values(chats)) await ws.close();
        rmSync(directory, { recursive: true });
    });
    for (const name of ["one", "two"]) {
        const ws = await store.open(name, { profile: { commands: scheduleCommands({ timezone: "UTC" }) } });
        chats[name] = { ws };
        const result = await ws.terminal("ws-at --name check +1h 'echo private'");
        expect(result.exitCode, result.stderr).toBe(0);
    }
    async function connect(capabilities) {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1, capabilities);
        const remote = new RemoteHub();
        await remote.connect(port2);
        await remote.openSession("one");
        return remote;
    }
    return { get holds() { return holds; }, chat, clock, restart, connect, budget };
}

it("scopes Hub controls, checks types and redacts schedule commands and output", async () => {
    const test = await fixture();
    const limited = await test.connect(["sessions", "turns", "schedules"]);
    await expect(limited.pauseBackground("one", true)).rejects.toThrow("capability");
    const remote = await test.connect();
    await expect(remote.pauseBackground("one", "false")).rejects.toThrow("arguments");
    await expect(remote.pauseBackground("two", true)).rejects.toThrow("open the session");
    expect(test.holds.paused).toBe(false);
    const snapshot = await remote.schedules("one");
    expect(snapshot).toMatchObject({ globalPaused: false, budget: test.budget });
    expect(JSON.parse(JSON.stringify(snapshot))).toStrictEqual(snapshot);
    expect(JSON.stringify(snapshot)).not.toContain("private");
    const [row] = snapshot.schedules;
    expect(row).toMatchObject({ name: "check", paused: false, held: false });
    const run = client => client.controlSchedule("one", "check", row.revision, "run", "manual");
    const result = { state: "ok", exit: 0 };
    expect(await Promise.all([run(limited), run(remote)])).toEqual([result, result]);
    test.restart();
    expect(await run(await test.connect())).toEqual(result);
    expect(test.clock.runNow).toHaveBeenCalledOnce();
});

it("persists independent Hub and job holds before cancellation and never replays a stale request", async () => {
    const test = await fixture();
    const remote = await test.connect();
    const [job] = (await remote.schedules("one")).schedules;
    const act = (client, action) => client.controlSchedule("one", job.name, job.revision, action);
    test.clock.cancel.mockImplementationOnce(async (ws, spec) => {
        expect(test.holds.hold(ws.session, spec)).toMatch(/Paused/);
        throw new Error("cancellation failed");
    });
    await expect(act(remote, "pause")).rejects.toThrow("cancellation failed");
    await expect(act(remote, "run")).rejects.toThrow("Paused");
    expect(test.holds.hold("two", job)).toBeNull();
    test.clock.cancelAll.mockImplementationOnce(() => expect(test.holds.paused).toBe(true));
    await remote.pauseBackground("one", true, "pause-all");
    expect(test.holds.hold("two", job)).toMatch(/Background/);
    test.restart();
    const next = await test.connect();
    await next.openSession("two");
    expect(await next.schedules("one")).toMatchObject({ globalPaused: true, schedules: [{ held: true }] });
    const [other] = (await next.schedules("two")).schedules;
    expect(other).toMatchObject({ held: false, paused: false, state: "held" });
    await expect(next.controlSchedule("two", other.name, other.revision, "run")).rejects.toThrow("Background");
    await next.pauseBackground("two", false);
    await next.pauseBackground("one", true, "pause-all");
    await expect(next.pauseBackground("one", false, "pause-all")).rejects.toThrow("different payload");
    expect(test.clock.cancelAll).toHaveBeenCalledOnce();
    expect(test.holds.paused).toBe(false);
    await expect(act(next, "run")).rejects.toThrow("Paused");
    expect(test.clock.runNow).not.toHaveBeenCalled();
    await act(next, "resume");
    expect(test.holds.hold("one", job)).toBeNull();
});

it("keeps holds through edits, leaves file pauses alone and rejects copied or stale definitions", async () => {
    const test = await fixture();
    const remote = await test.connect();
    const [job] = (await remote.schedules("one")).schedules;
    const act = (name, action) => remote.controlSchedule(name, job.name, job.revision, action);
    await expect(act("one", "grant")).rejects.toThrow("Unsupported");
    const ws = test.chat("one").ws;
    const copy = test.chat("two").ws;
    await copy.files.write(job.path, await ws.files.read(job.path));
    await copy.commit();
    await remote.openSession("two");
    await expect(act("two", "run")).rejects.toThrow("changed");
    await act("one", "pause");
    expect((await ws.terminal("ws-cron pause check")).exitCode).toBe(0);
    for (const action of ["pause", "resume", "run"]) await expect(act("one", action)).rejects.toThrow("changed");
    const [current] = (await remote.schedules("one")).schedules;
    expect(current).toMatchObject({ held: true, paused: true });
    await remote.controlSchedule("one", "check", current.revision, "resume");
    expect(await remote.schedules("one")).toMatchObject({ schedules: [{ held: false, paused: true, state: "paused" }] });
    expect(test.clock.runNow).not.toHaveBeenCalled();
});

it("keeps how long mail waits, for the whole Hub, a day until the owner chooses", async () => {
    const test = await fixture();
    const remote = await test.connect();
    expect(await remote.mail()).toBe("daily");
    await remote.setMail("off");
    await expect(remote.setMail("weekly")).rejects.toThrow("mail setting");
    test.restart();
    expect(await (await test.connect()).mail()).toBe("off");
});
