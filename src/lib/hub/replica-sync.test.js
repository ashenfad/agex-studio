import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeLocks } from "../fake-locks.js";
import { ReplicaSync, rememberedHub } from "./replica-sync.svelte.js";

const row = (name, head = "one") => ({ name, title: name, head, createdAt: 1, updatedAt: 1 });
function hub(id = "desktop") {
    return {
        capabilities: ["replicas"],
        replicaRoster: vi.fn().mockResolvedValue({ id, name: "Home", sessions: [row("a"), row("b")] }),
        disconnect: vi.fn(),
    };
}

function cache() {
    const rows = new Map();
    let roster = null;
    function keep(row) {
        rows.set(row.name, row);
        return row;
    }
    return {
        downloads: async () => [...rows.values()],
        roster: async () => roster,
        saveRoster: async value => { roster = value; },
        pull: vi.fn(async (_, row) => keep(row)),
        keep,
        remove: async name => rows.delete(name),
        close: vi.fn(),
    };
}

beforeEach(() => {
    vi.stubGlobal("navigator", { locks: new FakeLocks() });
    const values = new Map();
    vi.stubGlobal("localStorage", {
        getItem: key => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value),
    });
});
afterEach(() => vi.unstubAllGlobals());

it("remembers a roster, follows only downloaded sessions and reopens without a connection", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    expect(device.roster.sessions).toHaveLength(2);
    expect(library.pull).not.toHaveBeenCalled();
    await device.download("b");
    const copies = device.copies;
    await library.saveRoster({ id: "desktop", name: "Older", sessions: [] });
    await device.refresh();
    expect(await library.roster()).toEqual(device.roster);
    expect(device.copies).toBe(copies);
    expect(library.pull).toHaveBeenCalledTimes(1);
    await device.close();

    const reopened = new ReplicaSync(async () => library);
    await reopened.restore();
    expect(reopened.remote).toBeNull();
    expect(reopened.roster.sessions).toHaveLength(2);
    expect(reopened.copies).toEqual([row("b")]);
    const restarted = hub();
    restarted.replicaRoster.mockResolvedValue({ id: "desktop", name: "Office", sessions: [row("a","two"),row("b","two")] });
    await reopened.attach(restarted);
    expect(reopened.roster.name).toBe("Office");
    expect(reopened.copies).toEqual([row("b","two")]);
    expect(library.pull).toHaveBeenLastCalledWith(restarted, row("b","two"), { refresh: true, progress: expect.any(Function) });
    await reopened.remove("b");
    await reopened.refresh();
    expect(reopened.copies).toEqual([]);
    expect(library.pull).toHaveBeenCalledTimes(2);
    await reopened.forget();
    expect(rememberedHub()).toBeNull();
});

it("never hands a different Hub to the chat, even when session names match", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    await device.attach(hub());
    await device.download("a");
    device.disconnect();
    const other = hub("second");
    const attempt = device.attach(other);
    expect(device.remote).toBeNull();
    await expect(attempt).rejects.toThrow("Different Hub");
    expect(other.disconnect).toHaveBeenCalledOnce();
    expect(device.remote).toBeNull();
    expect(device.roster.id).toBe("desktop");
    await expect(device.forget()).rejects.toThrow("Remove downloaded");
    expect(rememberedHub()).toBe("desktop");
    await device.close();
});

it("serializes refreshes without dropping an end event during an earlier poll", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("b");
    const poll = Promise.withResolvers();
    const started = Promise.withResolvers();
    remote.replicaRoster.mockImplementationOnce(() => { started.resolve(); return poll.promise; });
    const first = device.refresh();
    await started.promise;
    const afterTurn = device.refresh();
    expect(device.refresh()).toBe(afterTurn);
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("b","new")] });
    poll.resolve(device.roster);
    await Promise.all([first, afterTurn]);
    expect(remote.replicaRoster).toHaveBeenCalledTimes(3);
    expect(device.copies).toEqual([row("b","new")]);
    await device.close();
});

it("keeps good copies after a failed pull and retries the missed head", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    await device.download("b");
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a","2"),row("b","2")] });
    library.pull.mockRejectedValueOnce(new Error("no space"));
    await device.refresh();
    expect(device.problem).toContain("no space");
    expect(device.copies).toEqual([row("a"), row("b","2")]);
    await device.refresh();
    expect(device.copies).toEqual([row("a","2"), row("b","2")]);
    expect(device.problem).toBe("");
    await device.close();
});

