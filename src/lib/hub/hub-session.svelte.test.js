// @vitest-environment happy-dom
// Compiled as for the page: on a server, effects never run.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HubSession } from "./hub-session.svelte.js";
import { HubSessions } from "./hub-sessions.svelte.js";
import { updateSettings } from "../settings.js";

// Here "svelte" is its server build, whose `untrack` tracks.
vi.mock("svelte", async (original) => ({ ...await original(), untrack: (await import("svelte/internal/client")).untrack }));

beforeEach(() => vi.stubGlobal("sessionStorage", undefined));
afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
});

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
    running = $state.raw(new Set());
    ran = (name, busy) => { this.running = new Set(busy ? [name] : []); };
    refresh = vi.fn(async () => {});
    bring = vi.fn(() => this.refresh());
    library = {
        runs: vi.fn(async () => [run("r1")]),
        folds: vi.fn(async () => []),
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

/** Its app wrote something here that the Hub doesn't have. */
const wrote = () => localStorage.setItem('agex-hub-db:["hub","one"]', JSON.stringify({ id: "db", unsent: true }));
const appsHub = () => remoteHub({ capabilities: ["sessions", "turns", "apps"] });

it("sends what the app wrote before a message, shown or not", async () => {
    wrote();
    const { hub, session, remote, view, stop } = await online(appsHub());
    const order = [];
    remote.send.mockImplementation(async () => { order.push("message"); return { type: "started" }; });
    vi.spyOn(hub, "sendEdits").mockImplementation(async () => { await settle(); order.push("closed app"); });
    await view.send("go");
    session.showing = { sendEdits: async () => { await settle(); order.push("shown app"); } };
    await view.send("go");
    expect(order).toEqual(["closed app", "message", "shown app", "message"]);
    expect(hub.sendEdits).toHaveBeenCalledExactlyOnceWith("one", remote);
    stop();
});

it("asks nothing more of the Hub for an app with nothing to send", async () => {
    for (const row of [null, { id: "db", unsent: false }]) {
        if (row) localStorage.setItem('agex-hub-db:["hub","one"]', JSON.stringify(row));
        const { hub, session, remote, view, stop } = await online(appsHub());
        vi.spyOn(hub, "sendEdits");
        session.showing = { sendEdits: vi.fn() };
        expect(await view.send("go")).toEqual({ type: "started" });
        expect(session.showing.sendEdits).not.toHaveBeenCalled();
        expect(hub.sendEdits).not.toHaveBeenCalled();
        expect(remote.send).toHaveBeenCalledOnce();
        stop();
    }
});

it("sends a message though the app's data can't go, or takes long", async () => {
    wrote();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { session, remote, view, stop } = await online(appsHub());
    session.showing = { sendEdits: async () => { throw new Error("no"); } };
    expect(await view.send("go")).toEqual({ type: "started" });
    vi.useFakeTimers();
    session.showing = { sendEdits: () => new Promise(() => {}) };
    const sent = view.send("go");
    await vi.advanceTimersByTimeAsync(1400);
    expect(remote.send).toHaveBeenCalledOnce();
    expect(view.hold).toBe("Sending…");
    await vi.advanceTimersByTimeAsync(200);
    expect(await sent).toEqual({ type: "started" });
    stop();
});

it("gives a message back when the connection goes as the app's data is sent", async () => {
    wrote();
    const { sync, session, remote, view, stop } = await online(appsHub());
    session.showing = { sendEdits: async () => { sync.remote = null; } };
    expect(await view.send("go")).toMatchObject({ type: "not-sent", message: "Offline" });
    expect(remote.send).not.toHaveBeenCalled();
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
        state: "waiting", nextDue: 60, hold: "paused", held: false, running: null, last: null,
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
    expect(report.schedules.get("tick")).toMatchObject({ held: false, hold: "paused", spec: { revision: "7" } });
    expect(report.errors.get("cron/bad.cron").path).toBe("cron/bad.cron");
    expect(await session.readDefinition("c", "/workspace/cron/tick.cron")).toContain("echo hi");
    expect(sync.library.readFile).toHaveBeenCalledWith("one", "cron/tick.cron");
    expect(await session.controlSchedule(row, "run")).toEqual({ error: "manual run failed" });
    expect(controlSchedule).toHaveBeenCalledWith("one", "tick", "7", "run");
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

const MANAGE = ["sessions", "turns", "undo", "manage"];

/** A page whose Hub makes and deletes sessions, each downloaded at once. */
function managed(fields = {}) {
    const sync = new Sync();
    sync.trash = [];
    const list = (sessions) => { sync.roster = { ...sync.roster, sessions }; };
    const add = (name, title) => list([...sync.roster.sessions, { name, title, updatedAt: 9 }]);
    sync.remote = remoteHub({
        capabilities: MANAGE,
        createSession: vi.fn(async () => { add("s-1a-2b", ""); return "s-1a-2b"; }),
        forkSession: vi.fn(async () => { add("fork", "First (fork)"); return "fork"; }),
        renameSession: vi.fn(async (name, title) => list(sync.roster.sessions.map((s) => s.name === name ? { ...s, title } : s))),
        trashSession: vi.fn(async (name) => {
            list(sync.roster.sessions.filter((s) => s.name !== name));
            sync.copies = sync.copies.filter((c) => c.name !== name);
            sync.onDrop([{ name, title: "First" }]);
        }),
        restoreSession: vi.fn(async (name) => add(name, "First")),
        ...fields,
    });
    sync.download = vi.fn(async (name) => { sync.copies = [...sync.copies, { name, head: name, syncedAt: 2 }]; });
    const hub = new HubSessions(sync);
    hub.switchTo("one");
    return { sync, hub, remote: sync.remote };
}

it("opens a session it makes, forks or restores, and moves on from one it trashes", async () => {
    const { hub, remote } = managed();
    await hub.create();
    expect(hub.current).toMatchObject({ name: "s-1a-2b", title: "New session" });
    await hub.rename("s-1a-2b", "Trip");
    expect(hub.current.title).toBe("Trip");
    await hub.fork("one", "fresh");
    expect(remote.forkSession).toHaveBeenCalledWith("one", "fresh");
    expect(hub.current.name).toBe("fork");
    await hub.trash("fork");
    expect(hub.current).not.toBeNull();
    expect(hub.opened("fork")).toBeUndefined();
    // It went from here, so there's nothing to tell.
    expect(hub.notices).toEqual([]);
    await hub.untrash("fork");
    expect(hub.current.name).toBe("fork");
    expect([...hub.doing]).toEqual([]);
});

it("tells of a session deleted from another device, and of a delete that failed", async () => {
    const { sync, hub } = managed({ trashSession: async () => { throw new Error("Hub disconnected"); } });
    await hub.trash("one");
    expect(hub.notices).toMatchObject([{ failed: true, text: "Couldn’t delete “First”. Hub disconnected" }]);
    expect(hub.current.name).toBe("one");
    hub.dismiss(hub.notices[0].id);
    sync.copies = [];
    sync.onDrop([{ name: "one", title: "First" }]);
    expect(hub.notices).toMatchObject([{ failed: false, text: "“First” was deleted from another device." }]);
    expect(hub.current).toBeNull();
});

it("offers none of it offline or on an older Hub, and says why", async () => {
    const { sync, hub } = managed({ capabilities: ["sessions", "turns"] });
    expect(hub.manage).toBeNull();
    await expect(hub.create()).rejects.toThrow(/Restart Desk/);
    sync.remote = null;
    await expect(hub.create()).rejects.toThrow(/Reconnect/);
});

it("undoes only what shows here, and offers redo until the session moves on", async () => {
    const move = vi.fn();
    const remote = remoteHub({
        capabilities: MANAGE,
        undo: vi.fn(async () => { move("b"); return "b"; }),
        redo: vi.fn(async () => { move("c"); return "c"; }),
    });
    const { sync, session, stop } = await online(remote);
    move.mockImplementation((head) => { sync.copies = [{ name: "one", head, syncedAt: 2 }]; });
    expect(session.can.undo).toBe(true);
    expect(session.redoHead).toBeNull();
    await session.undo("r1");
    expect(remote.undo).toHaveBeenCalledWith("one", "r1", "a");
    expect(session.redoHead).toBe("b");
    await session.redo();
    expect(remote.redo).toHaveBeenCalledWith("one", "b");
    expect(session.redoHead).toBeNull();
    remote.undo.mockRejectedValue(new Error("Stale workspace head"));
    await expect(session.undo("r1")).rejects.toThrow(/has changed on the Hub/);
    sync.remote = null;
    expect(session.can.undo).toBe(false);
    stop();
});

it("shows a reply's chart from the copy, but not one a later reply wrote over", async () => {
    const sync = new Sync();
    const wrote = (runId, name) => ({ ...run(runId), messages: [{ parts: [{ kind: "tool_result", content: `[ui artifacts: ${name} -> /workspace/ui/${name}.table.json]` }] }] });
    sync.library.runs = vi.fn(async () => [wrote("r1", "sales"), wrote("r2", "costs"), wrote("r3", "sales")]);
    const { session, stop } = open(sync);
    await settle();
    await session.readPart("/workspace/ui/costs.table.json", "r2");
    await session.readPart("/workspace/ui/sales.table.json", "r3");
    expect(sync.library.readFile.mock.calls).toEqual([["one", "ui/costs.table.json"], ["one", "ui/sales.table.json"]]);
    await expect(session.readPart("/workspace/ui/sales.table.json", "r1")).rejects.toThrow("a later reply replaced it");
    stop();
});

it("opens a file the running turn wrote from the Hub, and from the copy once it ends", async () => {
    const readFile = vi.fn(async () => new Uint8Array());
    const { sync, session, view, remote, stop } = await online(remoteHub({ capabilities: ["sessions", "turns", "files"], readFile }));
    remote.emit({ type: "started", prompt: "Write it down" });
    expect(session.busy).toBe(true);
    await session.readFile("notes/plan.md");
    expect(readFile).toHaveBeenCalledExactlyOnceWith("one", "notes/plan.md");
    expect(sync.library.readFile).not.toHaveBeenCalled();
    readFile.mockRejectedValue(new Error("Hub disconnected"));
    await session.readFile("notes/plan.md");
    expect(sync.library.readFile).toHaveBeenCalledOnce();
    remote.emit({ type: "ended", status: "completed", reply: "", error: null });
    await settle();
    await view.refresh();
    await session.readFile("notes/plan.md");
    expect(readFile).toHaveBeenCalledTimes(2);
    stop();
});

it("reads the running turn's plots from the Hub, and earlier ones from the copy", async () => {
    const plot = new TextEncoder().encode("{}");
    const readFile = vi.fn(async () => plot);
    const { sync, session, stop } = await online(remoteHub({ capabilities: ["sessions", "turns", "files"], readFile }));
    expect(await session.readPart("/workspace/ui/peaks.plotly.json", null)).toBe(plot);
    expect(readFile).toHaveBeenCalledExactlyOnceWith("one", "ui/peaks.plotly.json");
    expect(sync.library.readFile).not.toHaveBeenCalled();
    await session.readPart("/workspace/ui/peaks.plotly.json", "r1");
    expect(sync.library.readFile).toHaveBeenCalledExactlyOnceWith("one", "ui/peaks.plotly.json");
    expect(readFile).toHaveBeenCalledOnce();
    readFile.mockRejectedValue(new Error("Hub disconnected"));
    await session.readPart("/workspace/ui/peaks.plotly.json", null);
    expect(sync.library.readFile).toHaveBeenCalledTimes(2);
    stop();
});

it("keeps an app's connection when only the Hub's list changes", async () => {
    const { sync, session, stop } = open();
    const made = [];
    const leave = $effect.root(() => {
        const host = $derived(session.app());
        $effect(() => { made.push(host); });
    });
    await settle();
    sync.roster = { ...sync.roster, sessions: [...sync.roster.sessions, { name: "two", title: "Second", updatedAt: 9 }] };
    await settle();
    expect(made).toHaveLength(1);
    sync.roster = { ...sync.roster, id: "another" };
    await settle();
    expect(made).toHaveLength(2);
    leave();
    stop();
});

it("offers no way to a delegate's own delegate, which can't be opened from here", () => {
    const { session, stop } = open();
    session.openDelegate("one.scout");
    expect(/** @type {import("../session-view.js").SessionView} */ (session.delegate).openDelegate).toBeUndefined();
    stop();
});

it("shows a session at work whether or not it's the one on screen", async () => {
    const sync = new Sync();
    const remote = remoteHub();
    sync.remote = remote;
    const { hub, session, stop } = open(sync);
    await settle();
    const view = session.view();
    expect(hub.statusOf("one")).toBeNull();
    // It runs what another device sent, and this one hasn't heard yet.
    sync.running = new Set(["two"]);
    expect(hub.statusOf("two")).toBe("working");
    view.watch();
    remote.emit({ type: "started", prompt: "Go" });
    expect(hub.statusOf("one")).toBe("working");
    stop();
    // Its turn is watched to its end, whatever the Hub's list last said.
    sync.running = new Set();
    expect(hub.statusOf("one")).toBe("working");
    remote.emit({ type: "ended" });
    await settle();
    expect(session.busy).toBe(false);
    sync.running = new Set();
    expect(hub.statusOf("one")).toBeNull();
});

it("shows a session at work while a delegate or a background call is, but not a schedule's delegate", async () => {
    const scout = { name: "one.scout", task: "Look", status: "running", started: 1, unread: false, doing: null, scheduled: false };
    const left = (delegates = [], background = []) => ({ delegates, background, queued: [] });
    const first = Promise.withResolvers();
    const activity = vi.fn(() => first.promise);
    const sync = new Sync();
    sync.running = new Set(["one"]);
    const { hub, session, stop } = await online(remoteHub({ capabilities: ["sessions", "turns", "activity"], activity }), sync);
    // The Hub's list stands until what the session left running is read.
    expect(hub.statusOf("one")).toBe("working");
    first.resolve(left([scout]));
    await settle();
    sync.running = new Set();
    expect(session.busy).toBe(false);
    expect(hub.statusOf("one")).toBe("working");
    for (const [now, status] of [
        [left(), null],
        [left([], [{ id: "t1", tool: "run_ts", summary: "a nap", started: 1 }]), "working"],
        [left([{ ...scout, scheduled: true }]), null],
    ]) {
        activity.mockResolvedValue(now);
        await session.readActivity();
        expect(hub.statusOf("one")).toBe(status);
    }
    stop();
});

it("keeps a session's marker as the person leaves it, and drops it once the Hub says so", async () => {
    const delegates = [{ name: "one.scout", task: "Look", status: "running", started: 1, unread: false, doing: null, scheduled: false }];
    const activity = vi.fn(async () => ({ delegates, background: [], queued: [] }));
    const sync = new Sync();
    sync.remote = remoteHub({ capabilities: ["sessions", "turns", "activity"], activity });
    const { hub, session, stop } = open(sync);
    await settle();
    const leave = session.view().watch();
    leave();
    stop();
    expect(hub.statusOf("one")).toBe("working");
    // It finished meanwhile. What was read before says nothing on return.
    sync.running = new Set();
    activity.mockReturnValue(new Promise(() => {}));
    const again = $effect.root(() => { session.follow(); });
    await settle();
    session.view().watch();
    expect(hub.statusOf("one")).toBeNull();
    again();
});

const says = (text) => ({ type: "event", event: { kind: "TextDelta", text } });
const running = (text) => ({ type: "snapshot", live: { prompt: "Go", events: [{ kind: "RunStarted", runId: "r9" }, { kind: "TextDelta", text }] } });
/** A Hub whose sessions each have their own watcher. */
function busyHub(live = {}) {
    const watchers = new Map();
    const remote = remoteHub({
        watch: vi.fn((name, listener) => {
            watchers.set(name, listener);
            listener(live[name] ?? { type: "snapshot", live: null });
            return () => watchers.delete(name);
        }),
    });
    return { remote, watchers };
}

it("has all of a busy session's turn before its chat shows, and stops watching once it's quiet", async () => {
    const sync = new Sync();
    sync.roster = { ...sync.roster, sessions: ["one", "two", "three"].map((name) => ({ name, title: name, updatedAt: 5 })) };
    sync.copies = [...sync.copies, { name: "two", head: "b", syncedAt: 1 }];
    const { remote, watchers } = busyHub({ two: running("Look") });
    sync.remote = remote;
    const { hub, stop } = open(sync);
    const unfollow = $effect.root(() => { hub.followBusy(); });
    await settle();
    expect([...watchers.keys()]).toEqual(["one"]);
    // The third isn't on this device.
    sync.running = new Set(["two", "three"]);
    await settle();
    expect([...watchers.keys()]).toEqual(["one", "two"]);
    watchers.get("two")(says("ing"));

    hub.switchTo("two");
    const view = hub.current.view();
    expect([view.busy, view.prompt, view.live[0].text]).toEqual([true, "Go", "Looking"]);
    const shown = $effect.root(() => { hub.current.follow(); });
    await settle();
    expect(view.hold).toBe("");
    shown();
    await settle();
    watchers.get("two")(says(" on"));
    expect(view.live[0].text).toBe("Looking on");
    expect(remote.watch).toHaveBeenCalledTimes(2);

    watchers.get("two")({ type: "ended" });
    sync.running = new Set();
    await settle();
    expect(view.busy).toBe(false);
    expect([...watchers.keys()]).toEqual(["one"]);
    unfollow();
    stop();
    await settle();
    expect(watchers.size).toBe(0);
});

it("keeps the running turn on screen while the connection is made again", async () => {
    const first = busyHub({ one: running("Look") });
    const { sync, session, view, stop } = await online(first.remote);
    sync.remote = null;
    await settle();
    expect([view.busy, view.live[0].text]).toEqual([true, "Look"]);
    expect(view.hold).toMatch(/^Offline/);
    const second = busyHub({ one: running("Looking on") });
    sync.remote = second.remote;
    await settle();
    expect(view.live.map((part) => part.text)).toEqual(["Looking on"]);
    expect(view.hold).toBe("");

    // It ends while there's no connection. The reply takes its place.
    sync.remote = null;
    await settle();
    const pulled = Promise.withResolvers();
    sync.refresh.mockReturnValue(pulled.promise);
    sync.remote = busyHub().remote;
    await settle();
    expect([view.busy, view.live.length]).toEqual([true, 1]);
    sync.library.runs.mockResolvedValue([run("r1"), run("r9")]);
    pulled.resolve();
    await settle();
    expect([view.busy, view.live.length]).toEqual([false, 0]);
    expect(session.runs.map((r) => r.runId)).toEqual(["r1", "r9"]);
    stop();
});

it("stops watching a busy session that leaves the Hub", async () => {
    const { remote, watchers } = busyHub({ one: running("Look") });
    const { sync, session, stop } = await online(remote);
    expect(session.busy).toBe(true);
    sync.roster = { ...sync.roster, sessions: [] };
    await settle();
    expect(session.busy).toBe(false);
    expect(watchers.size).toBe(0);
    stop();
});

it("tells of a turn that ended in a session the person isn't looking at", async () => {
    const shown = [];
    vi.stubGlobal("Notification", class {
        static permission = "granted";
        constructor(title, { body }) { shown.push(`${title}: ${body}`); }
    });
    updateSettings({ notifyOnFinish: true });
    const sync = new Sync();
    sync.roster = { ...sync.roster, sessions: [...sync.roster.sessions, { name: "two", title: "Second", updatedAt: 1 }] };
    const said = (runId, text, endedAt, status = "completed") => ({ ...run(runId, status), endedAt, messages: [{ role: "assistant", parts: [{ kind: "text", text }] }] });
    const later = Date.now() + 1000;
    // Ended while this page was open, before it was downloaded here.
    let runs = [said("r1", "Already read", later - 1)];
    sync.library.runs = vi.fn(async () => runs);
    const { hub, stop } = open(sync);
    const leave = $effect.root(() => hub.followEndings());
    /** The copy of session `two` comes to hold `next`. */
    const moves = async (head, ...next) => {
        runs = next;
        sync.copies = [{ name: "one", head: "a", syncedAt: 1 }, { name: "two", head, syncedAt: 1 }];
        await settle();
    };
    try {
        await moves("a", runs[0]);
        await moves("a2", runs[0]); // a file changed, say
        await moves("b", runs[0], said("r2", "Under way", later, "interrupted"));
        expect(shown).toEqual([]);
        expect(hub.statusOf("two")).toBeNull();
        const done = said("r2", "Your tide table\nis ready", later);
        await moves("c", runs[0], done);
        expect(shown).toEqual(["Second: Your tide table"]);
        expect(hub.statusOf("two")).toBe("unseen");
        await moves("d", runs[0]); // undone, then redone
        await moves("e", runs[0], done);
        expect(shown).toHaveLength(1);
        const looking = vi.spyOn(document, "hasFocus").mockReturnValue(true);
        hub.switchTo("two");
        await settle();
        expect(hub.statusOf("two")).toBeNull();
        await moves("f", done, said("r3", "Seen as it ended", later + 1));
        expect(shown).toHaveLength(1);
        looking.mockReturnValue(false);
        await moves("g", done, said("r4", "", later + 2, "failed"));
        expect(shown[1]).toBe("Second: The turn ended failed.");
        expect(hub.statusOf("two")).toBe("attention");
        looking.mockReturnValue(true);
        hub.current.openDelegate("two.scout"); // its transcript, not the session's
        await settle();
        await moves("h", done, said("r5", "While in a delegate", later + 3));
        expect(shown[2]).toBe("Second: While in a delegate");
        hub.current.closeDelegate();
        await settle();
        expect(hub.statusOf("two")).toBeNull();
    } finally {
        updateSettings({ notifyOnFinish: false });
        leave();
        stop();
    }
});

const EDITS = ["sessions", "turns", "recovery", "schedules", "edits", "context"];
const file = (name, size = 3) => ({ name, bytes: new Uint8Array(size) });

it("adds and deletes files on a Hub that takes them, while it's connected", async () => {
    const older = await online();
    expect(older.session.can).toMatchObject({ attach: false, deleteFiles: false });
    older.stop();

    const importFiles = vi.fn(async (_name, files) => files.map((f) => "/workspace/uploads/" + f.name));
    const removeFile = vi.fn(async () => {});
    const { sync, session, remote, stop } = await online(remoteHub({ capabilities: EDITS, importFiles, removeFile, context: async () => ({ tokens: null, budget: 0, folds: 0 }) }));
    expect(session.can).toMatchObject({ attach: true, deleteFiles: true });
    expect(await session.importFiles([file("a.csv")])).toEqual(["/workspace/uploads/a.csv"]);
    expect(sync.bring).toHaveBeenCalled();
    await session.removeFile("uploads/a.csv");
    expect(removeFile).toHaveBeenCalledWith("one", "uploads/a.csv");

    // Refused here, before anything is sent.
    expect(session.refuses([{ name: "film.mp4", size: 72 * 1024 * 1024 }])).toBe("“film.mp4” is 72.0 MB. A Hub takes up to 50 MB at a time.");
    await expect(session.importFiles([file("a", 30 * 1024 * 1024), file("b", 30 * 1024 * 1024)])).rejects.toThrow("These files come to 60.0 MB");
    remote.emit({ type: "started", prompt: "go" });
    await expect(session.importFiles([file("b")])).rejects.toThrow("A turn is running");
    await expect(session.removeFile("b")).rejects.toThrow("A turn is running");
    expect(importFiles).toHaveBeenCalledOnce();
    expect(removeFile).toHaveBeenCalledOnce();

    sync.remote = null;
    await settle();
    expect(session.can).toMatchObject({ attach: false, deleteFiles: false });
    stop();
});

it("keeps the draft and what's attached when an upload is cut off", async () => {
    const importFiles = async () => { throw new Error("Hub disconnected"); };
    const { session, stop } = await online(remoteHub({ capabilities: EDITS, importFiles, context: async () => ({ tokens: null, budget: 0, folds: 0 }) }));
    session.draft = "Compare these";
    session.attached = ["/workspace/uploads/a.csv"];
    await expect(session.importFiles([file("b.csv")])).rejects.toThrow("The connection to the Hub was lost.");
    expect([session.draft, session.attached]).toEqual(["Compare these", ["/workspace/uploads/a.csv"]]);
    stop();
});

it("folds on a Hub that can, says so while it does, and stops it", async () => {
    const older = await online(remoteHub({ capabilities: EDITS, context: async () => ({ tokens: 900, budget: 0, folds: 0 }) }));
    await settle();
    expect([older.session.can.fold, older.session.foldable]).toEqual([false, false]);
    older.stop();

    let foldable = true, folding = false, done = Promise.withResolvers();
    const foldNow = vi.fn(() => done.promise), stopFold = vi.fn(async () => {});
    const { sync, session, view, stop } = await online(remoteHub({
        capabilities: [...EDITS, "activity", "fold"], foldNow, stopFold,
        activity: async () => ({ delegates: [], background: [], queued: [], folding }),
        context: async () => ({ tokens: foldable ? 9000 : 300, budget: 150000, folds: 0, foldable }),
    }));
    await settle();
    expect([session.can.fold, session.foldable, session.folding]).toEqual([true, true, false]);
    const folded = session.foldNow();
    void session.foldNow();
    expect([session.folding, session.working]).toEqual([true, true]);
    await view.stop();
    expect(stopFold).toHaveBeenCalledExactlyOnceWith("one");
    foldable = false;
    sync.library.folds.mockResolvedValue([{ through: "m1", summary: "Before" }]);
    done.resolve();
    await folded;
    expect(foldNow).toHaveBeenCalledExactlyOnceWith("one");
    expect([session.folding, session.foldable, session.context, session.folds.length]).toEqual([false, false, 300, 1]);

    // What went wrong is said, and another device's fold shows here.
    foldable = true;
    await session.readContext();
    done = Promise.withResolvers();
    done.reject(new Error("the model wrote no summary"));
    await session.foldNow();
    expect(session.error).toBe("couldn’t fold: the model wrote no summary");
    folding = true;
    await session.readActivity();
    expect(session.folding).toBe(true);
    stop();
});

it("puts a refused message's files back as files", () => {
    const { session, stop } = open();
    session.draft = "next";
    session.attached = ["/workspace/uploads/b.csv"];
    session.unsend('[attached: ["/workspace/uploads/a.csv"]]\nChart it');
    expect(session.draft).toBe("Chart it\n\nnext");
    expect(session.attached).toEqual(["/workspace/uploads/a.csv", "/workspace/uploads/b.csv"]);
    stop();
});

it("reads how full the context is between turns, and from the turn while one runs", async () => {
    let report = { tokens: 1000, budget: 150000, folds: 1 };
    const { sync, session, remote, stop } = await online(remoteHub({ capabilities: EDITS, context: vi.fn(async () => report) }));
    await settle();
    expect([session.context, session.foldBudget]).toEqual([1000, 150000]);
    report = { tokens: null, budget: 150000, folds: 1 };
    remote.emit({ type: "started", prompt: "go" });
    await settle();
    expect(session.context).toBe(1000);
    remote.emit({ type: "event", event: { kind: "Usage", inputTokens: 5000 } });
    await settle();
    expect(session.context).toBe(5000);
    report = { tokens: 5200, budget: 150000, folds: 1 };
    remote.emit({ type: "ended", status: "completed", reply: "", error: null });
    await settle();
    expect(session.context).toBe(5200);
    sync.remote = null;
    await settle();
    expect(session.context).toBeNull();
    stop();
});

it("sends both apps while elsewhere, including the last selection, but nothing for a missing session", async () => {
    const { hub, session, sync, remote, stop } = await online(appsHub());
    sync.roster.sessions.push({ name: "two", title: "Second", updatedAt: 4 });
    hub.away = true;
    expect(hub.current).toBe(session);
    for (const name of ["one", "two", "missing"]) {
        localStorage.setItem(`agex-hub-db:["hub","${name}"]`, JSON.stringify({ id: name, unsent: true }));
    }
    const deliver = vi.spyOn(hub, "sendEdits").mockResolvedValue();
    await hub.sendUnsent(remote);
    expect(deliver.mock.calls.map(([name]) => name).sort()).toEqual(["one", "two"]);
    stop();
});

it("shares a reconnect delivery with a prompt while the preview is starting", async () => {
    wrote();
    const { hub, session, remote, view, stop } = await online(appsHub());
    const ready = Promise.withResolvers();
    const deliver = vi.spyOn(hub, "sendEdits").mockReturnValue(ready.promise);
    // A mounted preview without a port can't send anything yet.
    session.showing = session.app();
    const reconnect = hub.sendUnsent(remote);
    const prompt = view.send("go");
    await settle();
    expect(session.pendingEdits(remote)).toBeDefined();
    expect(remote.send).not.toHaveBeenCalled();
    ready.resolve();
    await Promise.all([reconnect, prompt]);
    expect(deliver).toHaveBeenCalledExactlyOnceWith("one", remote);
    expect(remote.send).toHaveBeenCalledOnce();
    expect(session.pendingEdits(remote)).toBeUndefined();
    stop();
});

it("takes over a failed preview delivery on the same connection only", async () => {
    wrote();
    const { hub, session, sync, remote, stop } = await online(appsHub());
    const deliver = vi.spyOn(hub, "sendEdits").mockResolvedValue();
    for (const connected of [true, false]) {
        const port = Promise.withResolvers();
        session.showing = { sendEdits: () => port.promise };
        const reconnect = hub.sendUnsent(remote);
        session.showing = null;
        if (!connected) sync.remote = null;
        port.reject(new Error("Preview closed"));
        await reconnect;
        expect(deliver).toHaveBeenCalledTimes(connected ? 1 : 0);
        deliver.mockClear();
    }
    stop();
});
