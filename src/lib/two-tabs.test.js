/**
 * Two tabs on one store: each with its own copy of the studio's modules
 * (its own page), its own store on one shared KV, and the Web Locks of
 * one origin. A tab sees the other's calls and delegates through the
 * session's shared call table, and leaves what the other runs alone.
 */
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "./fake-locks.js";

/** @typedef {readonly (readonly [string, string])[]} Sent */
/** @typedef {import("./session.svelte.js").ChatSession} ChatSession */

/** How the scripted model answers each request, in either tab, the
 *  sessions' and their delegates' alike. @type {(sent: Sent) => any} */
let respond = () => step({ text: "(unscripted)" });

vi.mock("./settings.js", async (importOriginal) => {
    const real = /** @type {any} */ (await importOriginal());
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("./scripted.js", async (importOriginal) => ({
    ...(await importOriginal()),
    scriptedNow: () => new ScriptedProvider((/** @type {Sent} */ sent) => respond(sent)),
}));

/** @param {Record<string, unknown>} o */
function step(o) {
    return { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...o };
}

/** Whether a request is a delegate's: its brief opens its conversation. @param {Sent} sent */
const isDelegate = (sent) => sent.some(([role, text]) => role === "user" && text.includes("you are a delegate of"));

const ASK = step({ tool_calls: [{ name: "sessions", args: { action: "ask", task: "look around", name: "scout" } }] });

/** A promise and what settles it. */
function later() {
    /** @type {(value?: unknown) => void} */
    let settle = () => {};
    const promise = new Promise((resolve) => (settle = resolve));
    return { promise, settle };
}

/** Wait until `check` says so, reading again every few milliseconds.
 *  @param {() => Promise<boolean> | boolean} check */
async function until(check, ms = 8000) {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) throw new Error("timed out waiting");
        await new Promise((r) => setTimeout(r, 20));
    }
}

/** @type {FakeLocks} */
let locks;
/** @type {() => void} */
let uninstall = () => {};
/** @type {ChatSession[]} */
let open = [];
/** What a test leaves running, settled before the sessions close. @type {(() => void)[]} */
let finish = [];

beforeEach(() => {
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
    locks = new FakeLocks();
    uninstall = installLocks(locks);
});

afterEach(async () => {
    for (const settle of finish) settle();
    finish = [];
    for (const session of open) await session.close();
    open = [];
    respond = () => step({ text: "(unscripted)" });
    uninstall();
});

/**
 * A tab: the studio's modules loaded afresh (a page of its own, with
 * its own page lock), and a store of its own on `kv`.
 *
 * @param {Memory} kv
 */
async function tab(kv) {
    vi.resetModules();
    const { ChatSession } = await import("./session.svelte.js");
    const store = await Store.open(kv);
    return {
        store,
        /** Session `name`, opened in this tab. @param {string} name */
        async open(name) {
            const session = new ChatSession(name, { current: null, opened: () => undefined });
            await session.open(await store.open(name));
            open.push(session);
            return session;
        },
    };
}

/** @param {ChatSession} session */
async function jobs(session) {
    await session.syncJobs();
    return session.jobs.map((j) => [j.name, j.status]);
}

/**
 * In tab `a`, a turn that asks a scout and ends, the scout left running
 * until `go` settles; then it answers "Found three facts.".
 *
 * @param {ChatSession} a
 */
async function askScout(a) {
    const go = later();
    finish.push(() => go.settle());
    let asks = 0;
    respond = async (sent) => {
        if (isDelegate(sent)) {
            await go.promise;
            return step({ text: "Found three facts." });
        }
        asks += 1;
        return asks === 1 ? ASK : step({ text: "Asked a scout." });
    };
    await a.say("go");
    return go;
}

