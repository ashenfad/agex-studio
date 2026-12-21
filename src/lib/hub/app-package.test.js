import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, vi } from "vitest";
import { buildAppPackage, packageApp } from "./app-package.js";

const info = { hubId: "desk", appId: "planner", databaseId: "events", title: "Calendar" };
const revision = { ...info, revision: "v1" };
const entry = '<html><head></head><body><img src="logo.png"><h1>Planner</h1></body></html>';

it("reads only the approved files from the pinned revision after the branch advances", async () => {
    const store = await Store.open(new Memory());
    const ws = await store.open("one");
    await ws.files.write("app/index.html", entry);
    await ws.files.write("app/logo.png", new Uint8Array([1, 2, 3]));
    await ws.files.write("app/notes.txt", "private notes");
    await ws.files.write("outside.txt", "unrelated");
    const view = await store.resolve("one");
    try {
        await ws.files.write("app/index.html", "newer page");
        expect(ws.head).not.toBe(view.head);
        const read = vi.spyOn(view.files, "read");
        const pkg = await packageApp(view, info, ["app/index.html", "app/logo.png"]);
        expect(read.mock.calls).toEqual([["/workspace/app/index.html"], ["/workspace/app/logo.png"]]);
        expect(pkg).toMatchObject({ ...info, revision: view.head, liveDependencies: [] });
        expect(pkg.page.html).toContain("<h1>Planner</h1>");
        expect(pkg.page.html).toContain('src="agex-asset:0:"');
        expect(pkg.page.assets).toEqual([{ type: "image/png", bytes: new Uint8Array([1, 2, 3]) }]);
        expect(JSON.stringify(pkg)).not.toMatch(/newer page|notes.txt|private notes|unrelated/);
        await expect(packageApp(ws, info, ["app/index.html"])).rejects.toThrow(/pinned/);
        await expect(packageApp(view, info, ["app/index.html", "app/missing.png"])).rejects.toThrow();
        await view.files.attach(`one@${view.head}`, "app/other");
        await expect(packageApp(view, info, ["app/index.html"])).rejects.toThrow(/mounts/);
    } finally {
        await view.close();
        await ws.close();
    }
});

it("packages no ambient options and copies just the visible range of an approved asset", async () => {
    const bytes = new Uint8Array([8, 1, 2, 9]);
    const pkg = await buildAppPackage({ ...revision, grants: ["private"] }, {
        files: { "app/index.html": entry, "app/items.json": "[1]" },
        binaries: { "app/logo.png": bytes.subarray(1, 3) },
        variables: { token: "private" },
        appStorage: { seed: { name: "private" } },
    });
    bytes.fill(0);
    expect(new Uint8Array(pkg.page.assets[0].bytes.buffer)).toEqual(new Uint8Array([1, 2]));
    expect(pkg.page.assets[1].type).toBe("application/json");
    expect(pkg).not.toHaveProperty("grants");
    expect(pkg.page.html).not.toContain('"private"');
    expect(structuredClone(pkg)).toEqual(pkg);
});

it("requires a real app entry and canonical paths", async () => {
    await expect(buildAppPackage(revision, { files: { "app/data.json": "{}" } })).rejects.toThrow(/entry/);
    for (const path of ["index.html", "app/../note", "/workspace/app/a", "app//a", "app/./a", "app/a\\b"]) {
        await expect(buildAppPackage(revision, { files: { "app/index.html": entry, [path]: "oops" } })).rejects.toThrow(/app\//);
    }
});

it("ignores unused import map URLs and the injected Hub bridge", async () => {
    const pkg = await buildAppPackage(revision, {
        files: { "app/main.js": "import './local.js'; agex.db.query('select 1')", "app/local.js": "console.log(1)" },
    });
    expect(pkg.page.html).toContain("https://esm.sh/");
    expect(pkg.liveDependencies).toEqual([]);
});

it("marks external modules, network and Hub services", async () => {
    const pkg = await buildAppPackage(revision, {
        files: {
            "app/main.js": "import { h } from 'preact'; Plotly.newPlot(); fetch('https://example.org'); agex.task({})",
            "app/agex.json": JSON.stringify({ needs: { model: true } }),
        },
    });
    expect(pkg.liveDependencies).toEqual(["External modules", "Plotly", "Network", "Hub model", "Hub tasks"]);
});
