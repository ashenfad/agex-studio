import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Repo } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { connect } from "@agex-ts/kvsql/client";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { openDeviceDb, withDbLock } from "./device-db.js";

vi.mock("@agex-ts/kvsql/client", () => ({ connect: vi.fn() }));
vi.mock("./device-db-worker.js?worker&url", () => ({ default: "/worker.js" }));

const home = { hubId: "home", databaseId: "db-1" };
let uninstall;
beforeEach(() => {
    uninstall = installLocks(new FakeLocks());
    vi.spyOn(IndexedDB, "open").mockImplementation(async ({ dbName }) => ({ dbName, close: vi.fn() }));
    vi.spyOn(Repo, "open").mockImplementation(async (store, { codec }) => ({ store, codec }));
    vi.stubGlobal("Worker", class {
        terminate = vi.fn();
        constructor() { queueMicrotask(() => this.onmessage({ data: "ready" })); }
    });
    connect.mockReset().mockImplementation((worker, config) => ({
        worker, config, info: vi.fn(async () => ({})), close: vi.fn(async () => {}),
    }));
});

afterEach(() => {
    uninstall();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it("isolates the worker, lock and byte log by both names, preserving only the Hub's branch", async () => {
    const a = await openDeviceDb(home);
    const b = await openDeviceDb({ ...home, hubId: "office" });
    const c = await openDeviceDb({ ...home, databaseId: "db-2" });
    expect(new Set([a, b, c].map((d) => d.db.config.id)).size).toBe(3);
    for (const { id, repo, db, close } of [a, b, c]) {
        expect(db.config.id).not.toBe(id);
        expect(db.config).toMatchObject({ branch: "db/" + id + "/0", indexedDB: db.config.id, epochs: false });
        expect(repo).toMatchObject({ codec: "bytes", store: { dbName: db.config.id } });
        await close();
    }
    await expect(openDeviceDb({ ...home, databaseId: "a/b" })).rejects.toThrow("Invalid database");
    const again = await openDeviceDb(home);
    expect(again.db.config).toEqual(a.db.config);
    await again.close();
});

it("shares opens and drains pending operations before closing the last handle", async () => {
    const [a, b] = await Promise.all([openDeviceDb(home), openDeviceDb(home)]);
    expect(a.db).toBe(b.db);
    expect(a.repo).toBe(b.repo);
    const hold = Promise.withResolvers();
    const started = Promise.withResolvers();
    const order = [];
    const first = a.exclusive(async () => {
        started.resolve();
        await hold.promise;
        order.push("sync");
    });
    await started.promise;
    const second = b.exclusive(() => order.push("query"));
    const closing = Promise.all([a.close(), a.close(), b.close()]);
    await expect(a.exclusive(() => {})).rejects.toThrow("closed");
    expect(order).toEqual([]);
    expect(a.db.close).not.toHaveBeenCalled();
    hold.resolve();
    await Promise.all([first, second, closing]);
    expect(order).toEqual(["sync", "query"]);
    expect(a.db.close).toHaveBeenCalledOnce();
    expect(a.db.worker.terminate).toHaveBeenCalledOnce();
    expect(a.repo.store.close).toHaveBeenCalledOnce();
});

it("releases failed opens and failed operations for a retry", async () => {
    const close = vi.fn(async () => {});
    connect.mockReturnValueOnce({ info: async () => { throw new Error("no space"); }, close });
    await expect(openDeviceDb(home)).rejects.toThrow("no space");
    expect(close).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0][0].terminate).toHaveBeenCalledOnce();
    expect((await IndexedDB.open.mock.results[0].value).close).toHaveBeenCalledOnce();
    const retry = await openDeviceDb(home);
    await retry.close();
    await expect(withDbLock("host:db-1", () => { throw new Error("failed"); })).rejects.toThrow("failed");
    expect(await withDbLock("host:db-1", () => 42)).toBe(42);
});
