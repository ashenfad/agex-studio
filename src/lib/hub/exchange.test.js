import { PyFloat, Repo, applyWire, pullBranch, pushBranch, walkDelta } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { MemoryDirectory, openLog } from "@agex-ts/kvsql";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbBranch } from "../app-db.js";
import { exchangeRemote, serveExchange } from "./exchange.js";

const grant = { hubId: "host", dbId: "db-0123456789abcdef" };
const branch = dbBranch(grant.dbId);
const cleanup = [];
afterEach(async () => {
    for (const close of cleanup.splice(0)) await close();
});

function connect(kv, hooks = {}, peer = grant) {
    const { port1, port2 } = new MessageChannel();
    const close = serveExchange(port1, { kv, ...grant, ...hooks });
    const remote = exchangeRemote(port2, peer);
    cleanup.push(close, remote.close);
    return { remote, close };
}

async function log(kv) {
    const repo = await Repo.open(kv, { codec: "bytes" });
    const db = await openLog({ repo, branch, dir: new MemoryDirectory(), name: "calendar.db" });
    cleanup.push(() => db.close());
    return db;
}

async function commit(repo, name, text) {
    const tree = await repo.worktree(name, { create: true });
    tree.set("key", new TextEncoder().encode(text));
    await tree.commit({ info: { nested: [new PyFloat(1)] } });
    return repo.branches.get(name);
}

describe("paired database exchange", () => {
    it("round trips a real database, transfers only missing commits and conditions ref changes on the tip", async () => {
        const source = new Memory();
        const db = await log(source);
        await db.query("CREATE TABLE events (id INTEGER PRIMARY KEY NOT NULL, title TEXT)");
        await db.flush();
        const { remote } = connect(new Memory());
        const first = await pushBranch(source, remote, branch);
        expect(first.status).toBe("created");
        const dest = new Memory();
        await pullBranch(dest, remote, branch);
        await db.query("INSERT INTO events VALUES (1, 'Lunch')");
        await db.flush();
        const next = await pushBranch(source, remote, branch);
        expect(next.status).toBe("pushed");
        const head = next.localHead;
        const delta = await Array.fromAsync(remote.fetch(head, [first.localHead]));
        expect(delta.map((entry) => entry.hash)).toEqual([head]);
        expect(await remote.push(branch, first.localHead, head, [])).toBe(false);
        expect(await remote.deleteBranch(branch, first.localHead)).toBe(false);
        expect((await pullBranch(dest, remote, branch)).transferred).toBe(1);
        const copy = await log(dest);
        expect((await copy.query("SELECT * FROM events")).rows).toEqual([{ id: 1, title: "Lunch" }]);
        expect(await remote.deleteBranch(branch, head)).toBe(true);
        expect(await remote.listRefs()).toEqual([]);
        await expect(Array.fromAsync(remote.fetch(head, []))).rejects.toThrow("outside");
    });

    it("limits refs, fetch, and even the have set to granted history", async () => {
        const kv = new Memory();
        const repo = await Repo.open(kv);
        const first = await commit(repo, branch, "first");
        const head = await commit(repo, branch, "second");
        const hidden = ["dbs/registry", "scratch", dbBranch(grant.dbId + "x"), branch + "1", branch + "/other"];
        for (const name of hidden) await repo.branches.create(name, head);
        // An ungranted descendant would exclude the entire granted history.
        const secret = await commit(repo, "scratch", "private");
        const { remote } = connect(kv);
        expect(await remote.listRefs()).toEqual([{ branch, head }]);
        expect((await Array.fromAsync(remote.fetch(first, [secret]))).at(-1).hash).toBe(first);
        await expect(Array.fromAsync(remote.fetch(secret, []))).rejects.toThrow("outside");
        for (const name of hidden) {
            await expect(remote.deleteBranch(name, head)).rejects.toThrow("outside");
            await expect(remote.push(name, head, head, [])).rejects.toThrow("outside");
        }
    });

    it("cannot publish an ungranted head, a forged record with its hash, or a child relying on a hidden parent", async () => {
        const kv = new Memory();
        const repo = await Repo.open(kv);
        const head = await commit(repo, branch, "public");
        const secret = await commit(repo, "private", "secret");
        const child = await commit(repo, "private", "more");
        const { remote } = connect(kv);
        const wire = (await Array.fromAsync(remote.fetch(head, []))).at(-1);
        expect(wire.info.nested[0]).toBeInstanceOf(PyFloat);
        await expect(remote.push(branch, head, secret, [])).rejects.toThrow();
        await expect(remote.push(branch, head, secret, [{ ...wire, hash: secret }])).rejects.toThrow();
        await expect(remote.push(branch, head, child, walkDelta(kv, { want: child, have: [secret] }))).rejects.toThrow();
        expect(await remote.listRefs()).toEqual([{ branch, head }]);
        await expect(Array.fromAsync(remote.fetch(secret, []))).rejects.toThrow("outside");
    });

    it("cannot take a private commit from the record it keeps once expired", async () => {
        const kv = new Memory();
        const repo = await Repo.open(kv);
        const head = await commit(repo, branch, "public");
        const secret = await commit(repo, "private", "secret");
        await commit(repo, "private", "more");
        // A peer that knows the commit's record, never what it held.
        const peer = new Memory();
        await applyWire(peer, walkDelta(kv, { want: await repo.branches.get("private") }), { createBranch: "private" });
        await (await Repo.open(peer)).expire({ olderThan: 0, minAge: 0 });
        const child = await commit(await Repo.open(peer), "private", "on top");
        const commits = await Array.fromAsync(walkDelta(peer, { want: child }));
        expect(commits.find((c) => c.hash === secret).expiredRoot).toBeDefined();
        const { remote } = connect(kv);
        await expect(remote.push(branch, head, child, commits)).rejects.toThrow("without its contents");
        await expect(Array.fromAsync(remote.fetch(secret, []))).rejects.toThrow("outside");
    });

    it("separates staging from acceptance, rejects mismatched grants, and disconnects pending calls", async () => {
        const source = new Memory();
        const head = await commit(await Repo.open(source), branch, "one");
        const kv = new Memory();
        const prepare = vi.fn(async () => ({ branch, head }));
        const accept = vi.fn(async () => true);
        const { remote, close } = connect(kv, { prepare, accept });
        await pushBranch(source, remote, branch);
        expect(accept).not.toHaveBeenCalled();
        expect(await remote.prepare()).toEqual({ branch, head });
        expect(await remote.accept({ branch, head: "0".repeat(40) })).toBe(false);
        await expect(remote.accept({ branch: "scratch", head })).rejects.toThrow("outside");
        expect(accept).not.toHaveBeenCalled();
        expect(await remote.accept({ branch, head })).toBe(true);
        expect(accept).toHaveBeenCalledWith({ branch, head });
        for (const peer of [{ ...grant, hubId: "wrong" }, { ...grant, dbId: "other" }]) {
            const other = connect(kv, {}, peer).remote;
            expect(other.id).not.toBe(remote.id);
            await expect(other.listRefs()).rejects.toThrow("wrong exchange grant");
        }
        const pending = remote.listRefs();
        close();
        await expect(pending).rejects.toThrow("disconnected");
        await expect(remote.listRefs()).rejects.toThrow("disconnected");
        expect(connect(kv).remote.id).toBe(remote.id);
    });
});
