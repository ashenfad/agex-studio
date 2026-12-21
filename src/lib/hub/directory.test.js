import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { ChatSession } from "../session.svelte.js";
import { Studio } from "../studio.svelte.js";
import { sessionDirectory } from "./directory.js";

let store;
vi.mock("../store.js", async (original) => ({ ...await original(), openStore: async () => store }));

let studio, directory, uninstall;
beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: (k) => items.delete(k),
    });
    store = await Store.open(new Memory());
    studio = new Studio();
    directory = sessionDirectory(studio);
});

afterEach(async () => {
    for (const session of studio.openSessions()) await session.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    uninstall();
});

async function seed(name, updatedAt = 1) {
    const ws = await store.open(name);
    ws.plane("studio").set("meta", { title: name, createdAt: 1, updatedAt });
    ws.plane("studio").set("source", { head: "local" });
    await ws.commit();
    await ws.close();
}

describe("the Hub session directory", () => {
    it("lists detached summaries in Studio order and opens without selecting or marking seen", async () => {
        await seed("first");
        await seed("second", 2);
        await seed("first.child", 3);
        await studio.switchTo("first");
        const seen = vi.spyOn(ChatSession.prototype, "seen");
        const rows = await directory.listSessions();
        expect(rows.map((r) => r.name)).toEqual(["second", "first"]);
        const summary = await directory.openSession("second");
        expect(summary).toEqual({ name: "second", title: "second", createdAt: 1, updatedAt: 2 });
        expect(rows[0]).toEqual(summary);
        rows[0].title = "changed";
        expect(studio.sessions[0].title).toBe("second");
        expect(summary.title).toBe("second");
        expect(studio.current.name).toBe("first");
        expect(localStorage.getItem("agex-studio-current")).toBe("first");
        expect(seen).not.toHaveBeenCalled();
        expect(studio.opened("second").ws.session).toBe("second");
        expect(studio.opened("second").ws.autocommit).toBe(true);
    });

    it("reads detached committed history without opening a chat", async () => {
        const ws = await store.open("calendar");
        const step = { kind: "model", text: "Friday", thinking: "", tool_calls: [], fail: "", input_tokens: 0 };
        await new Agent({ model: new ScriptedProvider([step]) }).session(ws).say("when?");
        await ws.close();
        const runs = await directory.getRuns("calendar");
        expect(studio.opened("calendar")).toBeUndefined();
        const copy = structuredClone(runs);
        runs[0].messages.at(-1).parts[0].text = "Monday";
        expect(copy[0].messages.at(-1).parts[0].text).toBe("Friday");
        expect(await directory.getRuns("calendar")).toEqual(copy);
    });

    it("waits for the same opening when two readers arrive together", async () => {
        await seed("calendar");
        const opened = vi.spyOn(ChatSession.prototype, "open");
        const rows = await Promise.all([directory.openSession("calendar"), directory.openSession("calendar")]);
        expect(rows[0]).toEqual(rows[1]);
        expect(opened).toHaveBeenCalledOnce();
    });

    it("drops a failed open so the next reader can retry", async () => {
        await seed("calendar");
        vi.spyOn(ChatSession.prototype, "open").mockRejectedValueOnce(new Error("unavailable"));
        await expect(directory.openSession("calendar")).rejects.toThrow("unavailable");
        expect(studio.opened("calendar")).toBeUndefined();
        expect((await directory.openSession("calendar")).name).toBe("calendar");
    });

    it("doesn't recreate a session another tab deletes as the worktree opens", async () => {
        await seed("calendar");
        const worktree = store.repo.worktree.bind(store.repo);
        vi.spyOn(store.repo, "worktree").mockImplementationOnce(async (name, options) => {
            await store.delete(name);
            return worktree(name, options);
        });
        await expect(directory.openSession("calendar")).rejects.toThrow();
        expect(await store.exists("calendar")).toBe(false);
        expect(studio.opened("calendar")).toBeUndefined();
    });

    it("rejects missing names, delegates and revision refs without creating branches", async () => {
        await seed("parent");
        await seed("parent.child");
        for (const name of ["missing", "parent.child", "parent@HEAD"]) {
            await expect(directory.openSession(name)).rejects.toThrow("No such session");
            await expect(directory.getRuns(name)).rejects.toThrow("No such session");
        }
        expect(await store.exists("missing")).toBe(false);
    });
});
