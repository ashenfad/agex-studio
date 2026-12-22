// @vitest-environment happy-dom
// Compiled as for the page: on a server, effects never run.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HubSession } from "./hub-session.svelte.js";
import { HubSessions } from "./hub-sessions.svelte.js";

beforeEach(() => vi.stubGlobal("sessionStorage", undefined));
afterEach(() => vi.unstubAllGlobals());

/** Lets effects run, and what they start finish. */
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const run = (runId, status = "completed") => ({ runId, status, messages: [] });

/** What ReplicaSync gives the page, without a store or a port. */
class Sync {
    remote = $state.raw(null);
    roster = $state.raw({ id: "hub", name: "Desk", sessions: [{ name: "one", title: "First", updatedAt: 5 }] });
    copies = $state.raw([{ name: "one", head: "a", syncedAt: 1 }]);
    downloading = $state({});
    problem = "";
    refresh = vi.fn(async () => {});
    library = {
        runs: vi.fn(async () => [run("r1")]),
        files: vi.fn(async () => ["skills/x.md", "notes.md"]),
        readFile: vi.fn(async () => new TextEncoder().encode("* * * * * echo hi")),
    };
}

function remoteHub(fields = {}) {
    let listen;
    return {
        capabilities: ["sessions", "turns", "recovery", "schedules"],
        openSession: vi.fn(async () => {}),
        watch: vi.fn((_name, listener) => {
            listen = listener;
            listener({ type: "snapshot", live: null });
            return () => {};
        }),
        send: vi.fn(async () => ({ type: "started" })),
        emit: (update) => listen(update),
        ...fields,
    };
}

function open(sync = new Sync()) {
    const hub = new HubSessions(sync);
    hub.switchTo("one");
    const session = hub.current;
    const stop = $effect.root(() => { session.follow(); });
    return { sync, hub, session, stop };
}

async function online(remote = remoteHub(), sync = new Sync()) {
    sync.remote = remote;
    const opened = open(sync);
    await settle();
    const view = opened.session.view();
    view.watch();
    await view.refresh();
    return { ...opened, remote, view };
}

it("reads the copy offline, keeps the draft, and sends nothing", async () => {
    const { session, stop } = open();
    await settle();
    expect(session.title).toBe("First");
    expect(session.files).toEqual(["notes.md"]);
    session.draft = "later";
    const view = session.view();
    expect(view.ready).toBe(true);
    expect(view.runs.map((r) => r.runId)).toEqual(["r1"]);
    expect(view.hold).toMatch(/^Offline/);
    expect(await view.send("later")).toMatchObject({ type: "not-sent" });
    expect(session.draft).toBe("later");
    stop();
});

it("reads again only when its own copy moves", async () => {
    const { sync, session, stop } = open();
    await settle();
    expect(sync.library.runs).toHaveBeenCalledTimes(1);
    sync.copies = [...sync.copies, { name: "two", head: "z", syncedAt: 2 }];
    await settle();
    expect(sync.library.runs).toHaveBeenCalledTimes(1);
    sync.copies = [{ name: "one", head: "b", syncedAt: 3 }];
    await settle();
    expect(sync.library.runs).toHaveBeenCalledTimes(2);
    expect(session.head).toBe("b");
    stop();
});

it("ignores an older read that finishes last", async () => {
    const sync = new Sync();
    const slow = Promise.withResolvers();
    sync.library.runs.mockReturnValueOnce(slow.promise).mockResolvedValue([run("new")]);
    const { session, stop } = open(sync);
    await settle();
    sync.copies = [{ name: "one", head: "b", syncedAt: 3 }];
    await settle();
    expect(sync.library.runs).toHaveBeenCalledTimes(2);
    slow.resolve([run("old")]);
    await settle();
    expect(session.runs.map((r) => r.runId)).toEqual(["new"]);
    stop();
});

it("holds a message until the session is open there, and while a turn was cut short", async () => {
    const { sync, session, remote, view, stop } = await online();
    expect(remote.openSession).toHaveBeenCalledWith("one");
    expect(view.hold).toBe("");
    sync.library.runs.mockResolvedValue([run("r2", "interrupted")]);
    await session.load();
    expect(view.hold).toMatch(/Resume the last turn/);
    expect(await view.send("go")).toMatchObject({ type: "not-sent" });
    expect(remote.send).not.toHaveBeenCalled();
    stop();
});

it("warns that an uncertain message may have started a turn", async () => {
    const { view, session, stop } = await online(remoteHub({ send: async () => ({ type: "error", message: "Hub disconnected" }) }));
    const result = await view.send("go");
    expect(result).toEqual({ type: "error", message: "Hub disconnected Check the history before sending again." });
    expect(session.sending).toBe(false);
    stop();
});

