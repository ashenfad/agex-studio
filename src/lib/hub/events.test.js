import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { script } from "../scripted.js";
import { ChatSession } from "../session.svelte.js";
import { turnEvents } from "./events.js";

vi.mock("../settings.js", async (importOriginal) => {
    const real = await importOriginal();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});

let session;
let uninstall;
const { watch } = turnEvents((name) => name === session.name ? session : undefined);

function reply(step) {
    script.push({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...step });
}

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const store = await Store.open(new Memory());
    session = new ChatSession("s1", { current: null, opened: () => undefined });
    await session.open(await store.open("s1"));
});

afterEach(async () => {
    await session.close();
    script.length = 0;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    uninstall();
});

describe("Hub turn observation", () => {
    it("attaches during delivery without missing or repeating the tool call, and isolates nested data", async () => {
        const late = [];
        const first = [];
        const command = "echo hello";
        let dispose;
        const leave = watch("s1", (update) => {
            first.push(update);
            if (update.event?.kind !== "ToolStarted") return;
            update.event.args.command = "changed";
            dispose = watch("s1", (next) => late.push(next));
        });
        const other = [];
        const detach = watch("s1", (update) => other.push(update));
        reply({ tool_calls: [{ name: "terminal", args: { command } }] });
        reply({ text: "Done" });
        await session.say("go");

        expect(first[0]).toEqual({ type: "snapshot", live: null });
        expect(first[1]).toEqual({ type: "started", prompt: "go" });
        expect(late[0]).toMatchObject({ type: "snapshot", live: { prompt: "go" } });
        const events = late[0].live.events;
        expect(events[0].kind).toBe("RunStarted");
        expect(events.at(-1)).toMatchObject({ kind: "ToolStarted", args: { command } });
        expect(late.slice(1).some((u) => u.event?.kind === "ToolStarted")).toBe(false);
        expect(late.some((u) => u.event?.kind === "ToolEnded")).toBe(true);
        expect(late.at(-1)).toMatchObject({ type: "ended", status: "completed", reply: "Done" });
        events.at(-1).args.command = "also changed";
        expect(other.find((u) => u.event?.kind === "ToolStarted").event.args.command).toBe(command);
        dispose();
        detach();
        leave();
    });

    it("clears the snapshot between turns and continues past failing and disposed observers", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const broken = vi.fn(() => { throw new Error("observer failed"); });
        const leave = watch("s1", broken);
        const ongoing = [];
        const detach = watch("s1", (u) => ongoing.push(u));
        reply({ text: "One" });
        await session.say("first");
        leave();
        const next = [];
        const dispose = watch("s1", (u) => next.push(u));
        expect(next).toEqual([{ type: "snapshot", live: null }]);
        const count = broken.mock.calls.length;
        expect(count).toBeGreaterThan(1);
        reply({ text: "Two" });
        await session.say("second");
        expect(broken).toHaveBeenCalledTimes(count);
        expect(ongoing.filter((u) => u.type === "ended").map((u) => u.reply)).toEqual(["One", "Two"]);
        expect(next.at(-1)).toMatchObject({ type: "ended", reply: "Two" });
        detach();
        dispose();
    });

    it("rejects an unavailable session or a read-only delegate view", () => {
        expect(() => watch("missing", vi.fn())).toThrow("isn't open");
        const delegate = turnEvents(() => ({ ws: {}, readonly: true }));
        expect(() => delegate.watch("s1.scout", vi.fn())).toThrow("delegate");
    });
});
