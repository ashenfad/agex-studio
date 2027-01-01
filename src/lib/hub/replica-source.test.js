import { randomBytes } from "node:crypto";
import { applyWire, cborCodec } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, onTestFinished, vi } from "vitest";
import { PortHost } from "./port-host.js";
import { RemoteHub } from "./remote.js";
import { replicaSource } from "./replica-source.js";

async function fixture() {
    const store = await Store.open(new Memory());
    const ws = await store.open("home");
    const child = await store.open("home.secret");
    await child.files.write("private", "Child workspace");
    await child.close();
    const identity = { id: crypto.randomUUID(), name: "Office" };
    const replicas = replicaSource(store, identity);
    const host = new PortHost({ hub: {} }, { replicas });
    onTestFinished(async () => {
        host.close();
        await ws.close();
    });
    async function connect(capabilities) {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1, capabilities);
        const pages = [];
        port2.addEventListener("message", ({ data }) => {
            if (data.value?.bytes) pages.push(cborCodec.encode(data).length);
        });
        const client = new RemoteHub();
        await client.connect(port2);
        onTestFinished(() => client.disconnect());
        return { client, pages };
    }
    return { ws, identity, connect, childHead: await store.repo.branches.get("home.secret") };
}

it("pulls a committed snapshot and incremental updates, without opening a live session", async () => {
    const { ws, identity, connect } = await fixture();
    const { client } = await connect();
    const roster = await client.replicaRoster();
    const first = ws.head;
    expect(roster).toEqual({ ...identity, busy: [], noted: [], sessions: [{
        name: "home", title: "", createdAt: 0, updatedAt: 0, head: first,
    }] });
    const inbox = ws.store.inbox("home");
    const note = await inbox.put("The score skips March", { kind: "event", label: "session game", passive: true });
    expect((await client.replicaRoster()).noted).toEqual(["home"]);
    await inbox.withdraw(note.id);
    inbox.close();
    const local = await Store.open(new Memory());
    const pull = (head, have = null) => applyWire(local.repo.store, client.replicaCommits("home", head, have));
    expect((await pull(first)).head).toBe(first);
    await ws.files.write("note", "hello");
    expect((await client.replicaRoster()).sessions[0].head).toBe(ws.head);
    await expect(pull(ws.head, first)).resolves.toMatchObject({ head: ws.head, applied: 1, skipped: 0 });
    await expect(pull(ws.head, ws.head)).resolves.toMatchObject({ head: null, applied: 0, skipped: 0 });
});

it("rejects ungranted connections, other branches, stale tips and unrelated bases", async () => {
    const { ws, connect, childHead } = await fixture();
    const limited = await connect(["sessions", "turns", "files"]);
    await expect(limited.client.replicaRoster()).rejects.toThrow("capability");
    await expect(limited.client.replicaCommits("home", ws.head).next()).rejects.toThrow("capability");

    const { client } = await connect();
    for (const name of ["home.secret", "home@HEAD", "studio/hub-identity"]) {
        await expect(client.replicaCommits(name, childHead).next()).rejects.toThrow("invalid session name");
    }
    await expect(client.replicaCommits("home", childHead).next()).rejects.toThrow("changed");
    await expect(client.replicaCommits("home", ws.head, childHead).next()).rejects.toThrow("base");
    const old = ws.head;
    await ws.files.write("note", "hello");
    await expect(client.replicaCommits("home", old).next()).rejects.toThrow("changed");
});

it("splits a single large update across bounded replies and reproduces the original commit", async () => {
    const { ws, connect } = await fixture();
    await ws.files.write("noise", randomBytes(2 * 1024 * 1024));
    const { client, pages } = await connect();
    const local = await Store.open(new Memory());
    const result = await applyWire(local.repo.store, client.replicaCommits("home", ws.head));
    expect(result.head).toBe(ws.head);
    expect(pages.length).toBeGreaterThan(2);
    expect(Math.max(...pages)).toBeLessThan(1024 * 1024 + 1024);
});

