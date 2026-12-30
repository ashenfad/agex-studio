import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, onTestFinished, vi } from "vitest";
import { HubClock } from "./clock.mjs";

const due = Date.parse("2026-01-01T00:00:00Z");
const once = "@at 2026-01-01T00:00:00Z";

async function write(ws, command, { name = "task", when = once, options = "" } = {}) {
    await ws.files.write(`cron/${name}.cron`, `# home=${ws.session} since=2025-01-01T00:00Z ${options}\n${when} ${command}\n`);
    return (await ws.store.schedules(ws.session, { root: ws.root })).specs.get(name);
}

async function setup({ commands, kv = new Memory(), ...options } = {}) {
    const store = await Store.open(kv);
    const workspaces = [];
    async function open(name) {
        const ws = await store.open(name, { profile: { commands } });
        workspaces.push(ws);
        return ws;
    }
    const ws = await open("main");
    const onWake = vi.fn();
    const clock = new HubClock({
        workspaces: async () => workspaces,
        interval: 0, now: () => due, hold: () => null, onWake, ...options,
    });
    onTestFinished(async () => {
        await clock.close();
        for (const ws of workspaces) await ws.close();
    });
    return { kv, ws, open, clock, onWake };
}

it("polls immediately and periodically without stacking scans or closing mid-scan", async () => {
    vi.useFakeTimers();
    const blocked = Promise.withResolvers();
    const afterTick = vi.fn(() => blocked.promise);
    const clock = new HubClock({ workspaces: async () => [], interval: 1000, afterTick });
    try {
        clock.start();
        clock.start();
        await vi.advanceTimersByTimeAsync(500);
        expect(afterTick).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(5500);
        blocked.resolve();
        await vi.advanceTimersByTimeAsync(1000);
        expect(afterTick).toHaveBeenCalledTimes(2);
        const end = Promise.withResolvers();
        afterTick.mockReturnValueOnce(end.promise);
        await vi.advanceTimersByTimeAsync(1000);
        const done = vi.fn();
        const closing = clock.close().then(done);
        await vi.advanceTimersByTimeAsync(5000);
        expect(done).not.toHaveBeenCalled();
        end.resolve();
        await closing;
        await vi.advanceTimersByTimeAsync(5000);
        expect(afterTick).toHaveBeenCalledTimes(3);
        await expect(clock.tick()).rejects.toThrow("closed");
        expect(() => clock.start()).toThrow("closed");
    } finally {
        blocked.resolve();
        vi.useRealTimers();
    }
});

it("catches up across restart, dispatches once and discovers new sessions", async () => {
    const first = await setup({ now: () => due - 10_000 });
    await write(first.ws, "ws-wake overdue", { when: "@hourly" });
    expect(await first.clock.tick()).toEqual([]);
    await first.clock.close();
    await first.ws.close();
    const onRan = vi.fn();
    const { ws, clock, onWake, open } = await setup({ kv: first.kv, now: () => due + 10_000, onRan });
    const fires = (await Promise.all([clock.tick(), clock.tick()])).flat();
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({ due: due / 1000, session: "main" });
    expect(await fires[0].result).toMatchObject({ state: "ok", wake: true });
    expect(await ws.inbox().pending()).toMatchObject([{ text: "overdue", hold: true }]);
    expect(onWake.mock.calls).toEqual([["main"]]);
    await write(await open("second"), "echo quiet");
    const [next] = await clock.tick();
    expect(next.session).toBe("second");
    expect(await next.result).toMatchObject({ state: "ok", wake: false });
    await vi.waitFor(() => expect(onRan).toHaveBeenCalledTimes(2));
    expect(onWake).toHaveBeenCalledOnce();
});

