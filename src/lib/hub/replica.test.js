import { MemoryRemote, Repo, cborCodec, getSyncHead, walkDelta } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { MemoryDirectory, openLog } from "@agex-ts/kvsql";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbBranch } from "../app-db.js";
import { DatabaseExchange, syncReplica } from "./replica.js";

const id = "db-0123456789abcdef";
const branch = dbBranch(id);
const opened = [];
afterEach(async () => {
    for (const db of opened.splice(0)) if (!db.closed) await db.close();
});

async function device() {
    const repo = await Repo.open(new Memory(), { codec: "bytes" });
    const options = { repo, dir: new MemoryDirectory(), name: "app.db", branch, epochs: false };
    const log = await openLog(options);
    opened.push(log);
    const db = {
        flush: () => log.flush(),
        info: async () => ({ branch: log.branch, base: log.base }),
        checkpoint: (label) => log.checkpoint(label),
        rebase: (onto, opts) => log.rebase(onto, opts),
    };
    const rows = async () => (await log.query("SELECT title FROM events ORDER BY id")).rows.map((r) => r.title);
    const edit = (title) => log.query("UPDATE events SET title=? WHERE id=1", [title]);
    return { id, repo, db, log, options, rows, edit };
}

async function hub() {
    const host = await device();
    await host.log.query("CREATE TABLE events(id INTEGER PRIMARY KEY NOT NULL, title TEXT)");
    await host.log.query("INSERT INTO events VALUES (1, 'initial')");
    return host;
}

async function install(host) {
    const phone = await device();
    const kv = new Memory();
    const { prepare, accept } = new DatabaseExchange({ ...host, kv });
    const remote = Object.assign(new MemoryRemote(kv, { id: "hub" }), { prepare, accept });
    const sync = () => syncReplica({ ...phone, remote });
    expect(await sync()).toMatchObject({ state: "synced" });
    return { ...phone, remote, sync };
}

describe("installed database", () => {
    it("merges independent edits through a durable Hub, even after losing the acknowledgement", async () => {
        const host = await hub();
        const phone = await install(host);
        const tablet = await install(host);
        await phone.log.query("INSERT INTO events VALUES (2, 'phone')");
        await host.log.query("INSERT INTO events VALUES (3, 'desktop')");
        const accept = phone.remote.accept;
        vi.spyOn(phone.remote, "accept").mockImplementationOnce(async (tip) => {
            expect(await accept(tip)).toBe(true);
            throw new Error("disconnected");
        });
        await expect(phone.sync()).rejects.toThrow("disconnected");
        const head = host.log.base;
        expect(await getSyncHead(phone.repo.store, branch, phone.remote)).not.toBe(head);
        expect(await tablet.sync()).toMatchObject({ state: "synced", head });
        expect(await tablet.rows()).toEqual(["initial", "phone", "desktop"]);
        expect(await phone.sync()).toMatchObject({ state: "synced", head });
        expect(phone.remote.accept).toHaveBeenCalledTimes(1);
        await host.log.close();
        const reopened = await openLog(host.options);
        opened.push(reopened);
        expect(reopened.base).toBe(head);
        expect(reopened.seq).toBe(4);
    });

    it("leaves a raced upload staged and invisible and rebases on the next attempt", async () => {
        const host = await hub();
        const phone = await install(host);
        await phone.edit("phone");
        const accept = phone.remote.accept;
        vi.spyOn(phone.remote, "accept").mockImplementationOnce(async (tip) => {
            await host.log.query("INSERT INTO events VALUES (2, 'desktop')");
            return accept(tip);
        });
        expect(await phone.sync()).toMatchObject({ state: "waiting" });
        expect(await host.rows()).toEqual(["initial", "desktop"]);
        expect(await (await install(host)).rows()).toEqual(await host.rows());
        expect(await phone.sync()).toMatchObject({ state: "synced" });
        expect(await host.rows()).toEqual(["phone", "desktop"]);
    });

    it("moves an offline edit across multiple compacted epochs", async () => {
        const host = await hub();
        const phone = await install(host);
        await phone.edit("phone");
        await host.log.query("INSERT INTO events VALUES (2, 'desktop')");
        await host.log.newEpoch();
        await host.log.newEpoch();
        expect(await phone.sync()).toMatchObject({ state: "synced", moved: true });
        expect(await host.rows()).toEqual(["phone", "desktop"]);
        expect(await (await install(host)).rows()).toEqual(await host.rows());
        expect(await phone.repo.branches.list()).toEqual([host.log.branch]);
    });

    it.each(["row conflict", "schema change"])("keeps local history and its base for a %s", async (reason) => {
        const host = await hub();
        const phone = await install(host);
        const base = phone.log.base;
        await phone.edit("phone");
        if (reason === "row conflict") await host.edit("desktop");
        else await host.log.query("ALTER TABLE events ADD COLUMN date TEXT");
        const result = await phone.sync();
        expect(result).toMatchObject({ state: "rejected", moved: true, base });
        expect(await phone.rows()).toEqual(await host.rows());
        await phone.repo.gc({ minAge: 0 });
        const { checkpoint } = result;
        expect(await phone.repo.mergeBase(checkpoint.commit, base)).toBe(base);
        await phone.log.restore(checkpoint.id);
        expect(await phone.rows()).toEqual(["phone"]);
    });

    it("leaves the original for export when a recovery checkpoint fails", async () => {
        const host = await hub();
        const phone = await install(host);
        await phone.edit("phone");
        await host.edit("desktop");
        await host.log.newEpoch();
        vi.spyOn(phone.db, "checkpoint").mockRejectedValueOnce(new Error("out of space"));
        expect(await phone.sync()).toMatchObject({ state: "blocked", detail: expect.stringContaining("Export") });
        expect(await phone.rows()).toEqual(["phone"]);
        expect(await host.rows()).toEqual(["desktop"]);
        await host.edit("changed");
        expect(await phone.sync()).toMatchObject({ state: "rejected" });
        expect(await phone.rows()).toEqual(["changed"]);
        expect(await phone.repo.branches.list()).toEqual([host.log.branch]);
    });

    it("keeps the live worker's log untouched on malformed changeset uploads", async () => {
        const host = await hub();
        const phone = await install(host);
        const from = host.log.base;
        const copy = await phone.repo.worktree(branch);
        copy.set("entry", new Uint8Array([1, ...cborCodec.encode([[0, 3, 3, 1, new Uint8Array([1])]])]));
        await copy.commit();
        const head = copy.head;
        const commits = walkDelta(phone.repo.store, { want: head, have: [from] });
        expect(await phone.remote.push(branch, from, head, commits)).toBe(true);
        await expect(phone.remote.accept({ branch, head })).rejects.toThrow();
        expect(await host.repo.branches.get(branch)).toBe(from);
        expect(await host.rows()).toEqual(["initial"]);
    });

    it("refuses even an otherwise fast-forward Spoke schema change on both sides", async () => {
        const host = await hub();
        const phone = await install(host);
        await phone.log.query("ALTER TABLE events ADD COLUMN new TEXT");
        expect(await phone.sync()).toMatchObject({ state: "blocked" });
        const head = phone.log.base;
        const from = host.log.base;
        const commits = walkDelta(phone.repo.store, { want: head, have: [from] });
        expect(await phone.remote.push(branch, from, head, commits)).toBe(true);
        await expect(phone.remote.accept({ branch, head })).rejects.toThrow("Only row changes");
        expect(await host.repo.branches.get(branch)).toBe(from);
    });
});
