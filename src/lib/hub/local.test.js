import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { lastWords } from "../notify.js";
import { openAnywhere } from "../retention.js";
import { statusOf } from "../status.js";
import { RequestLedger } from "./admission.js";
import { Spoke } from "./spoke.svelte.js";
import { Studio } from "../studio.svelte.js";

let store, studio, hub, uninstall;
vi.mock("../store.js", async (original) => ({ ...await original(), openStore: async () => store }));
vi.mock("../settings.js", async (original) => {
    const real = await original();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (original) => ({
    ...await original(),
    scriptedNow: () => new ScriptedProvider(respond),
}));

const respond = vi.fn();
function request() {
    const asked = Promise.withResolvers();
    const answer = Promise.withResolvers();
    respond.mockImplementationOnce(() => {
        asked.resolve();
        return answer.promise;
    });
    return {
        asked: asked.promise,
        reply: (step) => answer.resolve({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...step }),
    };
}

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    store = await Store.open(new Memory());
    for (const name of ["one", "two"]) {
        const ws = await store.open(name);
        ws.plane("studio").set("meta", { title: name, createdAt: 1, updatedAt: 1 });
        await ws.commit();
        await ws.close();
    }
    studio = new Studio();
    hub = studio.hub;
});

afterEach(async () => {
    for (const session of studio.openSessions()) session.cancel();
    await hub.shutdown();
    for (const session of studio.openSessions()) await studio.retire(session);
    respond.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    uninstall();
});

