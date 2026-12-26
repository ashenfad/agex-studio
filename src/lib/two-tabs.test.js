/**
 * Two tabs on one store: each with its own copy of the studio's modules
 * (its own page), its own store on one shared KV, and the Web Locks of
 * one origin. A tab sees the other's calls and delegates through the
 * session's shared call table, and leaves what the other runs alone.
 */
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, scheduleCommands, scheduleStatuses } from "@agex-ts/world";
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

const ASK = step({ tool_calls: [{ name: "terminal", args: { command: "ws-sessions ask --name scout 'look around'" } }] });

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
    vi.useRealTimers();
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
        async open(name, profile = {}) {
            const session = new ChatSession(name, { current: null, opened: () => undefined });
            await session.open(await store.open(name, { profile }));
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

describe("another session's note", () => {
    it("wakes no tab once the person stopped the session in another, until they write", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1");
        const there = await tab(kv);
        const b = await there.open("s1");
        const inbox = there.store.inbox("s1");
        const leave = () => inbox.put("The app is down", { kind: "event", label: "session other" });
        respond = () => step({ text: "Done." });
        await a.say("hello");
        const asked = later();
        respond = () => {
            asked.settle();
            return new Promise(() => {});
        };
        const turn = b.say("hang");
        await asked.promise;
        b.cancel();
        await turn;
        respond = () => step({ text: "Looked." });
        await leave();
        expect(await a.wakeForPeer()).toBe("waiting");
        await new Promise((r) => setTimeout(r, 1500));
        expect(a.runs).toHaveLength(2);
        expect(a.runs.at(-1)?.status).toBe("cancelled");
        expect(b.runs).toHaveLength(2);

        await b.say("go on");
        await until(() => !a.busy && !b.busy);
        await leave();
        expect(["waking", "running"]).toContain(await a.wakeForPeer());
        await until(async () => (await inbox.pending()).length === 0 && !a.busy && !b.busy);
        inbox.close();
    }, 20000);
});

