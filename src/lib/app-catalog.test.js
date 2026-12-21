import { Memory } from "@agex-ts/kvgit/backends/memory";
import { describe, expect, it, vi } from "vitest";
import { appCatalog } from "./app-catalog.js";
import { assetToken } from "./app-assets.js";
import { buildAppPage, reseedAppPage } from "./app-html.js";

const summary = {
    hubId: "home", appId: "a:b", revision: "r1", databaseId: "db1",
    title: "Calendar", liveDependencies: ["weather"],
};

async function fixture() {
    const store = new Memory();
    const connect = async () => store;
    const page = await buildAppPage(
        {
            "app/index.html": '<html><head></head><body><img src="./logo.png"></body></html>',
            "app/data.csv": "a,b",
        },
        {
            workerSources: {},
            appBinaries: { "app/logo.png": new Uint8Array([4, 5]) },
            appStorage: { seed: { source: "host preference" } },
        },
    );
    return { store, connect, apps: appCatalog(connect), pkg: { ...summary, page } };
}

describe("installed app catalog", () => {
    it("opens the compiled page cold, including binary assets and fetch map, without the host's bag", async () => {
        const { apps, connect, pkg } = await fixture();
        expect(await apps.open("home", "a:b")).toBeNull();
        await apps.install({ ...pkg, workspace: "excluded" }, { seed: { view: "day" } });
        pkg.page.assets[0].bytes[0] = 9;

        const cold = appCatalog(connect);
        expect(await cold.list()).toEqual([summary]);
        const { page, ...row } = await cold.open("home", "a:b");
        expect(row).toEqual(summary);
        expect(page.assets[0].bytes).toEqual(new Uint8Array([4, 5]));
        expect(page.html).toContain(`"data.csv":"${assetToken(1)}"`);
        expect(page.html).not.toContain("host preference");
        const seed = await cold.preferences("home", "a:b");
        const launched = reseedAppPage(page, { seed, writeable: true });
        expect(launched.html).toContain(launched.storageShim);
        expect(launched.storageShim).toContain('"view":"day"');
        expect(page.html).not.toContain('"view":"day"');
    });

    it("keeps preferences per installation, including an intentionally emptied bag across upgrades", async () => {
        const { apps, pkg } = await fixture();
        await apps.install(pkg, { seed: { view: "week" } });
        await apps.install({ ...pkg, hubId: "home:a", appId: "b" }, { seed: { view: "month" } });
        const special = { ["__proto__"]: "1", __proto_: "2" };
        await apps.savePreferences("home", "a:b", special);
        expect(await apps.preferences("home", "a:b")).toEqual(special);
        await apps.savePreferences("home", "a:b", {});
        await apps.install({ ...pkg, title: "Agenda", revision: "r2" }, { expectedRevision: "r1", seed: { view: "year" } });
        expect(await apps.preferences("home", "a:b")).toEqual({});
        expect(await apps.preferences("home:a", "b")).toEqual({ view: "month" });
        expect(await apps.open("home", "a:b")).toMatchObject({ title: "Agenda", databaseId: "db1" });
        await expect(apps.savePreferences("home", "a:b", { view: 1 })).rejects.toThrow(/Invalid/);
        await expect(apps.savePreferences("home", "unknown", {})).rejects.toThrow(/not installed/);
    });

    it("keeps the last working revision when validation or the commit fails", async () => {
        const { apps, store, pkg } = await fixture();
        await apps.install(pkg, { seed: { theme: "light" } });
        const before = await apps.open("home", "a:b");
        const next = { ...pkg, revision: "r2", title: "New" };
        const options = { expectedRevision: "r1" };
        await expect(apps.install(next)).rejects.toThrow(/changed/);
        await expect(apps.install({ ...next, databaseId: "other" }, options)).rejects.toThrow(/database/);
        await expect(apps.install({ ...next, page: { ...pkg.page, html: "oops" } }, options)).rejects.toThrow(/shim/);
        vi.spyOn(store, "casMany").mockRejectedValueOnce(new Error("quota"));
        await expect(apps.install(next, options)).rejects.toThrow(/quota/);
        expect(await apps.open("home", "a:b")).toEqual(before);
        expect(await apps.preferences("home", "a:b")).toEqual({ theme: "light" });
        await apps.install(next, options);
        await expect(apps.install(pkg, { expectedRevision: "r2" })).rejects.toThrow(/already installed/);
    });

    it("admits only one of two simultaneous upgrades against the same pin", async () => {
        const { apps, connect, pkg } = await fixture();
        await apps.install(pkg);
        const results = await Promise.allSettled([apps, appCatalog(connect)].map((tab, i) =>
            tab.install({ ...pkg, revision: "new" + i, page: { ...pkg.page, html: pkg.page.html + i } }, { expectedRevision: "r1" })));
        const winner = results.findIndex((r) => r.status === "fulfilled");
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const current = await apps.open("home", "a:b");
        expect(current.revision).toBe("new" + winner);
        expect(current.page.html.endsWith(String(winner))).toBe(true);
    });
});
