import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { noWorker, step } from "./check/scripted.mjs";
import { HistoryExpiry, historyDays } from "./expiry.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

it("reads how many days to keep, and refuses what isn't a number of them", () => {
    expect(["", undefined, " 30 ", "0", "0.5"].map(historyDays)).toEqual([7, 7, 30, 0, 0.5]);
    for (const bad of ["-1", "week", "Infinity"]) expect(() => historyDays(bad)).toThrow("HUB_HISTORY_DAYS");
});

describe("on its timer", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

    const TIMING = { first: 10, every: 1000, retry: 5, patience: 20 };
    function start(options = {}) {
        const expire = vi.fn(async () => 0);
        const expiry = new HistoryExpiry({ store: { expire }, days: 7, keep: () => ["home@abc"], idle: () => true, ...TIMING, ...options });
        expiry.start();
        return { expire, expiry };
    }

    it("runs a while after the start, then daily, with what to keep then", async () => {
        const { expire } = start();
        await vi.advanceTimersByTimeAsync(9);
        expect(expire).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(expire.mock.calls).toEqual([[{ olderThan: 7 * 24 * 3600, keep: ["home@abc"] }]]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(expire).toHaveBeenCalledTimes(2);
    });

    it("waits for the Hub to be idle, but not for ever", async () => {
        let idle = false;
        const waiting = start({ idle: () => idle });
        await vi.advanceTimersByTimeAsync(15);
        expect(waiting.expire).not.toHaveBeenCalled();
        idle = true;
        await vi.advanceTimersByTimeAsync(5);
        expect(waiting.expire).toHaveBeenCalledOnce();

        const never = start({ idle: () => false });
        await vi.advanceTimersByTimeAsync(29);
        expect(never.expire).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(never.expire).toHaveBeenCalledOnce();
    });

    it("tries again the next day after a failure", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const expire = vi.fn().mockRejectedValueOnce(new Error("disk")).mockResolvedValue(0);
        start({ store: { expire } });
        await vi.advanceTimersByTimeAsync(10);
        expect(warn).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1000);
        expect(expire).toHaveBeenCalledTimes(2);
    });

    it("never runs at 0 days, nor once closed, which waits for the one under way", async () => {
        const off = start({ days: 0 });
        const { promise, resolve } = Promise.withResolvers();
        const under = start({ store: { expire: () => promise } });
        await vi.advanceTimersByTimeAsync(10);
        let closed = false;
        const closing = under.expiry.close().then(() => { closed = true; });
        await vi.advanceTimersByTimeAsync(5000);
        expect(closed).toBe(false);
        resolve(3);
        await closing;
        expect(off.expire).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe("in a session", () => {
    async function open() {
        const root = mkdtempSync(join(tmpdir(), "hub-expiry-"));
        const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
        const store = await Store.open(new Memory());
        await (await store.open("home")).close();
        const background = { paused: () => false, allowance: () => ({ status: () => ({ left: 1 }), take: () => true, heard() {} }) };
        const replies = ["One.", "Two.", "Three."].map(text => step({ text }));
        const studio = await openSessions({ store, model: new ScriptedProvider(replies), runner: noWorker, ledger, background });
        onTestFinished(async () => {
            await studio.close();
            ledger.close();
            rmSync(root, { recursive: true, force: true });
        });
        await studio.hub.openSession("home");
        const chat = studio.opened("home");
        for (const text of ["First", "Second", "Third"]) {
            const ended = Promise.withResolvers();
            const leave = chat.watch(update => update.type === "ended" && (leave(), ended.resolve()));
            const id = crypto.randomUUID();
            await ledger.run(id, { method: "send", name: "home", args: [text] }, () => studio.hub.sendTracked("home", text, id));
            await ended.promise;
        }
        const runs = async () => (await chat.session.runs()).map(run => run.runId);
        return { store, studio, chat, runs, expire: () => store.expire({ olderThan: 0, minAge: 0, keep: studio.pointsAt() }) };
    }

    it("says a turn whose start is gone is too old to undo, and changes nothing", async () => {
        const { chat, runs, expire } = await open();
        const before = await runs();
        const head = chat.ws.head;
        expect(await expire()).toBeGreaterThan(0);
        await expect(chat.undo(before[0], async () => {})).rejects.toThrow("too old to undo");
        expect(await runs()).toEqual(before);
        expect(chat.ws.head).toBe(head);
    });

    it("keeps what a redo goes back to", async () => {
        const { studio, chat, runs, expire } = await open();
        const all = await runs();
        const head = await chat.undo(all[1], async () => {});
        expect(await runs()).toEqual(all.slice(0, 1));
        expect(studio.pointsAt()).toHaveLength(1);
        expect(await expire()).toBeGreaterThan(0);
        await chat.redo(head);
        expect(await runs()).toEqual(all);
        expect(studio.pointsAt()).toEqual([]);
    });

    it("keeps an old version its agent has mounted", async () => {
        const { store, chat, expire } = await open();
        const other = await store.open("other");
        await other.files.write("a.txt", "old");
        await chat.ws.files.attach(`other@${other.head}`, "peer");
        for (const text of ["newer", "newest", "now"]) await other.files.write("a.txt", text);
        await other.close();
        expect(await expire()).toBeGreaterThan(0);
        expect(await chat.ws.files.readText("peer/a.txt")).toBe("old");
    });
});
