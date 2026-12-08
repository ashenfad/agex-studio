import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatSession } from "./session.svelte.js";

/** How the scripted model answers each request. @type {() => any} */
let respond = () => step({ text: "(unscripted)" });

vi.mock("./settings.js", async (importOriginal) => {
    const real = /** @type {any} */ (await importOriginal());
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("./scripted.js", async (importOriginal) => ({
    ...(await importOriginal()),
    scriptedNow: () => new ScriptedProvider(() => respond()),
}));

/** @param {Record<string, unknown>} o */
function step(o) {
    return { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...o };
}

/** @type {ChatSession[]} */
let open = [];

beforeEach(() => {
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
});

afterEach(async () => {
    for (const session of open) await session.close();
    open = [];
    respond = () => step({ text: "(unscripted)" });
});

/** The model's answers, one per request, the last repeated. @param {any[]} steps */
function script(steps) {
    let next = 0;
    respond = () => steps[Math.min(next++, steps.length - 1)];
}

describe("a turn's terminal call", () => {
    it("runs on a fork, and its change lands on the session", async () => {
        const store = await Store.open(new Memory());
        const ws = await store.open("s1");
        const session = new ChatSession("s1", { current: null, opened: () => undefined });
        await session.open(ws);
        open.push(session);
        script([
            step({ tool_calls: [{ name: "terminal", args: { command: "echo hi > /workspace/made.txt" } }] }),
            step({ text: "Done." }),
        ]);
        await session.say("make a file");
        expect(await ws.files.readText("/workspace/made.txt")).toBe("hi\n");
        const rows = (await ws.calls?.calls()) ?? [];
        const call = rows.find((row) => row.tool === "terminal");
        expect(call?.state).toBe("done");
        // only a forked call records the commit its change landed as; a
        // call that landed lets go of its scratch session
        expect(call?.commit).toMatch(/^[0-9a-f]{40}$/);
        expect(call?.fork).toBeNull();
    });
});