it("ignores a pending roster after disconnect and arbitrates simultaneous first connections", async () => {
    const pending = Promise.withResolvers();
    const first = new ReplicaSync(async () => cache());
    const offline = hub();
    offline.replicaRoster.mockReturnValue(pending.promise);
    const start = first.attach(offline);
    await Promise.resolve();
    first.disconnect();
    pending.resolve({ id: "wrong", name: "Wrong", sessions: [] });
    await start;
    expect(rememberedHub()).toBeNull();
    const second = new ReplicaSync(async () => cache());
    const results = await Promise.allSettled([first.attach(hub()), second.attach(hub("other"))]);
    expect(results.filter(s => s.status === "fulfilled")).toHaveLength(1);
    expect((first.roster ?? second.roster).id).toBe(rememberedHub());
    await Promise.all([first.close(), second.close()]);
});

it("rejects a roster outside the paired Hub before opening storage", async () => {
    const open = vi.fn();
    const sync = new ReplicaSync(open);
    await expect(sync.attach(hub("substitute"), "expected")).rejects.toThrow(/Different Hub/);
    expect(open).not.toHaveBeenCalled();
    expect(rememberedHub()).toBeNull();
});

/** @returns pulls that finish only when told to, by session */
function held(library) {
    const pulls = new Map();
    library.pull.mockImplementation((_, row, options) => {
        const end = Promise.withResolvers();
        if (options.refresh) options.progress(0);
        pulls.set(row.name, { ...end, options });
        return end.promise.then(() => library.keep(row));
    });
    return pulls;
}

it("downloads several sessions at once, each with its own progress, while refreshes go on", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    const names = ["a", "b", "c", "d"];
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: names.map(name => row(name)) });
    await device.attach(remote);
    const pulls = held(library);
    const all = names.map(name => device.download(name));
    expect(device.download("a")).toBe(all[0]);
    await vi.waitFor(() => expect([...pulls.keys()]).toEqual(["a", "b", "c"]));
    expect(device.downloading).toEqual({ a: null, b: null, c: null, d: null });
    pulls.get("b").options.progress(0.5);
    expect(device.downloading.b).toBe(0.5);
    await device.refresh();
    expect(device.syncing).toBe(false);

    pulls.get("b").resolve();
    await all[1];
    expect(device.copies.map(copy => copy.name)).toEqual(["b"]);
    expect("b" in device.downloading).toBe(false);
    await vi.waitFor(() => expect(pulls.has("d")).toBe(true));
    // One that fails takes only itself down.
    pulls.get("a").reject(new Error("no space"));
    await expect(all[0]).rejects.toThrow("no space");
    pulls.get("c").resolve();
    pulls.get("d").resolve();
    await Promise.all([all[2], all[3]]);
    expect(device.downloading).toEqual({});
    expect(library.pull).toHaveBeenCalledTimes(4);
    await device.close();
});

it("knows which sessions are at work while connected, and saves none of it", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    const roster = { id: "desktop", name: "Home", sessions: [row("a"), row("b")] };
    remote.replicaRoster.mockResolvedValue({ ...roster, busy: ["a"], noted: ["b"] });
    await device.attach(remote);
    expect([...device.running]).toEqual(["a"]);
    expect([...device.noted]).toEqual(["b"]);
    expect(await library.roster()).toEqual(roster);
    expect(device.roster).toEqual(roster);
    device.ran("b", true);
    expect([...device.running]).toEqual(["a", "b"]);
    await device.refresh();
    expect([...device.running]).toEqual(["a"]);
    // An older Hub doesn't say.
    remote.replicaRoster.mockResolvedValue(roster);
    await device.refresh();
    expect(device.running.size).toBe(0);
    device.ran("b", true);
    device.disconnect();
    expect(device.running.size).toBe(0);
    device.ran("b", true);
    expect(device.running.size).toBe(0);
    await device.close();
});

it("says which session a new one was forked from", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    await device.attach(hub());
    await device.download("b", "a");
    expect(library.pull.mock.lastCall[2].forkOf).toBe("a");
    await device.close();
});

it("fetches a new roster when a turn ended just before a download", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    library.pull.mockRejectedValueOnce(new Error("Session changed. Refresh the roster."));
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "two")] });
    await device.download("a");
    expect(device.copies).toEqual([row("a", "two")]);
    await device.close();
});

