import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { withAttachments } from "../notes.js";
import { ChatSession } from "../session.svelte.js";
import { turnCommands } from "./commands.js";

vi.mock("../settings.js", async (importOriginal) => {
    const real = await importOriginal();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (importOriginal) => ({
    ...(await importOriginal()),
    scriptedNow: () => new ScriptedProvider(respond),
}));

const respond = vi.fn();
let session;
let commands;
let uninstall;

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: (k) => items.delete(k),
    });
    session = new ChatSession("s1", { current: null, opened: () => undefined });
    const store = await Store.open(new Memory());
    await session.open(await store.open("s1"));
    commands = turnCommands((name) => name === session.name ? session : undefined);
});

afterEach(async () => {
    if (session.busy) session.cancel();
    await session.settled();
    await session.close();
    respond.mockReset();
    vi.unstubAllGlobals();
    uninstall();
});

describe("local Hub turn commands", () => {
    it("admits identical prompts separately and stops the running turn before an answer", async () => {
        const asked = Promise.withResolvers();
        respond.mockImplementationOnce(() => {
            asked.resolve();
            return new Promise(() => {});
        });
        expect(await commands.send("s1", "wait")).toEqual({ type: "started" });
        await asked.promise;
        const note = await commands.send("s1", "wait");
        expect(note).toEqual({ type: "queued", id: session.queued[0].id });
        expect(await session.withdraw(note.id)).toBe(true);
        expect(session.busy).toBe(true);
        await commands.stop("s1");
        await session.settled();
        expect(session.runs).toMatchObject([{ status: "cancelled" }]);
    });

    it("leaves the composer able to recover attachments on a rejected inbox write", async () => {
        respond.mockImplementationOnce(() => new Promise(() => {}));
        await commands.send("s1", "wait");
        vi.spyOn(session.inbox, "put").mockRejectedValueOnce(new Error("offline"));
        const message = withAttachments("chart this", ["/workspace/data.csv"]);
        expect(await commands.send("s1", message)).toEqual({
            type: "not-sent", message: "your message wasn't sent: offline",
        });
        expect(session.pending).toEqual([]);
        expect(session.queued).toEqual([]);
        session.unsend(message);
        expect(session.draft).toBe("chart this");
        expect(session.attached).toEqual(["/workspace/data.csv"]);
    });

    it("reports a failure of uncertain admission without suggesting a retry", async () => {
        vi.spyOn(session, "say").mockRejectedValueOnce(new Error("unexpected"));
        expect(await commands.send("s1", "hello")).toEqual({ type: "error", message: "unexpected" });
    });

    it("refuses missing and read-only sessions for both commands", async () => {
        const child = new ChatSession("s1.child", session.studio);
        const hub = turnCommands((name) => name === child.name ? child : undefined);
        for (const name of ["missing", child.name]) {
            const refusal = await hub.send(name, "hello");
            expect(refusal.type).toBe("not-sent");
            await expect(hub.stop(name)).rejects.toThrow(refusal.message);
        }
    });
});
