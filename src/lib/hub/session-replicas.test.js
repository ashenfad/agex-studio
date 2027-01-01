import { applyWire, cborCodec, jsonCodec, walkDelta } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, ScriptedProvider } from "agex-ts";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { snapshotBranch } from "../snapshot.js";
import { replicaSource } from "./replica-source.js";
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
    const { changes } = replicaSource(hub, { id, name: "Office" });
    const source = {
        replicaChanges: vi.fn(async function* (name, head, have, received) {
            for await (const bytes of changes(name, head, have ?? "")) {
                received?.(bytes.length);
                yield cborCodec.decode(bytes);
            }
        }),
    };
    const store = await openReplicas(id);
    const save = async () => {
        const current = row(home);
        await store.saveRoster(roster(current, row(extra)));
        return current;
    };
    return { kv, home, extra, source, store, save };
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
    expect(source.replicaChanges).toHaveBeenCalledOnce();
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
    expect(source.replicaChanges).not.toHaveBeenCalled();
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
            async *replicaChanges(...args) {
                for await (const item of source.replicaChanges(...args)) {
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
    const removals = kv.casMany.bind(kv);
    const failed = vi.spyOn(kv, "casMany").mockImplementation(async (expected, writes, removes = []) => {
        if ([...writes].length) throw new Error("Quota");
        return removals(expected, writes, removes);
    });
    await expect(store.pull(source, next)).rejects.toThrow("Quota");
    expect(await store.downloads()).toEqual([first]);
    expect(await read(store)).toBe("old");
    failed.mockRestore();
    await store.pull(source, next);
    expect(source.replicaChanges.mock.lastCall.slice(0, 3)).toEqual(["home", next.head, first.head]);
    expect(await read(store)).toBe("new");
});

