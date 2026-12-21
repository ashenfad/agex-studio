import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asks } from "../asks.svelte.js";
import { browserAsks } from "../browser-asks.svelte.js";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { Studio } from "../studio.svelte.js";
import { controlActions } from "./controls.js";

let store, studio, controls, uninstall;
vi.mock("../store.js", async (original) => ({ ...await original(), openStore: async () => store }));

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, value) => items.set(k, value),
        removeItem: (k) => items.delete(k),
    });
    store = await Store.open(new Memory());
    for (const name of ["one", "two", "one.child"]) await (await store.open(name)).close();
    studio = new Studio();
    controls = controlActions(studio);
    await studio.switchTo("one");
});

afterEach(async () => {
    for (const ask of Object.values(asks.asking)) ask.answer(false);
    for (const session of studio.openSessions()) await studio.retire(session);
    vi.unstubAllGlobals();
    uninstall();
});

describe("Hub approvals", () => {
    const step = { tab: 1, title: "private", url: "https://example.org/private?token=private", step: "Send invitation" };

    it("answers only the observed confirmation, even when the next one looks identical", async () => {
        const first = browserAsks.confirm("one", step);
        const [question] = await controls.approvals("one");
        expect(question).toEqual({ id: expect.any(String), kind: "confirm", step: step.step, origin: "https://example.org", hostOnly: false });
        expect(await controls.approvals("one")).toEqual([question]);
        await expect(controls.answer("one", question.id, "false")).rejects.toThrow("boolean");
        await studio.switchTo("two");
        const other = browserAsks.confirm("two", step);
        await expect(controls.answer("two", question.id, true)).rejects.toThrow("matching");
        await controls.answer("one", question.id, false);
        expect(await first).toBe(false);
        const next = browserAsks.confirm("one", step);
        await expect(controls.answer("one", question.id, true)).rejects.toThrow("matching");
        const [again] = await controls.approvals("one");
        expect(again.id).not.toBe(question.id);
        await controls.answer("one", again.id, true);
        expect(await next).toBe(true);
        expect(await controls.approvals("one")).toEqual([]);
        browserAsks.answer("two", false);
        expect(await other).toBe(false);
    });

    it.each(["key", "sites", "go-on", "handoff"])("keeps %s details and decisions on the host", async (kind) => {
        const waiting = asks.ask("one", kind, { value: "private", why: "private" });
        const [question] = await controls.approvals("one");
        expect(question).toEqual({ id: expect.any(String), kind, hostOnly: true });
        await expect(controls.answer("one", question.id, true)).rejects.toThrow("matching");
        asks.of("one", kind).answer(false);
        expect(await waiting).toBe(false);
    });
});

describe("Hub schedule controls", () => {
    async function install() {
        const result = await studio.opened("one").ws.terminal("ws-at --name check +1h 'echo private'");
        expect(result.exitCode, result.stderr).toBe(0);
        const snapshot = await controls.schedules("one");
        expect(JSON.parse(JSON.stringify(snapshot))).toStrictEqual(snapshot);
        return snapshot.schedules[0];
    }

    it("uses the host clock and reports detached status without command output", async () => {
        const row = await install();
        const act = (action) => controls.controlSchedule("one", row.name, row.revision, action);
        expect(row).toMatchObject({ name: "check", state: "active", home: "one" });
        await act("pause");
        expect((await controls.schedules("one")).schedules[0].state).toBe("held");
        await expect(act("run")).rejects.toThrow("Paused");
        await act("resume");
        expect(await act("run")).toEqual({ state: "ok", exit: 0 });
        const after = await controls.schedules("one");
        expect(after.schedules[0].last).toMatchObject({ state: "ok", exit: 0 });
        expect(JSON.stringify(after)).not.toContain("private");
        expect(row.last).toBeNull();
    });

    it("rejects grants, copied definitions and stale controls", async () => {
        const { revision, path } = await install();
        const act = (name, action) => controls.controlSchedule(name, "check", revision, action);
        await expect(act("one", "grant")).rejects.toThrow("Unsupported");
        await expect(act("one", "revoke")).rejects.toThrow("Unsupported");
        const ws = studio.opened("one").ws;
        await studio.switchTo("two");
        await studio.opened("two").ws.files.write(path, await ws.files.read(path));
        await studio.opened("two").ws.commit();
        expect((await controls.schedules("two")).schedules[0].revision).toBe(revision);
        await expect(act("two", "run")).rejects.toThrow("changed");
        await ws.terminal("ws-cron pause check");
        for (const action of ["pause", "resume", "run"]) await expect(act("one", action)).rejects.toThrow("changed");
    });

    it("never opens a missing session or controls a delegate", async () => {
        await expect(controls.approvals("missing")).rejects.toThrow("top-level");
        await studio.switchTo("one.child");
        await expect(controls.schedules("one.child")).rejects.toThrow("top-level");
        expect(await store.exists("missing")).toBe(false);
    });
});
