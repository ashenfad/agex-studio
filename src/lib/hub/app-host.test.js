import { Repo } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { MemoryDirectory, openLog } from "@agex-ts/kvsql";
import { connect } from "@agex-ts/kvsql/client";
import { Store } from "@agex-ts/world";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AppDbs, appDbs } from "../app-db-clients.js";
import { ensureDb, nameDb, newDbId, dbBranch } from "../app-db.js";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { hostSessionDatabase, serveAppDatabase } from "./app-host.js";
import { exchangeRemote } from "./exchange.js";
import { hubIdentity } from "./identity.js";
import { syncReplica } from "./replica.js";

let store, grant, tip, raw, locks, uninstall;
const cleanup = [];
vi.mock("../store.js", () => ({ openStore: async () => store }));
vi.mock("@agex-ts/kvsql/client", () => ({ connect: vi.fn() }));

beforeEach(async () => {
    locks = new FakeLocks();
    uninstall = installLocks(locks);
    vi.stubGlobal("Worker", class {});
    store = await Store.open(new Memory());
    const session = "s-" + crypto.randomUUID();
    await store.repo.branches.create(session);
    const { id: databaseId, branch } = await ensureDb(store, session);
    grant = { session, hubId: (await hubIdentity()).id, databaseId };
    const wt = await store.repo.worktree(branch, { create: true });
    wt.set("seed", "initial");
    await wt.commit();
    tip = { branch, head: await store.repo.branches.get(branch) };
    raw = client();
    connect.mockReturnValue(raw);
});

function client() {
    return {
        flush: vi.fn(async () => {}),
        info: vi.fn(async () => ({ branch: tip.branch, base: tip.head })),
        query: vi.fn(async () => "local"),
        transaction: vi.fn(async () => "other"),
        call: vi.fn(async () => "procedure"),
        close: vi.fn(async () => {}),
    };
}

afterEach(async () => {
    for (const stop of cleanup.splice(0)) await stop();
    await appDbs.release(grant.session);
    uninstall();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
});

async function peer(options = grant, host) {
    const { port1, port2 } = new MessageChannel();
    cleanup.push(() => port2.close());
    const close = host ? serveAppDatabase(port1, { ...options, ...host }) : await hostSessionDatabase(port1, options);
    const notices = [];
    port2.addEventListener("message", ({ data }) => {
        if (data.type === "changed") notices.push(data);
    });
    cleanup.push(close);
    return Object.assign(exchangeRemote(port2, { hubId: options.hubId, dbId: options.databaseId }), { notices });
}

it("checks the host-selected session and registry before opening a worker", async () => {
    for (const invalid of [
        { hubId: "other" }, { session: "missing" }, { session: grant.session + ".child" },
        { databaseId: newDbId() }, { databaseId: null },
    ]) await expect(peer({ ...grant, ...invalid })).rejects.toThrow("grant");
    expect(connect).not.toHaveBeenCalled();
});

it("releases the worker if the port closes while opening the grant", async () => {
    const { port1, port2 } = new MessageChannel();
    cleanup.push(() => port2.close());
    const dbFor = appDbs.dbFor.bind(appDbs);
    vi.spyOn(appDbs, "dbFor").mockImplementationOnce(async (...args) => {
        const db = await dbFor(...args);
        port1.dispatchEvent(new Event("close"));
        return db;
    });
    await expect(hostSessionDatabase(port1, grant)).rejects.toThrow("disconnected");
    expect(raw.close).toHaveBeenCalledOnce();
    expect(appDbs.held().has(grant.databaseId)).toBe(false);
});

it("rejects a cached client pointing to an earlier database", async () => {
    await appDbs.dbFor(grant.session);
    const id = newDbId();
    await nameDb(store, grant.session, { id, branch: dbBranch(id) });
    await expect(peer({ ...grant, databaseId: id })).rejects.toThrow("client");
    expect(raw.flush).not.toHaveBeenCalled();
    expect(appDbs.held().get(grant.databaseId)).toEqual([grant.session]);
});

it("isolates staging per port and releases only that port's lease on disconnect", async () => {
    const first = await peer();
    const second = await peer();
    const preview = await appDbs.dbFor(grant.session);
    expect(await first.prepare()).toEqual(tip);
    expect(await second.listRefs()).toEqual([]);
    expect(await second.prepare()).toEqual(tip);
    expect(await first.deleteBranch(tip.branch, tip.head)).toBe(true);
    expect(await second.listRefs()).toEqual([tip]);
    first.close();
    second.close();
    await vi.waitFor(() => expect(appDbs.held().get(grant.databaseId)).toEqual([grant.session]));
    expect(await preview.query("SELECT 1")).toBe("local");
    expect(raw.close).not.toHaveBeenCalled();
});