it("puts a refused message before what was typed since", () => {
    const { session, stop } = open();
    session.draft = "next";
    session.unsend("first");
    expect(session.draft).toBe("first\n\nnext");
    stop();
});

it("drops the connection's session when the connection goes", async () => {
    const { sync, session, stop } = await online();
    expect(session.remote).not.toBeNull();
    sync.remote = null;
    await settle();
    expect(session.remote).toBeNull();
    await expect(session.controlSchedule({ name: "x", revision: "1" }, "run")).rejects.toThrow("Reconnect");
    stop();
});

it("resumes only the turn shown, once at a time", async () => {
    const waiting = Promise.withResolvers();
    const resume = vi.fn(() => waiting.promise);
    const { sync, session, stop } = await online(remoteHub({ resume }));
    await session.resume();
    expect(resume).not.toHaveBeenCalled();
    sync.library.runs.mockResolvedValue([run("cut", "interrupted")]);
    await session.load();
    const first = session.resume();
    await session.resume();
    expect(resume).toHaveBeenCalledExactlyOnceWith("one", "cut");
    waiting.resolve({ type: "not-sent", message: "Session busy" });
    await expect(first).rejects.toThrow("Session busy");
    stop();
});

it("shows the Hub's schedules, tells its pauses apart, and reads definitions from the copy", async () => {
    const row = {
        name: "tick", path: "cron/tick.cron", home: "one", revision: "7", when: "* * * * *", tz: "UTC", paused: false,
        state: "waiting", nextDue: 60, hold: "paused", held: false, canDelegate: true, running: null, last: null,
    };
    const controlSchedule = vi.fn(async () => ({ state: "failed" }));
    const { sync, session, stop } = await online(remoteHub({
        controlSchedule,
        schedules: async () => ({
            commit: "c", issue: null, globalPaused: true, budget: { left: 1, capacity: 6, nextAt: null },
            schedules: [row], errors: [{ name: null, path: "cron/bad.cron", revision: "1" }],
        }),
    }));
    const report = await session.readSchedules();
    expect(report.note).toMatch(/paused.*1 of 6 automatic starts left/);
    expect(report.schedules.get("tick")).toMatchObject({ held: false, hold: "paused", delegates: true, spec: { revision: "7" } });
    expect(report.errors.get("cron/bad.cron").path).toBe("cron/bad.cron");
    expect(await session.readDefinition("c", "/workspace/cron/tick.cron")).toContain("echo hi");
    expect(sync.library.readFile).toHaveBeenCalledWith("one", "cron/tick.cron");
    expect(await session.controlSchedule(row, "run")).toEqual({ error: "manual run failed" });
    expect(controlSchedule).toHaveBeenCalledWith("one", "tick", "7", "run");
    await expect(session.controlSchedule(row, "grant")).rejects.toThrow();
    stop();
});

it("doesn't call offline schedules empty", async () => {
    const { session, stop } = open();
    expect(await session.readSchedules()).toMatchObject({ unknown: true, note: expect.stringContaining("Reconnect") });
    stop();
});

it("asks for a model when the Hub no longer has the session's", async () => {
    let available = false;
    const { session, stop } = await online(remoteHub({
        capabilities: ["sessions", "turns", "models"], modelOptions: async () => ({ available }),
    }));
    expect(session.configured).toBe(false);
    available = true;
    await session.checkModel();
    expect(session.configured).toBe(true);
    stop();
});

it("opens the download last asked for, unless the person moved on", async () => {
    const sync = new Sync();
    sync.roster = { ...sync.roster, sessions: ["one", "two", "three"].map((name) => ({ name, title: name, updatedAt: 1 })) };
    const waits = { two: Promise.withResolvers(), three: Promise.withResolvers() };
    sync.download = async (name) => {
        await waits[name].promise;
        sync.copies = [...sync.copies, { name, head: name, syncedAt: 1 }];
    };
    const hub = new HubSessions(sync);
    hub.switchTo("one");
    const [two, three] = [hub.download("two"), hub.download("three")];
    waits.three.resolve();
    expect(await three).toBe(true);
    waits.two.resolve();
    expect(await two).toBe(false);
    expect(hub.current.name).toBe("three");
});

it("keeps a session's composer while another shows, and drops it with the copy", async () => {
    const { sync, hub, session, stop } = open();
    sync.remove = async (name) => { sync.copies = sync.copies.filter((c) => c.name !== name); };
    expect(hub.current).toBe(session);
    expect(session).toBeInstanceOf(HubSession);
    await hub.remove("one");
    expect(hub.current).toBeNull();
    expect(hub.opened("one")).toBeUndefined();
    stop();
});
