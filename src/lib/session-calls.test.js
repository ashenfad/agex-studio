import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSession } from "./session.svelte.js";
import { PLANE } from "./store.js";

beforeEach(() => {
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
});

/** Session s1, open on a fresh world. */
async function openSession() {
    const store = await Store.open(new Memory());
    const ws = await store.open("s1");
    const session = new ChatSession("s1", { current: null, opened: () => undefined });
    await session.open(ws);
    return { ws, session };
}

/** @param {string} id @param {string} said */
const record = (id, said) => ({ id, startedAt: 1, endedAt: 2, ended: "You hung up.", lines: [{ who: /** @type {const} */ ("you"), text: said }] });

describe("a session's calls", () => {
    it("are kept on its plane, committed, the latest found again", async () => {
        const { ws, session } = await openSession();
        expect(await session.lastCall()).toBeNull();
        const before = ws.head;
        await session.recordCall(record("call-1", "A clock."));
        expect(ws.head).not.toBe(before);
        await session.recordCall(record("call-2", "Make it blue."));
        expect(await session.lastCall()).toEqual(record("call-2", "Make it blue."));
        expect(await ws.plane(PLANE).get("calls/call-1")).toEqual(record("call-1", "A clock."));
    });
});