it("holds a due one-shot until release, then dispatches through the same hook as manual runs", async () => {
    let paused = true;
    let time = due;
    const scheduledRunner = vi.fn(() => null);
    const { ws, clock } = await setup({
        scheduledRunner, now: () => time,
        hold: () => paused ? "Paused" : null,
    });
    await write(ws, "echo ready", { options: "late=1m" });
    const [held] = await clock.tick();
    expect(await held.result).toMatchObject({ state: "skipped" });
    expect(scheduledRunner).not.toHaveBeenCalled();
    paused = false;
    time += 10_000;
    const [released] = await clock.tick();
    expect(await released.result).toMatchObject({ state: "ok", outputTail: "ready" });
    expect(await clock.tick()).toEqual([]);
    expect(scheduledRunner).toHaveBeenCalledOnce();
});

it("distinguishes a file pause from a Hub hold and guards manual admission by revision", async () => {
    let time = due;
    let reads = 0;
    const scheduledRunner = vi.fn(() => null);
    const { ws, clock, onWake } = await setup({
        scheduledRunner,
        now: () => time,
        hold: () => ++reads === 2 ? "Hub paused" : null,
    });
    const old = await write(ws, "ws-wake old");
    const paused = await write(ws, "ws-wake new", { options: "paused=true" });
    const [fire] = await clock.tick();
    expect(await fire.result).toMatchObject({ state: "skipped" });
    expect(await clock.runNow(ws, old)).toMatchObject({ state: "skipped", error: expect.stringContaining("changed") });
    time += 1000;
    expect(await clock.runNow(ws, paused)).toMatchObject({ state: "skipped", error: "Hub paused" });
    expect(scheduledRunner).not.toHaveBeenCalled();
    expect(onWake).not.toHaveBeenCalled();
    time += 1000;
    expect(await clock.runNow(ws, paused)).toMatchObject({ state: "ok", wake: true });
    expect(scheduledRunner).toHaveBeenCalledWith(ws, expect.objectContaining({ revision: paused.revision }), expect.any(String));
    expect(onWake.mock.calls).toEqual([["main"]]);
    expect(await ws.inbox().pending()).toMatchObject([{ text: "new" }]);
});

it("stops an automatic fire by name and includes manual runs in the emergency stop", async () => {
    const release = Promise.withResolvers();
    const block = vi.fn(() => release.promise);
    const { ws, clock, open, onWake } = await setup({ commands: { block } });
    const second = await open("second");
    const spec = await write(ws, "block && ws-wake no");
    const manual = await write(second, "block && ws-wake no", { when: "@hourly" });
    const [fire] = await clock.tick();
    const request = clock.runNow(second, manual);
    const running = async home => {
        const table = home.store.calls(home.session);
        try { return (await table.calls()).find(row => row.fire); }
        finally { table.close(); }
    };
    try {
        await vi.waitFor(() => expect(block).toHaveBeenCalledTimes(2));
        await clock.cancel(ws, spec);
        expect((await running(ws)).killRequested).toBe(true);
        expect((await running(second)).killRequested).toBe(false);
        await clock.cancelAll();
        expect((await running(second)).killRequested).toBe(true);
    } finally {
        release.resolve();
    }
    expect(await fire.result).toMatchObject({ state: "killed" });
    expect(await request).toMatchObject({ state: "killed" });
    expect(onWake).not.toHaveBeenCalled();
});

it("drains manual work before shutdown and leaves the host workspace open", async () => {
    const release = Promise.withResolvers();
    const block = vi.fn(() => release.promise);
    const { ws, clock, onWake } = await setup({ commands: { block } });
    const spec = await write(ws, "block && ws-wake done");
    const result = clock.runNow(ws, spec);
    await vi.waitFor(() => expect(block).toHaveBeenCalledOnce());
    const done = vi.fn();
    const closing = clock.close().then(done);
    try {
        await expect(clock.runNow(ws, spec)).rejects.toThrow("closed");
        expect(done).not.toHaveBeenCalled();
    } finally {
        release.resolve();
    }
    await closing;
    expect(await result).toMatchObject({ state: "ok", wake: true });
    expect(ws.closed).toBe(false);
    expect(onWake).not.toHaveBeenCalled();
    expect(await ws.inbox().pending()).toMatchObject([{ text: "done" }]);
});