describe("a session's schedule clock", () => {
    beforeEach(() => {
        // Advance the browser tick without advancing storage leases or inbox waits.
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    });

    const profile = { commands: scheduleCommands() };

    /** A committed one-shot already due when the tab opens. */
    async function due(ws, command, name = "check") {
        const earlier = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 10000);
        try {
            const out = await ws.terminal(`ws-at --name ${name} +1s '${command}'`);
            expect(out.exitCode, out.stderr).toBe(0);
        } finally {
            earlier.mockRestore();
        }
    }

    async function schedule(chat, name = "check") {
        const { scheduleHold } = await import("./schedules.js");
        const snapshot = await scheduleStatuses(chat.ws, { hold: scheduleHold });
        return snapshot.schedules.get(name);
    }

    async function futureSchedule(chat, command) {
        const out = await chat.ws.terminal(`ws-at --name check +1h '${command}'`);
        expect(out.exitCode, out.stderr).toBe(0);
        return (await schedule(chat)).spec;
    }

    it("lets a schedule delegate without asking, but not a preview or its delegate", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        const spec = await futureSchedule(chat, "ws-sessions ask --name review --wait check");
        let calls = 0;
        respond = (sent) => {
            calls++;
            if (!isDelegate(sent)) throw new Error("unexpected parent turn");
            if (calls === 1) return step({ tool_calls: [{ name: "terminal", args: { command: "ws-sessions ask no" } }] });
            return step({ text: sent.at(-1)?.[1].includes("command not found") ? "No nested asks" : "Unexpected nested ask" });
        };
        expect((await chat.ws.terminal("ws-cron run check")).exitCode).toBe(127);
        expect(calls).toBe(0);
        const result = await chat.controlSchedule(spec, "run");
        expect(result.outputTail).toContain("No nested asks");
        expect(result.wake).toBe(false);
        expect(calls).toBe(2);
    });

    it("starts ten delegates from schedules, over every tab, until the person writes", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1", profile);
        const b = await (await tab(kv)).open("s1", profile);
        const spec = await futureSchedule(a, "ws-sessions ask --wait check");
        let calls = 0;
        respond = () => { calls++; return step({ text: "Checked" }); };
        for (let i = 0; i < 9; i++) expect(a.allowance.take()).toBe(true);
        expect((await b.readSchedules()).note).toMatch(/ 1 of 10 automatic starts left, one more /);
        expect((await a.controlSchedule(spec, "run")).state).toBe("ok");
        const refused = await b.controlSchedule(spec, "run");
        expect(refused.state).toBe("failed");
        expect(refused.outputTail).toContain("allowance exhausted");
        expect(calls).toBe(1);
        await b.say("hello");
        expect((await a.readSchedules()).note).not.toContain("automatic starts");
        await until(() => !b.busy);
        await vi.advanceTimersByTimeAsync(3000);
        expect((await a.controlSchedule(spec, "run")).state).toBe("ok");
    });

    it("keeps a scheduled quiet reason in a JSON file without a second wake", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        const spec = await futureSchedule(chat, "ws-sessions ask --wait --json --allow-nothing inspect | cat > report");
        respond = () => step({ text: "NOTHING\nNo anomalies." });
        const result = await chat.controlSchedule(spec, "run");
        expect(result.state).toBe("ok");
        expect(JSON.parse(await chat.ws.files.readText("report"))).toMatchObject({ status: "nothing", text: "No anomalies." });
        expect(await chat.inbox.pending()).toEqual([]);
    });

    it("stops a running delegate from another tab with a pause, without landing staged changes", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1", profile);
        const spec = await futureSchedule(a, "echo bad > staged && ws-sessions ask inspect");
        const b = await (await tab(kv)).open("s1", profile);
        const started = later();
        const go = later();
        finish.push(go.settle);
        respond = async () => {
            started.settle();
            await go.promise;
            return step({ text: "discard" });
        };
        const run = a.controlSchedule(spec, "run");
        await started.promise;
        await b.controlSchedule(spec, "pause");
        await vi.advanceTimersByTimeAsync(1000);
        go.settle();
        expect((await run).state).toBe("killed");
        expect(await a.ws.files.exists("staged")).toBe(false);
        expect(await a.inbox.pending()).toEqual([]);
        await expect(a.controlSchedule(spec, "run")).rejects.toThrow("Paused");
    });

    it("runs one automatic check and keeps a quiet reply out of the inbox", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        await due(chat.ws, "ws-sessions ask --allow-nothing --name scout check");
        let calls = 0;
        respond = () => {
            calls++;
            return step({ text: "NOTHING\nNo anomalies" });
        };
        await vi.advanceTimersByTimeAsync(3000);
        await until(async () => (await schedule(chat)).last?.state === "ok");
        expect(calls).toBe(1);
        expect((await chat.helper.result("scout")).status).toBe("nothing");
        expect(await chat.inbox.pending()).toEqual([]);
        expect(chat.runs).toHaveLength(0);
    });

    it("shows a hold and dispatches nothing without Web Locks", async () => {
        const restore = installLocks(undefined);
        try {
            const page = await tab(new Memory());
            const { profileFor } = await import("./profile.js");
            const chat = await page.open("s1", profileFor("s1"));
            await due(chat.ws, 'ws-wake "never"');
            await vi.advanceTimersByTimeAsync(6000);
            const held = await schedule(chat);
            expect(held.hold).toContain("need Web Locks");
            await expect(chat.controlSchedule(held.spec, "run")).rejects.toThrow("need Web Locks");
            expect((await chat.ws.terminal("ws-cron ls")).stdout).toContain("need Web Locks");
            expect(await chat.inbox.pending()).toEqual([]);
        } finally {
            restore();
        }
    });

    it("never treats an unreadable pause as permission to run", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        await due(chat.ws, 'ws-wake "never"');
        const { spec } = await schedule(chat);
        const blocked = vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("blocked"); });
        try {
            expect(chat.scheduleIssue).toContain("can’t read schedule pauses");
            await expect(chat.controlSchedule(spec, "run")).rejects.toThrow("can’t read schedule pauses");
            await vi.advanceTimersByTimeAsync(3000);
            expect(await chat.inbox.pending()).toEqual([]);
            expect((await schedule(chat)).state).toBe("held");
        } finally {
            blocked.mockRestore();
        }
    });

    it("runs a real manual occurrence, leaving the scheduled time intact", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        const spec = await futureSchedule(chat, 'echo ready > report.txt && echo saved && ws-wake "report ready"');
        expect(chat.scheduleIssue).toBeNull();
        const result = await chat.controlSchedule(spec, "run");
        expect(result.state).toBe("ok");
        expect(chat.files).toContain("report.txt");
        expect((await chat.inbox.pending()).map((note) => note.text)).toEqual(["report ready"]);
        const status = await schedule(chat);
        expect(status.nextDue).toBe(spec.at);
        expect(status.last).toMatchObject({ manual: true, state: "ok", outputTail: "saved" });
        expect(status.last.started).toBeGreaterThan(0);
        expect(status.last.finished).toBeGreaterThanOrEqual(status.last.started);
    });

    it("honors an active turn and reports a failed manual run through the inbox", async () => {
        const chat = await (await tab(new Memory())).open("s1", profile);
        const spec = await futureSchedule(chat, "echo oops >&2 && false");
        const go = later();
        finish.push(go.settle);
        respond = async () => {
            await go.promise;
            return step({ text: "Ready." });
        };
        const turn = chat.say("start");
        await until(() => chat.busy);
        await expect(chat.controlSchedule(spec, "run")).rejects.toThrow("a turn is running");
        expect((await schedule(chat)).last).toBeNull();
        go.settle();
        await turn;
        await chat.ws.terminal("ws-cron pause check");
        const paused = (await schedule(chat)).spec;
        expect(paused.paused).toBe(true);
        await chat.controlSchedule(paused, "pause");
        await chat.controlSchedule(paused, "resume");
        expect((await schedule(chat)).state).toBe("paused");
        const result = await chat.controlSchedule(paused, "run");
        expect(result).toMatchObject({ state: "failed", outputTail: "oops", wake: true });
        expect((await schedule(chat)).last.error).toContain("command exited");
    });

    it("shares a local pause with the clock and terminal across tabs and reloads, without editing the file", async () => {
        const kv = new Memory();
        const page = await tab(kv);
        const { profileFor } = await import("./profile.js");
        const a = await page.open("s1", profileFor("s1"));
        const b = await (await tab(kv)).open("s1", profile);
        await due(a.ws, 'ws-wake "after resume"');
        const { spec } = await schedule(b);
        const head = a.ws.head;
        await b.controlSchedule(spec, "pause");
        await b.close();
        open = [a];
        await vi.advanceTimersByTimeAsync(3000);
        const c = await (await tab(kv)).open("s1", profile);
        expect((await a.ws.terminal("ws-cron ls")).stdout).toContain("Paused in Studio");
        expect(await schedule(c)).toMatchObject({ state: "held", nextDue: null, spec: { paused: false } });
        await expect(c.controlSchedule(spec, "run")).rejects.toThrow("Paused in Studio");
        expect(await a.inbox.pending()).toEqual([]);
        expect(a.ws.head).toBe(head);
        await c.controlSchedule(spec, "resume");
        await vi.advanceTimersByTimeAsync(3000);
        await until(async () => (await a.inbox.pending()).length === 1);
        expect((await a.inbox.pending())[0].text).toBe("after resume");
    });

    it("lets another tab pause a slow manual run while the run owns the turn lock", async () => {
        const kv = new Memory();
        const go = later();
        finish.push(go.settle);
        const started = later();
        const slow = async () => {
            started.settle();
            await go.promise;
        };
        const a = await (await tab(kv)).open("s1", { commands: { ...profile.commands, slow } });
        const spec = await futureSchedule(a, 'slow && echo bad > refused.txt && ws-wake "bad"');
        const b = await (await tab(kv)).open("s1", profile);
        const run = a.controlSchedule(spec, "run");
        await started.promise;
        expect((await schedule(b)).running?.manual).toBe(true);
        await expect(b.controlSchedule(spec, "run")).rejects.toThrow("another tab");
        await b.controlSchedule(spec, "pause");
        await vi.advanceTimersByTimeAsync(1000);
        go.settle();
        expect((await run).state).toBe("killed");
        expect(await schedule(b)).toMatchObject({ state: "held", last: { state: "killed" } });
        expect(a.files).not.toContain("refused.txt");
        expect(await a.inbox.pending()).toEqual([]);
        expect((await locks.query()).held.some((l) => l.name === "agex-studio:turn:s1")).toBe(false);
    });

    it("refuses stale, copied, invalid and read-only definitions", async () => {
        const page = await tab(new Memory());
        const a = await page.open("s1", profile);
        const spec = await futureSchedule(a, "echo hello");
        const copy = await page.open("s2", profile);
        await copy.ws.files.write(spec.path, await a.ws.files.read(spec.path));
        await copy.ws.commit({ tool: "test" });
        const copied = await schedule(copy);
        expect(copied.state).toBe("not enabled here");
        await expect(copy.controlSchedule(copied.spec, "pause")).rejects.toThrow("changed");
        await expect(copy.controlSchedule(copied.spec, "run")).rejects.toThrow("changed");
        await a.ws.files.write(spec.path, "bad");
        await a.ws.commit({ tool: "test" });
        expect((await scheduleStatuses(a.ws)).errors.get("check").message).toBeTruthy();
        await expect(a.controlSchedule(spec, "run")).rejects.toThrow("changed");
        const child = await page.open("s1.scout", profile);
        expect(child.scheduleIssue).toContain("read-only");
        await expect(child.controlSchedule(spec, "run")).rejects.toThrow("read-only");
    });

    it("waits for the definition to be committed", async () => {
        const page = await tab(new Memory());
        const chat = await page.open("s1", profile);
        const dueAt = new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, "Z");
        await chat.ws.files.write("cron/wait.cron", `# home=s1 since=${dueAt} tz=UTC\n@at ${dueAt}  ws-wake "committed"\n`);
        await vi.advanceTimersByTimeAsync(3000);
        expect(await chat.inbox.pending()).toEqual([]);
        await chat.ws.commit({ tool: "test" });
        await vi.advanceTimersByTimeAsync(3000);
        await until(async () => (await chat.inbox.pending()).length === 1);
        expect((await chat.inbox.pending())[0].text).toBe("committed");
    });

    it("catches up on open, leaving the held note for the first message", async () => {
        const page = await tab(new Memory());
        const { profileFor } = await import("./profile.js");
        const studio = profileFor("s1");
        const ws = await page.store.open("s1", { profile: studio });
        await due(ws, 'echo ready > report.txt && ws-wake "report ready"');
        await ws.close();
        const chat = await page.open("s1", studio);
        await until(async () => (await chat.inbox.pending()).length === 1 && chat.files.includes("report.txt"));
        expect(chat.runs).toHaveLength(0);
        await chat.say("What's new?");
        const { openingNotes, turnOpening } = await import("./notes.js");
        const { transcriptText, personTurns } = await import("./titles.js");
        const opening = turnOpening(chat.runs[0].messages);
        expect(openingNotes(opening.text)).toEqual({
            notes: [{ kind: "mechanism", label: "ws-wake", text: "report ready" }],
            said: "What's new?",
        });
        expect(personTurns(chat.runs)).toBe(1);
        expect(transcriptText(chat.runs)).toContain("user: What's new?");
        expect(transcriptText(chat.runs)).not.toContain("report ready");
        expect(await chat.inbox.pending()).toEqual([]);
    });

    it("lets the tab running the turn fire, then wakes exactly one tab", async () => {
        const kv = new Memory();
        const fired = [];
        const here = (id) => ({ commands: { ...profile.commands, mark: async () => { fired.push(id); } } });
        const a = await (await tab(kv)).open("s1", here("a"));
        const b = await (await tab(kv)).open("s1", here("b"));
        await a.say("first");
        const go = later();
        finish.push(go.settle);
        let woke = 0;
        respond = async (sent) => {
            if (sent.some(([, text]) => text.includes("new reading"))) woke++;
            else await go.promise;
            return step({ text: "Done." });
        };
        const turn = b.say("second");
        await until(() => b.busy);
        await due(b.ws, 'mark && ws-wake "new reading"');
        await vi.advanceTimersByTimeAsync(3000);
        await until(async () => (await b.inbox.pending()).length === 1);
        expect(fired).toEqual(["b"]);
        expect(woke).toBe(0);
        go.settle();
        await turn;
        await until(async () => woke === 1 && !a.busy && !b.busy && !(await b.inbox.pending()).length);
        await vi.advanceTimersByTimeAsync(6000);
        await a.syncJobs();
        await b.syncJobs();
        expect(a.runs).toHaveLength(3);
        expect(b.runs).toHaveLength(3);
        expect(fired).toEqual(["b"]);
        expect(woke).toBe(1);
    });

    it("releases the turn lock if settling a wake fails", async () => {
        const kv = new Memory();
        const a = await (await tab(kv)).open("s1", profile);
        const b = await (await tab(kv)).open("s1", profile);
        const { Wake } = await import("@agex-ts/world");
        const end = vi.spyOn(Wake.prototype, "ended").mockRejectedValueOnce(new Error("offline"));
        try {
            await a.say("first");
            expect(a.error).toContain("offline");
            await b.say("second");
            expect(openedWith(b)).toEqual(["first", "second"]);
        } finally {
            end.mockRestore();
        }
    });

    it("takes a message sent in another tab during a slow fire exactly once", async () => {
        const kv = new Memory();
        const page = await tab(kv);
        const go = later();
        finish.push(go.settle);
        const started = later();
        const slow = async () => {
            started.settle();
            await go.promise;
        };
        const ws = await page.store.open("s1", { profile });
        await due(ws, "slow");
        await ws.close();
        const a = await page.open("s1", { commands: { ...profile.commands, slow } });
        await started.promise;
        const b = await (await tab(kv)).open("s1", profile);
        await b.say("when you're free");
        expect(b.queued.map((note) => note.text)).toEqual(["when you're free"]);
        go.settle();
        await until(() => b.runs.length === 1 && !b.busy);
        await a.syncJobs();
        expect(openedWith(a)).toEqual(["when you're free"]);
        expect(await b.inbox.pending()).toEqual([]);
    });

    it("drains an accepted fire before leadership passes, then catches up without repeating it", async () => {
        const kv = new Memory();
        const page = await tab(kv);
        const go = later();
        finish.push(go.settle);
        const started = [];
        const here = (id) => ({ commands: { ...profile.commands, slow: async () => {
            started.push(id);
            await go.promise;
        } } });
        const ws = await page.store.open("s1", { profile });
        await due(ws, "slow");
        await ws.close();
        const a = await page.open("s1", here("a"));
        await until(() => started.length === 1);
        const b = await (await tab(kv)).open("s1", here("b"));
        await due(a.ws, "slow", "another");
        const clock = "agex-studio:clock:s1";
        const closing = a.close();
        await vi.advanceTimersByTimeAsync(3000);
        expect((await locks.query()).pending.some((l) => l.name === clock)).toBe(true);
        expect((await locks.query()).held.some((l) => l.name === "agex-studio:turn:s1")).toBe(true);
        go.settle();
        await closing;
        open = [b];
        await until(async () => !(await locks.query()).pending.some((l) => l.name === clock));
        await until(() => started.length === 2);
        await vi.advanceTimersByTimeAsync(3000);
        expect(started).toEqual(["a", "b"]);
    });
});