describe("a delegate another tab runs", () => {
    it("is listed here as running, then as answered", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const go = await askScout(a);
        const b = await (await tab(kv)).open("s1");

        expect(await jobs(b)).toEqual([["s1.scout", "running"]]);
        go.settle();
        await until(async () => (await jobs(b))[0]?.[1] === "answered");
    });

    it("runs on when this tab closes the session", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const go = await askScout(a);
        const b = await (await tab(kv)).open("s1");
        expect(await jobs(b)).toEqual([["s1.scout", "running"]]);

        await b.close();
        open = open.filter((s) => s !== b);
        expect(await jobs(a)).toEqual([["s1.scout", "running"]]);
        go.settle();
        await until(async () => (await jobs(a))[0]?.[1] === "answered");
    });

    it("is lost once its tab's page is gone", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        await askScout(a);
        const b = await (await tab(kv)).open("s1");
        const row = (await b.ws?.calls?.calls())?.find((r) => r.child === "s1.scout");
        expect(row?.state).toBe("running");

        // the tab closes: its locks go, the runs it held with them
        locks.drop((name) => name === `agex-ts/owner/${row?.owner}`);
        await until(async () => (await jobs(b))[0]?.[1] === "lost");
    });

    it("whose answer lands wakes one tab, not both", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const go = await askScout(a);
        const b = await (await tab(kv)).open("s1");
        // the person speaks in each tab, so both wake on what lands
        await b.say("hello from the second tab");
        let woken = 0;
        const asked = respond;
        respond = (sent) => {
            if (!isDelegate(sent) && sent.some(([, text]) => text.includes("Found three facts."))) woken += 1;
            return asked(sent);
        };

        go.settle();
        await until(() => woken === 1);
        await until(async () => !a.busy && !b.busy && (await a.ws?.inbox().pending())?.length === 0);
        await new Promise((r) => setTimeout(r, 1500));
        expect(woken).toBe(1);
        // as a third tab reads the session: the ask, the second tab's
        // hello, and the one woken turn
        const c = await (await tab(kv)).open("s1");
        expect(c.runs).toHaveLength(3);
    });
});

/** What each turn of `session` was opened with: its first message's text. @param {ChatSession} session */
const openedWith = (session) => session.runs.map((run) => run.messages[0]?.parts.map((p) => (p.kind === "text" ? p.text : p.kind)).join(""));

describe("a turn another tab ran", () => {
    it("is where a turn here goes on from, its message in the model's view", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const b = await (await tab(kv)).open("s1");
        /** @type {Sent} */
        let seen = [];
        respond = (sent) => {
            seen = sent;
            return step({ text: "Done." });
        };
        await a.say("make it blue");
        await b.say("now make it green");

        expect(seen.map(([, text]) => text)).toContain("make it blue");
        expect(openedWith(b)).toEqual(["make it blue", "now make it green"]);
        await a.say("and red");
        expect(seen.map(([, text]) => text)).toContain("now make it green");
        const c = await (await tab(kv)).open("s1");
        expect(openedWith(c)).toEqual(["make it blue", "now make it green", "and red"]);
        expect(c.ws?.uncommitted).toBe(false);
    });

    it("that a turn here fails to catch up with leaves the session free, in both tabs", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const b = await (await tab(kv)).open("s1");
        respond = () => step({ text: "Done." });
        await a.say("make it blue");
        const ws = /** @type {import("@agex-ts/world").Workspace} */ (b.ws);
        const refresh = ws.refresh;
        ws.refresh = async () => {
            throw new Error("the store went away");
        };

        await expect(b.say("now make it green")).rejects.toThrow("the store went away");
        expect(b.error).toContain("the store went away");
        ws.refresh = refresh;
        await a.say("and red");
        await b.say("now make it green");
        const c = await (await tab(kv)).open("s1");
        expect(openedWith(c)).toEqual(["make it blue", "and red", "now make it green"]);
    });

    it("shows in a tab idle on the session", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const b = await (await tab(kv)).open("s1");
        respond = () => step({ text: "Done." });
        await a.say("make it blue");

        await until(async () => {
            await b.syncJobs();
            return openedWith(b).length === 1;
        });
        expect(openedWith(b)).toEqual(["make it blue"]);
    });
});

describe("a call another tab runs in the background", () => {
    it("is listed here, and stopped from here", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const b = await (await tab(kv)).open("s1");
        const table = /** @type {import("@agex-ts/world").CallTable} */ (a.ws?.calls);
        const live = await table.start("test_app", "click #go");
        await live.markDetached();

        await b.syncJobs();
        expect(b.background.map((c) => [c.id, c.tool])).toEqual([[live.id, "test_app"]]);
        await b.stopCall(live.id);
        await until(() => live.signal.aborted);
        await live.finish("killed", { detached: true });
        await until(async () => {
            await b.syncJobs();
            return b.background.length === 0;
        });
    });
});

describe("a sync of a session another tab runs a turn on", () => {
    it("is refused until that turn ends, open here or not", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const second = await tab(kv);
        const b = await second.open("s1");
        const release = later();
        const asked = later();
        respond = async () => {
            asked.settle();
            await release.promise;
            return step({ text: "Done." });
        };
        const turn = a.say("go");
        await asked.promise;

        const { SessionBusy, withoutTurns } = await import("./gate.js");
        let synced = 0;
        const sync = async () => {
            synced += 1;
        };
        await expect(b.hold(sync)).rejects.toBeInstanceOf(SessionBusy);
        await expect(withoutTurns("s1", sync)).rejects.toBeInstanceOf(SessionBusy);
        expect(synced).toBe(0);

        release.settle();
        await turn;
        await b.hold(sync);
        await withoutTurns("s1", sync);
        expect(synced).toBe(2);
    });
});