it("asks again for a session that moves on as it's fetched, and says nothing of it", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    await device.download("b");
    const moved = () => new Error("Session changed. Refresh the roster.");
    const hold = (a, b) => ({ id: "desktop", name: "Home", sessions: [row("a", a), row("b", b)] });
    remote.replicaRoster.mockResolvedValueOnce(hold("2", "2")).mockResolvedValue(hold("3", "2"));
    library.pull.mockRejectedValueOnce(moved());
    await device.refresh();
    expect(device.copies).toEqual([row("a", "3"), row("b", "2")]);
    expect(device.problem).toBe("");

    // One that never rests waits for a later scan, and holds up nothing.
    remote.replicaRoster.mockClear().mockResolvedValue(hold("4", "3"));
    const pull = library.pull.getMockImplementation();
    library.pull.mockImplementation(async (from, next) => {
        if (next.name === "a") throw moved();
        return pull(from, next);
    });
    await device.refresh();
    expect(remote.replicaRoster).toHaveBeenCalledTimes(3);
    expect(device.copies).toEqual([row("a", "3"), row("b", "3")]);
    expect(device.problem).toBe("");
    await expect(device.download("a")).rejects.toThrow("This session is changing. Try again in a moment.");

    // One taken off this device meanwhile stays off it.
    library.pull.mockClear().mockRejectedValueOnce(new Error("Download removed"));
    await expect(device.download("b")).rejects.toThrow("Download removed");
    expect(library.pull).toHaveBeenCalledTimes(1);

    // Nor as it connects, which asks again after.
    device.disconnect();
    library.pull.mockImplementationOnce(async () => { throw moved(); }).mockImplementation(pull);
    await device.attach(remote);
    await vi.waitFor(() => expect(device.copies).toEqual([row("a", "4"), row("b", "3")]));
    expect(device.problem).toBe("");
    await device.close();
});

it("drops copies of sessions the Hub says were deleted, and only those", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const dropped = vi.fn();
    device.onDrop = dropped;
    const remote = { ...hub(), capabilities: ["replicas", "manage"], trash: vi.fn().mockResolvedValue({ sessions: [], gone: [] }) };
    const sessions = ["a", "b", "c", "d"].map(name => row(name));
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions });
    await device.attach(remote);
    for (const { name } of sessions) await device.download(name);

    // "a" is in the trash, "b" was deleted for good, "c" is missing with no
    // word on why, and "d" came back while this was being read.
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("d")] });
    remote.trash.mockResolvedValue({ sessions: [{ ...row("a"), title: "Alpha", trashedAt: 2 }], gone: ["b", "d", "never-here"] });
    await device.refresh();
    expect(device.copies.map(c => c.name)).toEqual(["c", "d"]);
    expect(dropped.mock.calls).toEqual([[[{ name: "a", title: "Alpha" }, { name: "b", title: "b" }]]]);
    expect(device.trash.map(s => s.name)).toEqual(["a"]);
    await device.refresh();
    expect(dropped).toHaveBeenCalledTimes(1);

    // A Hub that can't read its trash still syncs.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    remote.trash.mockRejectedValue(new Error("damaged"));
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("d", "two")] });
    await device.refresh();
    expect(device.copies.find(c => c.name === "d").head).toBe("two");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    device.disconnect();
    expect(device.trash).toEqual([]);
    await device.close();
});

it("brings the session being looked at up to date without waiting for a large one", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    await device.download("b");
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "two"), row("b", "two")] });
    const large = Promise.withResolvers();
    library.pull.mockImplementation(async (_, next) => {
        if (next.name === "a") await large.promise;
        return library.keep(next);
    });
    const scan = device.refresh();
    await vi.waitFor(() => expect(library.pull).toHaveBeenLastCalledWith(remote, row("a", "two"), { refresh: true, progress: expect.any(Function) }));
    await device.bring("b");
    expect(device.copies).toContainEqual(row("b", "two"));
    // The same again leaves the chat's subscription alone.
    const { copies } = device;
    await device.bring("b");
    expect(device.copies).toBe(copies);
    expect(device.copies).toContainEqual(row("a"));
    large.resolve();
    await scan;
    await vi.waitFor(() => expect(device.copies).toContainEqual(row("a", "two")));
    expect(device.problem).toBe("");
    await device.close();
});

it("says nothing of a refresh that a lost connection ended", async () => {
    const device = new ReplicaSync(async () => cache());
    const remote = hub();
    await device.attach(remote);
    const lost = Promise.withResolvers();
    remote.replicaRoster.mockReturnValue(lost.promise);
    const refreshing = device.refresh();
    await vi.waitFor(() => expect(remote.replicaRoster).toHaveBeenCalledTimes(2));
    lost.reject(new Error("Hub disconnected"));
    device.disconnect();
    await refreshing;
    expect(device.problem).toBe("");
    await device.close();
});