describe("LocalHub", () => {
    it("tracks identical concurrent sends by their own run and note IDs across retries", async () => {
        await hub.openSession("one");
        const chat = studio.opened("one");
        const model = request();
        const ledger = new RequestLedger();
        const send = (id) => ledger.run(id, ["send", "one", "same"], () => hub.sendTracked("one", "same"));
        const [started, queued, duplicate] = await Promise.all([send("a"), send("b"), send("a")]);
        await model.asked;
        expect(started).toEqual({ type: "started", runId: expect.any(String) });
        expect(duplicate).toEqual(started);
        expect(queued).toEqual({ type: "queued", id: chat.queued[0].id });
        expect(await chat.withdraw(queued.id)).toBe(true);
        model.reply({ text: "complete" });
        await chat.settled();
        expect(await send("a")).toEqual(started);
        expect(await send("b")).toEqual(queued);
        expect(await hub.getRuns("one")).toMatchObject([{ runId: started.runId }]);
        expect(respond).toHaveBeenCalledTimes(1);
    });

    it("keeps an ambiguous start failure if the stream ends before RunStarted", async () => {
        await hub.openSession("one");
        const say = vi.spyOn(studio.opened("one"), "say").mockImplementationOnce(async (_, admit) => admit(null));
        const ledger = new RequestLedger();
        const send = () => ledger.run("a", ["send", "one", "go"], () => hub.sendTracked("one", "go"));
        expect(await send()).toMatchObject({ type: "error" });
        expect(await send()).toMatchObject({ type: "error" });
        expect(say).toHaveBeenCalledTimes(1);
    });

    it("runs a complete turn with no observers, including a tool and its undo point", async () => {
        expect(await hub.listSessions()).toHaveLength(2);
        expect(studio.openSessions()).toEqual([]);
        await hub.openSession("one");
        const first = request();
        const second = request();
        expect(await hub.send("one", "make a file")).toEqual({ type: "started" });
        await first.asked;
        expect(await hub.send("one", "include a greeting")).toMatchObject({ type: "queued" });
        first.reply({ tool_calls: [{ name: "terminal", args: { command: "echo hi > /workspace/made.txt" } }] });
        await second.asked;
        second.reply({ text: "Made it." });
        const chat = studio.opened("one");
        await chat.settled();

        const runs = await hub.getRuns("one");
        expect(runs).toHaveLength(1);
        expect(lastWords(runs[0])).toBe("Made it.");
        expect(JSON.stringify(runs[0].messages)).toContain("include a greeting");
        expect(await chat.ws.files.readText("made.txt")).toBe("hi\n");
        expect(studio.current).toBeNull();
        await chat.undo(runs[0].runId);
        expect(await hub.getRuns("one")).toEqual([]);
        expect(await chat.ws.files.exists("made.txt")).toBe(false);
    });

    it("keeps the turn and retention lock across the last unsubscribe and a view switch", async () => {
        await hub.openSession("one");
        const chat = studio.opened("one");
        const model = request();
        const leave = hub.watch("one", () => {});
        await hub.send("one", "wait");
        await model.asked;
        leave();
        await studio.switchTo("two");
        expect(await openAnywhere([])).toContain("one");
        expect(chat.busy).toBe(true);
        await hub.openSession("one");
        expect(studio.opened("one")).toBe(chat);
        const updates = [];
        const detach = hub.watch("one", (u) => updates.push(u));
        expect(updates[0]).toMatchObject({ type: "snapshot", live: { prompt: "wait" } });
        await hub.stop("one");
        await chat.settled();
        expect(updates.at(-1)).toMatchObject({ type: "ended", status: "cancelled" });
        expect(chat.ws).not.toBeNull();
        detach();
        await hub.closeSession("one");
        expect(chat.ws).toBeNull();
        expect(await openAnywhere([])).not.toContain("one");
        expect(studio.current.name).toBe("two");
        expect(await hub.getRuns("one")).toMatchObject([{ status: "cancelled" }]);
        expect(await hub.send("one", "too early")).toMatchObject({ type: "not-sent" });
        expect(() => hub.watch("one", () => {})).toThrow("isn't open");
        await hub.openSession("one");
        expect(studio.opened("one")).not.toBe(chat);
    });

    it("drains an admitted turn through its last inbox read before closing the workspace", async () => {
        await hub.openSession("one");
        const chat = studio.opened("one");
        const model = request();
        const reading = Promise.withResolvers();
        const resume = Promise.withResolvers();
        hub.watch("one", (u) => {
            if (u.type !== "ended") return;
            vi.spyOn(chat.inbox, "pending").mockImplementationOnce(async () => {
                reading.resolve();
                await resume.promise;
                return [];
            });
        });
        await hub.send("one", "finish");
        await model.asked;
        const close = vi.spyOn(chat, "close");
        const done = hub.closeSession("one");
        expect(hub.closeSession("one")).toBe(done);
        await expect(hub.openSession("one")).rejects.toThrow("closing");
        expect(await hub.send("one", "later")).toMatchObject({ type: "not-sent" });
        model.reply({ text: "Done" });
        await reading.promise;
        expect(close).not.toHaveBeenCalled();
        resume.resolve();
        await done;
        expect(close).toHaveBeenCalledOnce();
        expect(lastWords((await hub.getRuns("one"))[0])).toBe("Done");
    });

    it("includes an opening session and a pending send in shutdown, and still lets the host stop", async () => {
        await hub.openSession("one");
        await studio.switchTo("one");
        const model = request();
        const send = hub.send("one", "wait");
        const opening = hub.openSession("two");
        const done = hub.shutdown();
        expect(hub.shutdown()).toBe(done);
        await expect(hub.listSessions()).rejects.toThrow("shut down");
        await expect(hub.openSession("one")).rejects.toThrow("shut down");
        await expect(hub.getRuns("one")).rejects.toThrow("shut down");
        expect(() => hub.watch("one", () => {})).toThrow("shut down");
        expect(await hub.send("one", "late")).toMatchObject({ type: "not-sent" });
        expect(await send).toEqual({ type: "started" });
        await opening;
        await model.asked;
        await hub.stop("one");
        await done;
        expect(studio.openSessions()).toEqual([]);
        expect(studio.current).toBeNull();
        expect(await openAnywhere([])).toEqual(new Set());
        expect(await store.sessions()).toEqual(["one", "two"]);
    });

    it("keeps drafts and activity with their own chat when the Spoke switches away and back", async () => {
        const open = vi.spyOn(hub, "openSession");
        await studio.switchTo("one");
        expect(open).toHaveBeenCalledWith("one");
        const first = studio.current;
        const chat = new Spoke(hub, "one");
        const leave = chat.watch();
        const model = request();
        await chat.send("hello");
        await model.asked;
        first.draft = "next thought";
        leave();
        await studio.switchTo("two");
        const other = studio.current;
        other.draft = "second draft";
        expect(statusOf(first)).toBe("working");
        expect(statusOf(other)).toBeNull();

        model.reply({ text: "Welcome" });
        await first.settled();
        expect(statusOf(first)).toBe("unseen");
        expect(statusOf(other)).toBeNull();
        expect(other.draft).toBe("second draft");
        await studio.switchTo("one");
        expect(studio.current).toBe(first);
        expect(first.draft).toBe("next thought");
        expect(statusOf(first)).toBeNull();
        const back = new Spoke(hub, "one");
        const detach = back.watch();
        await back.refresh();
        expect(back.busy).toBe(false);
        expect(lastWords(back.runs[0])).toBe("Welcome");
        detach();
    });

    it("does not let a slow selection replace a more recent one", async () => {
        const ready = Promise.withResolvers();
        const open = hub.openSession.bind(hub);
        vi.spyOn(hub, "openSession").mockImplementationOnce(async (name) => {
            await ready.promise;
            return open(name);
        });
        const slow = studio.switchTo("one");
        await studio.switchTo("two");
        ready.resolve();
        await expect(slow).rejects.toThrow("another session was selected");
        expect(studio.current.name).toBe("two");
    });

    it("leaves unrelated Studio sessions alone and retries failed opens", async () => {
        const other = await studio.ensureOpen("two");
        await expect(hub.openSession("missing")).rejects.toThrow("No such session");
        expect(await hub.send("two", "unopened")).toMatchObject({ type: "not-sent" });
        const ws = await store.open("missing");
        await ws.close();
        await hub.openSession("missing");
        await hub.shutdown();
        expect(studio.openSessions()).toEqual([other]);
    });
});
