import { walkDelta } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, ScriptedProvider } from "agex-ts";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { openReplicas } from "./session-replicas.js";

const device = new Map();
beforeEach(() => {
    device.clear();
    const restore = installLocks(new FakeLocks());
    vi.spyOn(IndexedDB, "open").mockImplementation(async ({ dbName }) => {
        if (!device.has(dbName)) device.set(dbName, Object.assign(new Memory(), { close() {} }));
        return device.get(dbName);
    });
    onTestFinished(() => {
        vi.restoreAllMocks();
        restore();
    });
});

const id = "private-desktop";
const row = ws => ({ name: ws.session, head: ws.head, title: ws.session, updatedAt: 0, createdAt: 0 });
const roster = (...sessions) => ({ id, name: "Office", sessions });
const read = async store => new TextDecoder().decode(await store.readFile("home", "docs/note"));
async function setup() {
    const kv = new Memory();
    const hub = await Store.open(kv);
    const home = await hub.open("home");
    const extra = await hub.open("extra");
    onTestFinished(() => Promise.all([home.close(), extra.close()]));
    const source = {
        replicaCommits: vi.fn((name, want, have) => walkDelta(kv, { want, have: have ? [have] : [] })),
    };
    const store = await openReplicas(id);
    const save = async () => {
        const current = row(home);
        await store.saveRoster(roster(current, row(extra)));
        return current;
    };
    return { home, extra, source, store, save };
}

it("keeps the roster separate from downloaded branches and restores chats and files offline", async () => {
    const { home, extra, source, store, save } = await setup();
    const model = new ScriptedProvider([{ kind: "model", text: "OK", thinking: "", tool_calls: [], fail: "", input_tokens: 0 }]);
    const agent = new Agent({ model }).session(home);
    try { await agent.say("hello"); }
    finally { await agent.close(); }
    await home.files.write("docs/note", "saved");
    const current = await save();
    expect(await store.downloads()).toEqual([]);
    await expect(store.files("home")).rejects.toThrow();
    const first = await store.pull(source, current);
    expect(first.syncedAt).toBeGreaterThan(0);
    expect(await store.pull(source, current)).toEqual(first);
    expect(source.replicaCommits).toHaveBeenCalledOnce();
    await store.close();
    const reopened = await openReplicas(id);
    expect(await reopened.roster()).toEqual(roster(current, row(extra)));
    expect(await reopened.downloads()).toEqual([first]);
    expect(await reopened.files("home")).toEqual(["docs", "docs/note"]);
    expect(await read(reopened)).toBe("saved");
    const [run] = await reopened.runs("home");
    expect(run.messages.at(-1).parts[0].text).toBe("OK");
    await expect(reopened.runs("extra")).rejects.toThrow();
    await reopened.pull(source, row(extra));
    expect(await reopened.files("extra")).toEqual([]);
    expect(await reopened.runs("extra")).toEqual([]);
    const other = await openReplicas("different");
    expect(await other.roster()).toBeNull();
    expect(await other.downloads()).toEqual([]);
    await expect(other.saveRoster(roster(current))).rejects.toThrow("Wrong Hub");
    await expect(other.files("home")).rejects.toThrow();
});

it("accepts only top-level sessions in the saved roster and workspace-relative file reads", async () => {
    const { store, home, source, save } = await setup();
    await expect(store.pull(source, row(home))).rejects.toThrow("Refresh");
    for (const name of ["home.child", "home@tag", "gone/home", ""]) {
        await expect(store.saveRoster(roster({ ...row(home), name }))).rejects.toThrow();
        await expect(store.files(name)).rejects.toThrow();
    }
    expect(source.replicaCommits).not.toHaveBeenCalled();
    await store.pull(source, await save());
    for (const path of ["/absolute", "a/../escape", "a//b", "a/./b", "a\\b"]) {
        await expect(store.readFile("home", path)).rejects.toThrow("workspace-relative");
    }
});

it("keeps a published revision through interrupted, truncated and quota-failed incremental pulls", async () => {
    const { store, home, source, save } = await setup();
    await home.files.write("docs/note", "old");
    const first = await store.pull(source, await save());
    await home.files.write("docs/note", "partial");
    await home.files.write("docs/note", "new");
    const next = await save();
    for (const interrupt of [true, false]) {
        const faulty = {
            async *replicaCommits(...args) {
                for await (const item of source.replicaCommits(...args)) {
                    yield item;
                    if (interrupt) throw new Error("Disconnect");
                    return;
                }
            },
        };
        await expect(store.pull(faulty, next)).rejects.toThrow(interrupt ? "Disconnect" : "Incomplete");
        expect(await read(store)).toBe("old");
        expect(await store.downloads()).toEqual([first]);
    }
    const [kv] = device.values();
    const set = kv.set.bind(kv);
    vi.spyOn(kv, "set").mockImplementation((key, bytes) => {
        if (key.startsWith("studio/synced/")) throw new Error("Quota");
        return set(key, bytes);
    });
    await expect(store.pull(source, next)).rejects.toThrow("Quota");
    expect(await store.downloads()).toEqual([first]);
    expect(await read(store)).toBe("old");
    kv.set.mockRestore();
    await store.pull(source, next);
    expect(source.replicaCommits).toHaveBeenLastCalledWith("home", next.head, first.head);
    expect(await read(store)).toBe("new");
});

function delay(source) {
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    return {
        entered: entered.promise, resume: resume.resolve,
        async *replicaCommits(...args) {
            entered.resolve();
            await resume.promise;
            yield* source.replicaCommits(...args);
        },
    };
}

it("a stale transfer in another tab cannot replace newer history", async () => {
    const { store, source, home, save } = await setup();
    await home.files.write("docs/note", "old");
    const old = await save();
    const slow = delay(source);
    const pending = store.pull(slow, old);
    await slow.entered;
    await home.files.write("docs/note", "new");
    const other = await openReplicas(id);
    await other.pull(source, await save());
    slow.resume();
    await expect(pending).rejects.toThrow("Refresh");
    await store.saveRoster(roster(old));
    await expect(store.pull(source, old)).rejects.toThrow("stale");
    expect(await read(store)).toBe("new");
});

it("removal wins over outstanding downloads and refreshes without deleting another session", async () => {
    const { store, source, home, extra, save } = await setup();
    await home.files.write("docs/note", "old");
    await store.pull(source, await save());
    const kept = await store.pull(source, row(extra));
    await home.files.write("docs/note", "new");
    const next = await save();
    const slow = delay(source);
    const pending = store.pull(slow, next, { refresh: true });
    await slow.entered;
    const other = await openReplicas(id);
    await other.remove("home");
    slow.resume();
    await expect(pending).rejects.toThrow();
    await expect(store.pull(source, next, { refresh: true })).rejects.toThrow("removed");
    expect(await store.downloads()).toEqual([kept]);
    expect(await store.files("extra")).toEqual([]);
    await expect(store.files("home")).rejects.toThrow();
    const queued = delay(source);
    const first = store.pull(queued, next);
    await queued.entered;
    await other.remove("home");
    queued.resume();
    await expect(first).rejects.toThrow("removed");
    expect(await store.downloads()).toEqual([kept]);
    await store.pull(source, next);
    expect(await read(store)).toBe("new");
});