it("says nothing of a scan that a session brought here first got ahead of", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "two")] });
    library.pull.mockImplementationOnce(async () => {
        library.keep(row("a", "three"));
        throw new Error("Session changed. Refresh the roster.");
    });
    await device.refresh();
    expect(device.problem).toBe("");
    library.pull.mockRejectedValue(new Error("Connection lost"));
    await device.bring("a");
    expect(device.problem).toContain("Connection lost");
    await device.close();
});

it("asks again when the Hub says something changed, even while it's still connecting", async () => {
    const device = new ReplicaSync(async () => cache());
    let say;
    const remote = { ...hub(), capabilities: ["replicas", "news"], listen: vi.fn(async (listener) => { say = listener; }) };
    const first = Promise.withResolvers();
    remote.replicaRoster.mockReturnValueOnce(first.promise);
    const attached = device.attach(remote);
    await vi.waitFor(() => expect(remote.replicaRoster).toHaveBeenCalledTimes(1));
    say();
    first.resolve({ id: "desktop", name: "Home", sessions: [row("a")], busy: [] });
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a")], busy: ["a"] });
    await attached;
    await vi.waitFor(() => expect([...device.running]).toEqual(["a"]));
    expect(device.told).toBe(true);
    device.onNews = vi.fn();
    say();
    await vi.waitFor(() => expect(device.onNews).toHaveBeenCalledOnce());
    device.disconnect();
    expect(device.told).toBe(false);
    say();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(device.onNews).toHaveBeenCalledOnce();
    // One that never says is asked as often as before.
    await device.attach(hub());
    expect(device.told).toBe(false);
});

it("shares a transfer with the open chat and shows each published copy before the next finishes", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    await device.download("b");
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "two"), row("b", "two")] });
    library.pull.mockClear();
    const pulls = held(library);
    const scan = device.refresh();
    await vi.waitFor(() => expect(pulls.has("a")).toBe(true));
    const chat = device.bring("a");
    const first = pulls.get("a");
    await vi.waitFor(() => expect(device.updating.get("a")).toBeNull());
    expect(library.pull).toHaveBeenCalledOnce();
    expect(device.downloading).toEqual({});
    first.options.progress(0.42);
    expect(device.updating.get("a")).toBe(0.42);
    first.options.progress(1);
    expect(device.updating.get("a")).toBe(1);
    expect(device.copies).toEqual([row("a"), row("b")]);
    first.resolve();
    await chat;
    await vi.waitFor(() => expect(device.updating.get("b")).toBeNull());
    expect(device.copies).toEqual([row("a", "two"), row("b")]);
    expect(device.updating.has("a")).toBe(false);
    device.disconnect();
    pulls.get("b").options.progress(1);
    expect(device.updating.size).toBe(0);
    expect(device.interrupted.has("b")).toBe(true);
    pulls.get("b").reject(new Error("Disconnected"));
    await scan;
    library.pull.mockImplementation(async (_, next) => library.keep(next));
    await device.attach(remote);
    expect(device.copies).toEqual([row("a", "two"), row("b", "two")]);
    expect(device.interrupted.size).toBe(0);
    expect(device.updating.size).toBe(0);
    await device.close();
});

it("keeps progress for a turn that ended while a previous revision was still arriving", async () => {
    const library = cache();
    const device = new ReplicaSync(async () => library);
    const remote = hub();
    await device.attach(remote);
    await device.download("a");
    const pulls = held(library);
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "two")] });
    const scan = device.refresh();
    await vi.waitFor(() => expect(pulls.has("a")).toBe(true));
    const earlier = pulls.get("a");
    remote.replicaRoster.mockResolvedValue({ id: "desktop", name: "Home", sessions: [row("a", "three")] });
    const chat = device.bring("a");
    await vi.waitFor(() => expect(device.updating.has("a")).toBe(true));
    const latest = pulls.get("a");
    latest.options.progress(0.5);
    earlier.options.progress(0.9);
    earlier.resolve();
    await scan;
    expect(device.updating.get("a")).toBe(0.5);
    latest.resolve();
    await chat;
    expect(device.copies).toEqual([row("a", "three")]);
    expect(device.updating.size).toBe(0);
    await device.close();
});
