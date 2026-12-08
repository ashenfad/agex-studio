import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "./fake-locks.js";
import { withAttachments } from "./notes.js";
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

/** A promise and what settles it. */
function later() {
    /** @type {(value?: unknown) => void} */
    let settle = () => {};
    const promise = new Promise((resolve) => (settle = resolve));
    return { promise, settle };
}

/** @type {ChatSession[]} */
let open = [];
/** The Web Locks every tab of the origin shares, the same on any Node.
 *  @type {() => void} */
let uninstall = () => {};

beforeEach(() => {
    uninstall = installLocks(new FakeLocks());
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
    uninstall();
});

/** Session s1 on `store`, opened. @param {Store} store */
async function openOn(store) {
    const session = new ChatSession("s1", { current: null, opened: () => undefined });
    await session.open(await store.open("s1"));
    open.push(session);
    return session;
}

/** A turn that waits in its model request until `release` settles: the
 *  turn, once it has started, wrapped so awaiting this doesn't wait for
 *  it to end. */
async function holdTurn(/** @type {ChatSession} */ session, /** @type {Promise<unknown>} */ release) {
    const asked = later();
    respond = async () => {
        asked.settle();
        await release;
        return step({ text: "Done." });
    };
    const turn = session.say("go");
    await asked.promise;
    return { turn };
}

describe("a message sent while a turn runs", () => {
    it("waits queued until taken back, and is gone once taken", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        const go = later();
        const { turn } = await holdTurn(session, go.promise);
        await session.say("make it blue");
        expect(session.queued.map((q) => q.text)).toEqual(["make it blue"]);
        const id = /** @type {string} */ (session.queued[0]?.id);
        expect(await session.withdraw(id)).toBe(true);
        expect(session.queued).toEqual([]);
        expect(await store.inbox("s1").pending()).toEqual([]);
        expect(await session.withdraw(id)).toBe(false);
        go.settle();
        await turn;
    });

    it("shows queued when another tab queued it", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        const go = later();
        const { turn } = await holdTurn(session, go.promise);
        await store.inbox("s1").put("from the other tab", { id: "q.0123456789ab.1" });
        await session.syncJobs();
        expect(session.queued.map((q) => q.text)).toEqual(["from the other tab"]);
        go.settle();
        await turn;
    });
});

describe("a session open and idle in this tab", () => {
    it("shows a message another tab queued as it lands", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        await store.inbox("s1").put("from the other tab", { id: `q.${"0".repeat(12)}.1` });
        const deadline = Date.now() + 3000;
        while (session.queued.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
        expect(session.queued.map((q) => q.text)).toEqual(["from the other tab"]);
        expect(session.runs).toEqual([]);
    });
});

describe("a message a closed page left queued", () => {
    it("comes back to the composer as the session opens, words, files and all", async () => {
        const store = await Store.open(new Memory());
        const inbox = store.inbox("s1");
        await inbox.put(withAttachments("chart these", ["/workspace/uploads/a.csv"]), { id: "q.deadbeef0000.1" });
        await inbox.put("and make it blue", { id: "q.deadbeef0000.2" });
        const session = await openOn(store);
        expect(session.draft).toBe("chart these\n\nand make it blue");
        expect(session.attached).toEqual(["/workspace/uploads/a.csv"]);
        expect(session.queued).toEqual([]);
        expect(await inbox.pending()).toEqual([]);
    });

    it("is left alone while the page that queued it is open", async () => {
        const store = await Store.open(new Memory());
        const inbox = store.inbox("s1");
        const held = later();
        const letGo = later();
        void navigator.locks.request("agex-studio:page:feedface0000", async () => {
            held.settle();
            await letGo.promise;
        });
        await held.promise;
        try {
            await inbox.put("for the turn running there", { id: "q.feedface0000.1" });
            const session = await openOn(store);
            expect(session.draft).toBe("");
            expect(session.queued.map((q) => q.text)).toEqual(["for the turn running there"]);
            expect((await inbox.pending()).map((n) => n.text)).toEqual(["for the turn running there"]);
        } finally {
            letGo.settle();
        }
    });
});

/** Hold Web Lock `name`, as another tab would, until the function
 *  returned lets it go. @param {string} name */
async function holdLock(name) {
    const held = later();
    const letGo = later();
    void navigator.locks.request(name, async () => {
        held.settle();
        await letGo.promise;
    });
    await held.promise;
    return () => letGo.settle();
}

/** Wait until `check` says so. @param {() => Promise<boolean> | boolean} check */
async function until(check, ms = 5000) {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error("timed out waiting");
        await new Promise((r) => setTimeout(r, 20));
    }
}

describe("while another tab's turn runs on the session", () => {
    it("a message sent here is queued for that turn, and none starts here", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        let asked = 0;
        respond = () => {
            asked += 1;
            return step({ text: "Done." });
        };
        const letGo = await holdLock("agex-studio:turn:s1");
        try {
            await session.say("make it blue");
            expect(session.busy).toBe(false);
            expect(session.queued.map((q) => q.text)).toEqual(["make it blue"]);
            // the other tab's turn reads it: it's no longer queued here
            const inbox = store.inbox("s1");
            const [attempt, notes] = await inbox.claim();
            expect(notes.map((n) => n.text)).toEqual(["make it blue"]);
            await inbox.settle({ attempt });
            await until(() => session.queued.length === 0);
        } finally {
            letGo();
        }
        await new Promise((r) => setTimeout(r, 1500));
        expect(asked).toBe(0);
        expect(session.runs).toEqual([]);
    });

    it("a message that turn never read opens a turn here once it ends, as the turn's message", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        let asked = 0;
        respond = () => {
            asked += 1;
            return step({ text: "Blue it is." });
        };
        const letGo = await holdLock("agex-studio:turn:s1");
        try {
            await session.say("make it blue");
            await new Promise((r) => setTimeout(r, 300));
            expect(asked).toBe(0);
        } finally {
            letGo();
        }
        await until(() => session.runs.length === 1 && !session.busy);
        expect(session.runs[0]?.messages[0]?.parts.map((p) => (p.kind === "text" ? p.text : p.kind))).toEqual(["make it blue"]);
        expect(session.queued).toEqual([]);
        expect(await store.inbox("s1").pending()).toEqual([]);
    });

    it("a fold here is refused, saying why", async () => {
        const store = await Store.open(new Memory());
        const session = await openOn(store);
        respond = () => step({ text: "Done." });
        await session.say("go");
        const letGo = await holdLock("agex-studio:turn:s1");
        try {
            await session.foldNow();
            expect(session.error).toMatch(/another tab/);
            expect(session.folding).toBe(false);
        } finally {
            letGo();
        }
    });
});
