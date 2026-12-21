import { randomBytes } from "node:crypto";
import { applyWire, cborCodec } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, onTestFinished } from "vitest";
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
    expect(roster).toEqual({ ...identity, sessions: [{
        name: "home", title: "", createdAt: 0, updatedAt: 0, head: first,
    }] });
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