it("serializes each prepare and accept with preview, agent and other-tab writes, leaving the port idle between them", async () => {
    const preview = await appDbs.dbFor(grant.session);
    const remote = await peer();
    const other = client();
    connect.mockReturnValueOnce(other);
    const tab = new AppDbs({ start: async () => ({}) });
    const elsewhere = await tab.dbFor(grant.session);
    cleanup.push(() => tab.release(grant.session));

    for (const operation of [() => remote.prepare(), () => remote.accept(tip)]) {
        const entered = Promise.withResolvers();
        const hold = Promise.withResolvers();
        raw.flush.mockImplementationOnce(() => {
            entered.resolve();
            return hold.promise;
        });
        const result = operation();
        await entered.promise;
        const writes = [preview.query("INSERT ..."), elsewhere.transaction([]), preview.call("put")];
        try {
            expect((await locks.query()).pending).toHaveLength(3);
            expect(raw.query).not.toHaveBeenCalled();
            expect(other.transaction).not.toHaveBeenCalled();
            expect(raw.call).not.toHaveBeenCalled();
        } finally {
            hold.resolve();
        }
        expect(await result).toBeTruthy();
        expect(await Promise.all(writes)).toEqual(["local", "other", "procedure"]);
        expect((await locks.query()).held).toEqual([]);
        vi.clearAllMocks();
    }
});

it("sends data-free hints for successful writes in other tabs only to ports serving that database", async () => {
    const phone = await peer();
    const session = "s-" + crypto.randomUUID();
    await store.repo.branches.create(session);
    const { id } = await ensureDb(store, session);
    const unrelated = await peer({ ...grant, session, databaseId: id });
    const tab = new AppDbs({ start: async () => ({}) });
    cleanup.push(() => tab.release(grant.session));
    const local = await tab.dbFor(grant.session);
    await local.query("SELECT * FROM events");
    await local.transaction([["SELECT 1"]]);
    await local.call("kv.get");
    raw.call.mockResolvedValueOnce(false);
    await local.call("kv.cas");
    raw.query.mockRejectedValueOnce(new Error("refused"));
    await expect(local.query("DROP TABLE events")).rejects.toThrow("refused");
    await local.query("ALTER TABLE events ADD title TEXT");
    await local.transaction([["INSERT INTO events VALUES (?)", ["private"]]]);
    await local.call("kv.set");
    await vi.waitFor(() => expect(phone.notices).toEqual(Array(3).fill({ type: "changed" })));
    expect(unrelated.notices).toEqual([]);
});

it("notifies other devices after durable acceptance without echoing a sync back to its sender", async () => {
    const device = async () => {
        const repo = await Repo.open(new Memory(), { codec: "bytes" });
        const log = await openLog({ repo, branch: tip.branch, dir: new MemoryDirectory(), name: "app.db" });
        cleanup.push(() => log.close());
        const db = {
            info: async () => ({ branch: log.branch, base: log.base }),
            flush: () => log.flush(),
            rebase: (head, options) => log.rebase(head, options),
        };
        return { repo, log, db };
    };
    const host = await device();
    const phone = await device();
    await host.log.query("CREATE TABLE events (id INTEGER PRIMARY KEY NOT NULL, title TEXT)");
    const remote = await peer(grant, host);
    const tablet = await peer(grant, host);
    expect(await remote.accept(await remote.prepare())).toBe(true);
    const sync = () => syncReplica({ ...phone, id: grant.databaseId, remote });
    expect((await sync()).state).toBe("synced");
    await phone.log.query("INSERT INTO events VALUES (1, 'Lunch')");
    expect((await sync()).state).toBe("synced");
    await vi.waitFor(() => expect(tablet.notices).toEqual([{ type: "changed" }]));
    expect(remote.notices).toEqual([]);
    expect((await host.log.query("SELECT * FROM events")).rows).toEqual([{ id: 1, title: "Lunch" }]);
});

it("keeps worker results and port replies intact when notices are unavailable", async () => {
    vi.stubGlobal("BroadcastChannel", class {
        constructor() { throw new Error("blocked"); }
    });
    const phone = await peer();
    const local = await appDbs.dbFor(grant.session);
    expect(await local.query("INSERT INTO events VALUES (1)")).toBe("local");
    expect(await phone.prepare()).toEqual(tip);
    expect(await phone.accept(tip)).toBe(true);
});
