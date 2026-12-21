import { afterEach, expect, it, vi } from "vitest";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { appCatalog, installedApps } from "../app-catalog.js";
import { buildAppPage } from "../app-html.js";
import { openDeviceDb } from "./device-db.js";
import { syncReplica } from "./replica.js";
import { installation } from "./installation.js";

vi.mock("./device-db.js", () => ({ openDeviceDb: vi.fn() }));
vi.mock("./replica.js", () => ({ syncReplica: vi.fn() }));
vi.mock("./exchange.js", () => ({ exchangeRemote: () => ({ close: vi.fn() }) }));

afterEach(() => vi.restoreAllMocks());

async function fixture() {
    const store = new Memory();
    const catalog = appCatalog(async () => store);
    for (const key of ["install", "list", "open"]) vi.spyOn(installedApps, key).mockImplementation(catalog[key]);
    const info = { base: "confirmed", pendingCount: 0, schemaVersion: 1 };
    openDeviceDb.mockResolvedValue({
        id: "db", repo: { store: new Memory() }, exclusive: async fn => fn(),
        db: { info: async () => info, checkpoints: async () => [] }, close: vi.fn(),
    });
    const page = await buildAppPage({ "app/index.html": "<h1>Calendar</h1>" });
    const pkg = {
        hubId: "home", appId: "cal", databaseId: "db", title: "Calendar",
        revision: "one", schemaVersion: 1, liveDependencies: [], page,
    };
    const app = await installation(pkg);
    app.connect({});
    syncReplica.mockResolvedValue({ state: "synced", head: "confirmed" });
    await app.install(pkg, { seed: { mode: "week" } });
    return { app, pkg, info, catalog };
}

it("pins only complete, matching offers and requires an explicit upgrade", async () => {
    const { app, pkg, info, catalog } = await fixture();
    const next = { ...pkg, revision: "two", schemaVersion: 2 };
    const options = { expectedRevision: "one" };
    syncReplica.mockClear();
    await expect(app.install(next)).rejects.toThrow(/revision/);
    await expect(app.install({ ...next, hubId: "other" }, options)).rejects.toThrow(/match/);
    await expect(app.install({ ...next, page: {} }, options)).rejects.toThrow();
    expect(syncReplica).not.toHaveBeenCalled();
    await expect(app.install(next, options)).rejects.toThrow(/schema/);
    info.schemaVersion = 2;
    expect(await app.status()).toMatchObject({ installed: { revision: "one" }, upgradeRequired: true });
    await expect(app.play({})).rejects.toThrow(/Update/);
    await app.install(next, options);
    expect(await catalog.preferences("home", "cal")).toEqual({ mode: "week" });
    expect(await app.status()).toMatchObject({ installed: { revision: "two" }, upgradeRequired: false });
    await app.close();
});

it("reports pending rows, failed acceptance and rejected edits without claiming sync", async () => {
    const { app, info } = await fixture();
    const { lastSync } = await app.status();
    expect(lastSync).toBeGreaterThan(0);
    info.pendingCount++;
    expect((await app.status()).confirmed).toBe(false);
    info.pendingCount = 0;
    info.base = "proposal";
    syncReplica.mockRejectedValueOnce(new Error("Lost receipt"));
    await expect(app.sync()).rejects.toThrow("Lost receipt");
    expect(await app.status()).toMatchObject({ confirmed: false, lastSync });
    syncReplica.mockResolvedValueOnce({ state: "rejected", detail: "Recover from checkpoint" });
    await app.sync();
    expect(await app.status()).toMatchObject({ confirmed: false, lastSync, warning: "Recover from checkpoint" });
    await app.close();
});
