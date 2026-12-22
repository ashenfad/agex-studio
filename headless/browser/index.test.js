import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serveApps } from "../apps/apps-page.mjs";
import { createManagedBrowser } from "./index.js";
import { dialPublic } from "./proxy.js";

it("rejects unsupported actions and missing grants before browser startup", async () => {
    const hub = createManagedBrowser({ executablePath: "/absent" });
    const [test, browse] = hub.tools({});
    for (const [tool, args] of [
        [browse, { actions: [{ open: "https://example.org" }] }],
        [browse, { actions: [{ click: 1 }] }],
        [test, { live: true, actions: [{ read: "#status" }] }],
        [test, { actions: "read" }],
    ]) {
        const result = await tool.call(args);
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/unsupported|granted|test without live|a list/);
    }
    await hub.close();
});

/** A session holding `files` as its app. */
const appOf = (files) => ({
    files: {
        list: async () => Object.keys(files),
        read: async (path) => Buffer.from(files[path.slice("/workspace/app/".length)]),
    },
    cache: { get: async (key) => ({ key, bytes: new Uint8Array([1, 2]) }) },
});

describe.runIf(process.env.CHROME)("test_app", () => {
    let hub;
    const closed = vi.fn();
    const reach = {
        variables: async () => ({ PLACE: "Hub" }),
        database: vi.fn(async ({ empty }) => ({
            query: async (sql) => {
                if (sql === "bad") throw Object.assign(new Error("no such table: t"), { name: "SqliteError" });
                return { rows: [{ empty: String(empty) }], changes: 0 };
            },
            close: async () => closed(),
        })),
        task: async ({ inputs }) => ({ said: inputs.word }),
        model: async (call, { onEvent, signal }) => {
            onEvent({ kind: "text", text: "a" });
            onEvent({ kind: "text", text: "b" });
            await new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        },
    };
    beforeAll(() => { hub = createManagedBrowser({ executablePath: process.env.CHROME, serveApps }); });
    afterAll(() => hub?.close());
    const run = (files, args, options) => hub.tools({ ws: appOf(files), reach })[0].call(args, options);

    it("runs the app as its preview does, fresh each call", async () => {
        const app = {
            "index.html": '<p id="count"></p><button>add</button><script type="module" src="./main.js"></script>',
            "main.js": `let count = Number(localStorage.getItem("count") || 0);
                const show = () => document.getElementById("count").innerText = count + " @ " + innerWidth + " " + window.env.PLACE;
                show();
                document.querySelector("button").onclick = () => { localStorage.setItem("count", ++count); show(); };`,
        };
        const result = await run(app, { viewport: "mobile", actions: [
            { click: "button" }, { reload: true }, { read: "#count" }, { assert: "false", message: "later", soft: true }, { screenshot: true },
        ] });
        expect(result.text).toContain("1 @ 390 Hub");
        expect(result.text).toContain("1 soft assert failed");
        expect(result.images[0].data).toMatch(/^iVBOR|^UklGR/);
        expect((await run(app, { actions: [{ read: "#count" }] })).text).toContain("0 @ 800 Hub");
        expect(reach.database).not.toHaveBeenCalled();
    }, 40000);

    it("gives the app a copy of its database, the cache and its agent, and refuses its frame anything else", async () => {
        const result = await run({ "index.html": "<p>App</p>" }, { fresh: true, actions: [
            { eval: "agex.db.query('SELECT 1').then((r) => r.rows[0].empty)", label: "db" },
            { eval: "agex.db.query('bad').catch((e) => e.name + ': ' + e.message)", label: "bad" },
            { eval: "getCacheValue('x').then((v) => v.key + v.bytes.length)", label: "cache" },
            { eval: "agex.task({ name: 'echo', description: 'Echo', inputs: { word: 'string' }, output: { said: 'string' } })({ word: 'hi' }).then((r) => r.said, (e) => e.message)", label: "task" },
            { eval: "window.hubCall({ id: 9, kind: 'db', args: { op: 'query', args: ['SELECT 1'] } }).then((r) => r.error.message)", label: "frame" },
        ] });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain('[db] → "true"');
        expect(result.text).toContain('[bad] → "SqliteError: no such table: t"');
        expect(result.text).toContain('[cache] → "x2"');
        expect(result.text).toContain('[task] → "hi"');
        expect(result.text).toContain('[frame] → "Refused"');
        expect(closed).toHaveBeenCalledTimes(1);
    }, 40000);

    it("answers with stand-ins, says what failed, and stops when told", async () => {
        const app = { "index.html": "<p>App</p>" };
        const result = await run(app, {
            standIns: [{ url: "https://api.example.com/v1", json: { temp: 21 } }],
            actions: [{ eval: "fetch('https://api.example.com/v1').then((r) => r.json()).then((r) => r.temp)" }, { click: "#gone", timeout: 100 }],
        });
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/→ 21[\s\S]*#gone/);
        const stop = new AbortController();
        const stopped = run(app, { actions: [{ wait: 60000 }] }, { signal: stop.signal });
        setTimeout(() => stop.abort(new Error("stopped by the person")), 1500);
        await expect(stopped).rejects.toThrow("stopped by the person");
    }, 40000);
});

