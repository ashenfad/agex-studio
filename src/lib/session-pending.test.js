import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "./fake-locks.js";
import { withAttachments } from "./notes.js";
import { ChatSession, NotSent } from "./session.svelte.js";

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

/** Settles once `check` holds, or fails after a while. @param {() => boolean} check */
async function until(check) {
    const deadline = Date.now() + 3000;
    while (!check()) {
        if (Date.now() > deadline) throw new Error("timed out");
        await new Promise((r) => setTimeout(r, 5));
    }
}

/** @type {ChatSession[]} */
let open = [];
/** @type {() => void} */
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

/** @param {(name: string) => boolean} [beingDeleted] */
async function openSession(beingDeleted) {
    const store = await Store.open(new Memory());
    const session = new ChatSession("s1", { current: null, opened: () => undefined, beingDeleted });
    await session.open(await store.open("s1"));
    open.push(session);
    return session;
}

describe("a message sent while a sync holds the session", () => {
    it("shows at once, saying what it waits for, until its turn starts", async () => {
        const session = await openSession();
        const synced = later();
        const sync = session.hold(() => synced.promise);
        await until(() => session.holding === "sync");
        const asked = later();
        const go = later();
        respond = async () => {
            asked.settle();
            await go.promise;
            return step({ text: "Done." });
        };

        const turn = session.say("make it blue");
        expect(session.pending.map((p) => p.text)).toEqual(["make it blue"]);
        await new Promise((r) => setTimeout(r, 20));
        expect(session.busy).toBe(false);
        expect(session.pending.map((p) => p.text)).toEqual(["make it blue"]);
        expect(session.holding).toBe("sync");

        synced.settle();
        await sync;
        await asked.promise;
        // the live turn shows it now, in its place
        expect(session.prompt).toBe("make it blue");
        expect(session.pending).toEqual([]);
        expect(session.holding).toBe("turn");
        go.settle();
        await turn;
        expect(session.holding).toBe(null);
    });
});

describe("a message sent while a turn runs", () => {
    it("is pending until it is queued, then queued alone", async () => {
        const session = await openSession();
        const asked = later();
        const go = later();
        respond = async () => {
            asked.settle();
            await go.promise;
            return step({ text: "Done." });
        };
        const turn = session.say("go");
        await asked.promise;

        const note = session.say("and make it blue");
        expect(session.pending.map((p) => p.text)).toEqual(["and make it blue"]);
        await note;
        expect(session.pending).toEqual([]);
        expect(session.queued.map((q) => q.text)).toEqual(["and make it blue"]);
        go.settle();
        await turn;
    });

    it("that goes nowhere throws NotSent and leaves nothing pending", async () => {
        const session = await openSession();
        const asked = later();
        const go = later();
        respond = async () => {
            asked.settle();
            await go.promise;
            return step({ text: "Done." });
        };
        const turn = session.say("go");
        await asked.promise;
        const inbox = /** @type {import("@agex-ts/world").Inbox} */ (session.inbox);
        vi.spyOn(inbox, "put").mockRejectedValueOnce(new Error("the store is full"));

        const error = await session.say("and make it blue").catch((e) => e);
        expect(error).toBeInstanceOf(NotSent);
        expect(error.message).toMatch(/wasn't sent: .*the store is full/);
        expect(session.pending).toEqual([]);
        expect(session.queued).toEqual([]);
        go.settle();
        await turn;
    });
});

describe("a message that wasn't sent", () => {
    it("comes back to the composer, with the files it named, before what was written since", async () => {
        const session = await openSession();
        session.draft = "and then";
        session.unsend(withAttachments("chart these", ["/workspace/uploads/a.csv"]));
        expect(session.draft).toBe("chart these\n\nand then");
        expect(session.attached).toEqual(["/workspace/uploads/a.csv"]);
    });
});

describe("a message sent to a session being deleted", () => {
    it("isn't sent, and starts no turn", async () => {
        let asked = 0;
        respond = () => {
            asked += 1;
            return step({ text: "Done." });
        };
        const session = await openSession(() => true);
        await expect(session.say("make it blue")).rejects.toBeInstanceOf(NotSent);
        expect(session.pending).toEqual([]);
        expect(asked).toBe(0);
    });

    it("isn't sent when the delete began while a sync held the session", async () => {
        let asked = 0;
        respond = () => {
            asked += 1;
            return step({ text: "Done." });
        };
        let deleting = false;
        const session = await openSession(() => deleting);
        const synced = later();
        const sync = session.hold(() => synced.promise);
        await until(() => session.holding === "sync");
        const turn = session.say("make it blue");
        deleting = true;
        synced.settle();
        await sync;
        await expect(turn).rejects.toBeInstanceOf(NotSent);
        expect(session.pending).toEqual([]);
        expect(session.holding).toBe(null);
        expect(asked).toBe(0);
    });
});
