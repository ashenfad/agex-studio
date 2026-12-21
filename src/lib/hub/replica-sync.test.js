import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeLocks } from "../fake-locks.js";
import { ReplicaSync, rememberedHub } from "./replica-sync.svelte.js";

const row = (name, head = "one") => ({ name, title: name, head, createdAt: 1, updatedAt: 1 });
function hub(id = "desktop") {
    return {
        replicaRoster: vi.fn().mockResolvedValue({ id, name: "Home", sessions: [row("a"), row("b")] }),
        disconnect: vi.fn(),
    };
}

function cache() {
    const rows = new Map();
    let roster = null;
    return {
        downloads: async () => [...rows.values()],
        roster: async () => roster,
        saveRoster: async value => { roster = value; },
        pull: vi.fn(async (_, row) => rows.set(row.name, row)),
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
    expect(library.pull).toHaveBeenLastCalledWith(restarted, row("b","two"), { refresh: true });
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