it("sends a device the current state, then only what changed", async () => {
    const { ws, connect, childHead } = await fixture();
    for (let i = 0; i < 6; i++) await ws.files.write("noise", randomBytes(512 * 1024));
    await ws.files.write("note", "hello");
    const { client, pages } = await connect();
    let received = 0;
    const [header, ...blocks] = await Array.fromAsync(client.replicaChanges("home", ws.head, null, bytes => { received += bytes; }));
    const values = new Map(blocks.flat());
    expect(header).toMatchObject({ base: null, count: values.size, removed: [] });
    // One copy of the file, not six.
    expect(header.bytes).toBeLessThan(600 * 1024);
    expect(received).toBeGreaterThan(header.bytes);
    expect(Math.max(...pages)).toBeLessThan(1024 * 1024 + 1024);
    expect([...values.values()].every(value => value instanceof Uint8Array)).toBe(true);

    const first = ws.head;
    await ws.files.write("note", "goodbye");
    const [update] = await Array.fromAsync(client.replicaChanges("home", ws.head, first));
    expect(update.base).toBe(first);
    expect(update.bytes).toBeLessThan(20_000);
    // Everything, for a revision this session never had. Another
    // branch's keys never show up as removals.
    for (const have of [childHead, "0".repeat(40)]) {
        const [full] = await Array.fromAsync(client.replicaChanges("home", ws.head, have));
        expect(full).toMatchObject({ base: null, removed: [] });
    }
    await expect(client.replicaChanges("home", first).next()).rejects.toThrow("changed");
    await expect(client.replicaChanges("home.secret", childHead).next()).rejects.toThrow("invalid session name");
});

it("sends everything to a device whose revision has expired", async () => {
    const { ws, connect } = await fixture();
    const { client } = await connect();
    // Two empty sessions can share their initial commit. The other
    // session's parent stays protected even when home has moved on.
    await ws.files.write("note", "original");
    const first = ws.head;
    for (const text of ["one", "two", "three"]) await ws.files.write("note", text);
    // Expiration is strictly after the replacement commit's timestamp.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
    try { await ws.store.expire({ olderThan: 0, minAge: 0 }); }
    finally { clock.mockRestore(); }
    expect((await ws.store.repo.getCommit(first)).expired).toBe(true);
    const [header, ...blocks] = await Array.fromAsync(client.replicaChanges("home", ws.head, first));
    expect(header).toMatchObject({ base: null, count: blocks.flat().length, removed: [] });
    // One from before that asks for the whole history can't have it.
    await expect(Array.fromAsync(client.replicaCommits("home", ws.head))).rejects.toThrow("Reload Studio");
});

it("tells an older Spoke to reload rather than send a merge it can't read", async () => {
    const { ws, connect } = await fixture();
    const { client } = await connect();
    const { repo } = ws.store;
    await repo.branches.create("side", ws.head);
    const side = await repo.worktree("side");
    side.set("aside", 1);
    await side.commit({});
    await ws.files.write("note", "hello");
    const had = ws.head;
    const home = await repo.worktree("home");
    await home.merge({ branch: "side" });
    const head = await repo.branches.get("home");
    // The side's commit is measured from one the Spoke needn't have whole.
    await expect(Array.fromAsync(client.replicaCommits("home", head, had))).rejects.toThrow("Reload Studio");
    expect((await Array.fromAsync(client.replicaCommits("home", head))).at(-1).hash).toBe(head);
});

it("releases a port's cursors when a consumer stops and refuses to continue after disconnect", async () => {
    const { ws, connect } = await fixture();
    const { client } = await connect();
    for (let i = 0; i < 20; i++) {
        const commits = client.replicaCommits("home", ws.head);
        expect((await commits.next()).done).toBe(false);
        await commits.return();
    }
    const commits = client.replicaCommits("home", ws.head);
    await commits.next();
    client.disconnect();
    await expect(Array.fromAsync(commits)).rejects.toThrow("disconnected");
});