function delay(source) {
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    return {
        entered: entered.promise, resume: resume.resolve,
        async *replicaChanges(...args) {
            // Ask now, while this is still the Hub's latest revision.
            const blocks = await Array.fromAsync(source.replicaChanges(...args));
            entered.resolve();
            await resume.promise;
            yield* blocks;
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
    await expect(pending).rejects.toThrow("Download changed");
    await store.saveRoster(roster(old));
    await expect(store.pull(source, old)).rejects.toThrow("Session changed");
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

/** Commits a device's store holds, whatever names them. */
const commits = async store => (await Array.fromAsync(store.repo.log({ branch: "home" }))).length;
const deviceStore = () => Store.open([...device.values()][0]);

it("leaves the history behind and brings only what changed", async () => {
    const { store, home, source, save } = await setup();
    for (let i = 0; i < 5; i++) await home.files.write("docs/big", String(i).repeat(200_000));
    await home.files.write("docs/note", "one");
    const steps = [];
    const sent = [];
    const first = await store.pull(source, await save(), { progress: done => steps.push(done) });
    expect(steps.at(-1)).toBe(1);
    // The empty root, and one commit.
    expect(await commits(await deviceStore())).toBe(2);

    await home.files.write("docs/note", "two");
    await home.files.remove("docs/big");
    const next = await save();
    const seen = source.replicaChanges;
    await store.pull({
        async *replicaChanges(...args) {
            for await (const block of seen(...args)) { sent.push(block); yield block; }
        },
    }, next);
    expect(sent[0].base).toBe(first.head);
    expect(sent[0].removed.length).toBeGreaterThan(0);
    expect(sent[0].bytes).toBeLessThan(20_000);
    expect(await store.files("home")).toEqual(["docs", "docs/note"]);
    expect(await read(store)).toBe("two");
    expect((await store.downloads())[0].head).toBe(next.head);
});

it("records a new revision even when it changed nothing a device keeps", async () => {
    const { store, home, source, save } = await setup();
    await store.pull(source, await save());
    await home.cache.set("only", 1);
    await home.commit({ tool: "test" });
    const next = await save();
    const steps = [];
    const refresh = { refresh: true, progress: done => steps.push(done) };
    await store.pull(source, next, refresh);
    expect(steps).toEqual([0, 1]);
    await store.pull(source, next, refresh);
    expect(steps).toEqual([0, 1]);
    expect((await store.downloads())[0].head).toBe(next.head);
});

it("collapses its own copy after many updates", async () => {
    const { store, home, source, save } = await setup();
    await home.files.write("docs/keep", "kept");
    for (let i = 0; i <= 51; i++) {
        await home.files.write("docs/note", "v" + i);
        await store.pull(source, await save());
    }
    expect(await commits(await deviceStore())).toBe(2);
    expect(await read(store)).toBe("v51");
    expect(await store.files("home")).toEqual(["docs", "docs/keep", "docs/note"]);
});

it("collapses a copy downloaded with its full history, on its next update", async () => {
    const { kv, store, home, source, save } = await setup();
    await home.files.write("docs/keep", "kept");
    await home.files.write("docs/note", "old");
    const old = await save();
    const [local] = device.values();
    await applyWire(local, walkDelta(kv, { want: old.head }), { createBranch: "home" });
    await local.set(`studio/synced/home/${old.head}`, jsonCodec.encode(7));
    expect(await store.downloads()).toEqual([{ name: "home", head: old.head, syncedAt: 7 }]);
    expect(await commits(await deviceStore())).toBeGreaterThan(2);

    await home.files.write("docs/note", "new");
    const next = await save();
    await store.pull(source, next);
    expect(source.replicaChanges.mock.lastCall[2]).toBe(old.head);
    expect(await commits(await deviceStore())).toBe(2);
    expect(await read(store)).toBe("new");
    expect(await store.files("home")).toEqual(["docs", "docs/keep", "docs/note"]);
    expect(await local.get(`studio/synced/home/${old.head}`)).toBeNull();
});

it("takes a session in full once the Hub has let its history go, and reads the old copy till then", async () => {
    const { kv, store, home, source, save } = await setup();
    await home.files.write("docs/note", "old");
    const old = await store.pull(source, await save());
    await home.files.write("docs/note", "new");
    const hub = await Store.open(kv);
    const head = await snapshotBranch(hub, home.head, "home.compact");
    await hub.repo.branches.delete("home");
    await hub.repo.branches.create("home", head);
    await hub.repo.branches.delete("home.compact");
    await hub.repo.gc({ minAge: 0 });
    const next = { ...row(home), head };
    await store.saveRoster(roster(next));
    expect(await read(store)).toBe("old");
    const sent = [];
    await store.pull({
        async *replicaChanges(...args) {
            for await (const block of source.replicaChanges(...args)) { sent.push(block); yield block; }
        },
    }, next);
    expect(source.replicaChanges.mock.lastCall[2]).toBe(old.head);
    expect(sent[0].base).toBeNull();
    expect(await read(store)).toBe("new");
    expect(await commits(await deviceStore())).toBe(2);
});

it("replaces a copy that has come apart from the Hub's, and refuses a wrong one", async () => {
    const { store, home, source, save } = await setup();
    await home.files.write("docs/note", "old");
    const first = await store.pull(source, await save());
    const mine = await deviceStore();
    const tree = await mine.repo.worktree("home");
    await tree.delete((await tree.keys()).find(key => key.includes("docs/note")));
    await tree.commit();
    await home.files.write("docs/other", "new");
    const steps = [];
    await store.pull(source, await save(), { refresh: true, progress: done => steps.push(done) });
    expect(steps.filter(done => done === 0)).toHaveLength(2);
    expect(steps.at(-1)).toBe(1);
    expect(source.replicaChanges.mock.calls.slice(-2).map(call => call[2])).toEqual([first.head, null]);
    expect(await store.files("home")).toEqual(["docs", "docs/note", "docs/other"]);

    const good = await store.downloads();
    await home.files.write("docs/note", "newer");
    const wrong = {
        async *replicaChanges(...args) {
            for await (const block of source.replicaChanges(...args)) yield Array.isArray(block) ? block : { ...block, state: "0" };
        },
    };
    await expect(store.pull(wrong, await save())).rejects.toThrow("match the Hub");
    expect(await store.downloads()).toEqual(good);
    expect(await read(store)).toBe("old");
});

/** Two sessions the size of a chat with files, the second forked from the first. */
async function forked(inherit = "full") {
    const { store, home, extra, source, save } = await setup();
    const model = new ScriptedProvider([{ kind: "model", text: "OK", thinking: "", tool_calls: [], fail: "", input_tokens: 0 }]);
    const agent = new Agent({ model }).session(home);
    try { await agent.say("hello"); }
    finally { await agent.close(); }
    await home.files.write("docs/big", "0".repeat(200_000));
    await home.files.write("docs/note", "shared");
    const parent = await store.pull(source, await save());
    const child = await home.fork("fork", { inherit });
    onTestFinished(() => child.close());
    await child.plane("studio").set("meta", { title: "Fork" });
    await child.commit({});
    await store.saveRoster(roster(row(home), row(extra), row(child)));
    const sent = [];
    const recording = {
        async *replicaChanges(...args) {
            for await (const block of source.replicaChanges(...args)) { sent.push(block); yield block; }
        },
    };
    const [local] = device.values();
    const stored = async () => (await Array.fromAsync(local.items(""), ([, value]) => value.length)).reduce((sum, n) => sum + n, 0);
    return { store, home, extra, child, parent, source, recording, sent, stored };
}

it("starts a fork's copy from its parent's, sharing what they share", async () => {
    const { store, home, child, parent, source, recording, sent, stored } = await forked();
    const before = await stored();
    await store.pull(recording, row(child), { forkOf: "home" });
    expect(source.replicaChanges.mock.lastCall.slice(0, 3)).toEqual(["fork", child.head, parent.head]);
    expect(sent[0].base).toBe(parent.head);
    expect(sent[0].bytes).toBeLessThan(5000);
    expect(await stored() - before).toBeLessThan(20_000);
    expect((await store.runs("fork")).length).toBe(1);
    expect(await store.files("fork")).toEqual(["docs", "docs/big", "docs/note"]);

    // Each goes its own way from there.
    await child.files.write("docs/note", "fork's");
    await store.saveRoster(roster(row(home), row(child)));
    await store.pull(source, row(child), { refresh: true });
    expect(source.replicaChanges.mock.lastCall[2]).not.toBe(parent.head);
    expect(await read(store)).toBe("shared");
    await store.remove("home");
    expect(new TextDecoder().decode(await store.readFile("fork", "docs/note"))).toBe("fork's");
    expect((await store.readFile("fork", "docs/big")).length).toBe(200_000);
});

it("starts a fork of the files alone from its parent's copy too, without the chat", async () => {
    const { store, child, parent, recording, sent } = await forked("fresh");
    await store.pull(recording, row(child), { forkOf: "home" });
    expect(sent[0].base).toBe(parent.head);
    expect(sent[0].bytes).toBeLessThan(5000);
    expect(await store.runs("fork")).toEqual([]);
    expect(await store.files("fork")).toEqual(["docs", "docs/big", "docs/note"]);
    expect((await store.runs("home")).length).toBe(1);
});

it("takes a fork whole without a copy to start from, or when that one changes meanwhile", async () => {
    const { store, home, extra, child, source, recording, sent } = await forked();
    await store.pull(recording, row(child), { forkOf: "extra" });
    expect(sent[0].base).toBeNull();
    await store.remove("fork");

    source.replicaChanges.mockClear();
    let moved = false;
    await store.pull({
        async *replicaChanges(...args) {
            yield* source.replicaChanges(...args);
            if (moved) return;
            moved = true;
            await home.files.write("docs/note", "later");
            await store.saveRoster(roster(row(home), row(extra), row(child)));
            await store.pull(source, row(home), { refresh: true });
        },
    }, row(child), { forkOf: "home" });
    expect(source.replicaChanges.mock.calls.filter(([name]) => name === "fork").map(call => call[2] === null)).toEqual([false, true]);
    expect(new TextDecoder().decode(await store.readFile("fork", "docs/note"))).toBe("shared");
    expect(await read(store)).toBe("later");
});

it("starts from a copy due to be collapsed, as one commit and leaving that one be", async () => {
    const { store, home, extra, child, source, recording, sent } = await forked();
    for (let i = 0; i < 50; i++) {
        await home.files.write("docs/later", "v" + i);
        await store.saveRoster(roster(row(home), row(extra), row(child)));
        await store.pull(source, row(home));
    }
    const again = await home.fork("again", { inherit: "full" });
    onTestFinished(() => again.close());
    await store.saveRoster(roster(row(home), row(again)));
    await store.pull(recording, row(again), { forkOf: "home" });
    expect(sent[0].base).toBe(home.head);
    expect((await Array.fromAsync((await deviceStore()).repo.log({ branch: "again" }))).length).toBe(2);
    expect(await commits(await deviceStore())).toBeGreaterThan(50);
    expect(await store.files("again")).toEqual(["docs", "docs/big", "docs/later", "docs/note"]);
});