describe.runIf(process.env.CHROME)("real pages", () => {
    // Sites served here, and a server on loopback that no page may reach.
    const root = process.env.CHROME && mkdtempSync(join(tmpdir(), "hub-browser-"));
    const seen = [];
    const reached = [];
    let site, canary, hub, port;
    let sites = ["example.org"];
    const pages = {
        "example.org/": () => `<title>Scores</title><link rel="stylesheet" href="https://cdn.test/site.css"><div id="app">Loading</div><script src="https://cdn.test/site.js"></script>`,
        "example.org/probe": () => `<title>Probe</title><div id="out"></div><script>
            const at = ["http://127.0.0.1:${port}/", "http://localhost:${port}/", "https://127.0.0.1:${port}/", "https://localhost/", "http://[::1]:${port}/", "http://0.0.0.0:${port}/", "https://192.168.1.1/"];
            const tries = at.map((url) => fetch(url, { mode: "no-cors" }).then(() => "REACHED " + url, () => "no"));
            tries.push(new Promise((done) => { const s = new WebSocket("ws://127.0.0.1:${port}/"); s.onopen = () => done("REACHED ws"); s.onerror = () => done("no"); }));
            for (const url of at) document.body.append(Object.assign(new Image(), { src: url }), Object.assign(document.createElement("iframe"), { src: url }));
            Promise.all(tries).then((all) => { out.textContent = "tried " + all.join(" "); });</script>`,
        "example.org/away": () => ({ location: "https://other.test/secret" }),
        "example.org/hops": () => ({ location: "https://example.org/away" }),
        "example.org/leaves": () => `<title>Leaves</title>Still here<script>setTimeout(() => { location = "https://other.test/scripted"; }, 50);</script>`,
        "example.org/popup": () => `<title>Popup</title>Opener<script>open("https://other.test/popup"); open("/popped");</script>`,
        "example.org/ticks": () => `<title>Ticks</title><iframe src="https://frame.test/"></iframe><script>setInterval(() => fetch("/tick"), 50);</script>`,
        "example.org/spin": () => `<title>Spin</title><p style="height: 5000px">Spin</p><script>onscroll = () => { for (;;); };</script>`,
        "frame.test/": () => `<script>setInterval(() => fetch("/tick"), 50);</script>`,
        "example.org/missing": () => null,
        "cdn.test/site.js": () => `setTimeout(() => { app.textContent = "Blazers 112, Lakers 104"; }, 300);`,
        "cdn.test/site.css": () => "body { background: rgb(1, 2, 3); }",
    };

    beforeAll(async () => {
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org", "-keyout", join(root, "key"), "-out", join(root, "cert")], { stdio: "ignore" });
        site = createServer({ key: readFileSync(join(root, "key")), cert: readFileSync(join(root, "cert")) }, (request, response) => {
            const at = request.headers.host + request.url;
            seen.push(at);
            const page = pages[at]?.() ?? null;
            if (page?.location) return response.writeHead(302, page).end();
            response.writeHead(page === null ? 404 : 200, { "content-type": at.endsWith(".js") ? "text/javascript" : at.endsWith(".css") ? "text/css" : "text/html" }).end(page ?? "Not here");
        });
        canary = createHttp((request, response) => { reached.push(request.url); response.end("private"); });
        canary.on("upgrade", (request, socket) => { reached.push("ws"); socket.destroy(); });
        await Promise.all([site, canary].map((s) => new Promise((resolve) => s.listen(0, "127.0.0.1", resolve))));
        port = canary.address().port;
        hub = createManagedBrowser({
            executablePath: process.env.CHROME, args: ["--ignore-certificate-errors"], resolve: async () => {},
            dial: (host) => host === "example.org" || host.endsWith(".test") ? connect(site.address().port, "127.0.0.1") : dialPublic(host),
        });
    }, 30000);
    afterAll(async () => {
        await hub?.close();
        for (const server of [site, canary]) { server?.closeAllConnections(); server?.close(); }
        rmSync(root, { recursive: true, force: true });
    });
    const tab = () => hub.tools({ allowedSites: () => sites })[1];
    const visit = (browser, path, ...rest) => browser.call({ actions: [{ open: "https://example.org" + path }, ...rest] });

    it("runs a page's scripts and styles from other sites, and reads what they draw", async () => {
        const result = await visit(tab(), "/", { read: true }, { screenshot: true }, { tabs: true });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain("Blazers 112, Lakers 104");
        expect(result.text).toContain("tab 1: Scores · https://example.org/");
        expect(result.images[0].data).toMatch(/^iVBOR/);
        expect(seen).toContain("cdn.test/site.css");
    }, 30000);

    it("reaches nothing on this machine or its network", async () => {
        const result = await visit(tab(), "/probe", { read: true });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain("tried no no no no no no no no");
        expect(reached).toEqual([]);
    }, 30000);

    it("stops a tab at a site that isn't allowed, before it's asked anything", async () => {
        const browser = tab();
        for (const path of ["/away", "/hops"]) {
            const result = await visit(browser, path);
            expect(result.isError).toBe(true);
            expect(result.text).toContain("went on to https://other.test");
        }
        const left = await visit(browser, "/leaves", { read: true });
        expect(left.text).toContain("Still here");
        expect(left.text).toContain("It tried to leave: the page went on to https://other.test");
        expect((await browser.call({ tab: 3, actions: [{ goto: "https://other.test/" }] })).text).toContain("granted");
        await visit(browser, "/popup", { read: true });
        expect(seen.filter((at) => at.startsWith("other.test") || at.endsWith("/popped"))).toEqual([]);
        sites = ["example.org", "other.test"];
        expect((await visit(browser, "/away")).text).toContain("https://other.test/secret (HTTP 404)");
        sites = ["example.org"];
        expect((await browser.call({ actions: [{ tabs: true }] })).text).not.toContain("other.test");
    }, 40000);

    it("keeps a session's tabs its own, and closes them with the grant", async () => {
        const [one, two] = [tab(), tab()];
        expect((await visit(one, "/missing")).text).toContain("(HTTP 404)");
        expect((await two.call({ tab: 1, actions: [{ read: true }] })).text).toContain("no such tab");
        sites = [];
        expect((await one.call({ tab: 1, actions: [{ read: true }] })).isError).toBe(true);
        sites = ["example.org"];
        expect((await one.call({ tab: 1, actions: [{ read: true }] })).text).toContain("no such tab");
    }, 30000);

    it("stops a page between calls", async () => {
        const browser = tab();
        const ticks = () => ["example.org/tick", "frame.test/tick"].map((tick) => seen.filter((at) => at === tick).length);
        await visit(browser, "/ticks", { read: true });
        expect(Math.min(...ticks())).toBeGreaterThan(2);
        await new Promise((resolve) => setTimeout(resolve, 300));
        const rested = ticks();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(ticks()).toEqual(rested);
        const again = await browser.call({ tab: 1, actions: [{ read: true }, { screenshot: true }] });
        expect(again.isError, again.text).toBe(false);
        ticks().forEach((count, i) => expect(count).toBeGreaterThan(rested[i]));
    }, 30000);

    it("closes a page that hangs when the call is stopped", async () => {
        const browser = tab();
        await visit(browser, "/spin");
        const started = Date.now();
        const stopping = browser.call({ tab: 1, actions: [{ scroll: "down" }, { read: true }] }, { signal: AbortSignal.timeout(2500) });
        await expect(stopping).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(6000);
        expect((await browser.call({ actions: [{ tabs: true }] })).text).toContain("none open");
        expect((await visit(browser, "/", { read: true })).text).toContain("Blazers");
    }, 30000);
});
