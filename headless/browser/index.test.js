import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer as createHttp } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serveApps } from "../apps/apps-page.mjs";
import { BrowserHost, STUB } from "../../src/lib/browser-host.js";
import { createManagedBrowser } from "./index.js";
import { browserOf } from "./tabs.js";
import { dialPublic } from "./proxy.js";

it("rejects unsupported actions and missing grants before browser startup", async () => {
    const hub = createManagedBrowser({ executablePath: "/absent" });
    const [test, browse] = hub.tools({});
    for (const [tool, args] of [
        [browse, { actions: [{ open: "https://example.org" }] }],
        [browse, { actions: [{ open: "http://example.org" }] }],
        [browse, { actions: [{ handoff: "log in" }] }],
        [browse, { actions: [{ click: 1 }] }],
        [test, { live: true, actions: [{ read: "#status" }] }],
        [test, { actions: "read" }],
    ]) {
        const result = await tool.call(args);
        expect(result.isError).toBe(true);
        expect(result.text).toMatch(/no grant|only https|does one thing|can't hand a tab|no tab|test without live|a list/);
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

// Chrome doesn't always close when asked. Playwright ends it after 30 s.
const CLOSE_MS = 40_000;

if (!process.env.CHROME) console.warn("Skipping the tests that need a browser. To run them: pnpm hub:check browser");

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
    afterAll(() => hub?.close(), CLOSE_MS);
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
        // the first to run builds the page the rest share, slow on a busy machine
    }, 120000);

    it("saves mixed PNG and JPEG captures even when an assertion ends the test", async () => {
        const ws = appOf({ "index.html": '<button onclick="this.textContent = 2">1</button>' });
        ws.root = "/workspace";
        ws.files.write = vi.fn();
        const result = await hub.tools({ ws, reach })[0].call({ actions: [
            { screenshot: true, path: "shots/before.png" },
            { screenshot: "button", path: "shots/before.jpeg" },
            { screenshot: "button", grid: "states", path: "shots/states.JPG" },
            { screenshot: "button", grid: "states" },
            { startRecording: "button", path: "shots/flow.jpg" },
            { click: "button" }, { wait: 400 }, { assert: "false", message: "failed step" },
        ] });
        expect(result.isError, result.text).toBe(true);
        expect(result.text).toMatch(/grid recording: \d+ frames .*ms/);
        expect(result.text).toContain("failed step");
        expect(result.images).toHaveLength(4);
        for (const image of result.images) expect(image.data).toMatch(/^iVBOR|^UklGR/);
        const saved = ws.files.write.mock.calls.map(([path, bytes]) => [path, Buffer.from(bytes).toString("hex", 0, 3)]);
        expect(saved).toEqual([
            ["/workspace/shots/before.png", "89504e"],
            ["/workspace/shots/before.jpeg", "ffd8ff"],
            ["/workspace/shots/states.JPG", "ffd8ff"],
            ["/workspace/shots/flow.jpg", "ffd8ff"],
        ]);
    }, 120000);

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

    it("says what drew an app's WebGL, and shows it", async () => {
        const shade = "const c = document.querySelector('canvas'), gl = c.getContext('webgl2', { preserveDrawingBuffer: true });"
            + "gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);";
        const drawn = await run({ "index.html": `<canvas></canvas><script>${shade}</script>` }, { actions: [
            { eval: "gl.readPixels(9, 9, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, window.px = new Uint8Array(4)) ?? [...px].join()", label: "pixel" }, { screenshot: "canvas" },
        ] });
        expect(drawn.isError, drawn.text).toBe(false);
        expect(drawn.text).toContain('[pixel] → "255,0,0,255"');
        expect(drawn.images).toHaveLength(1);
        expect(drawn.text).toMatch(process.platform === "darwin" ? /WebGL was drawn by .*Metal/ : /WebGL was drawn by /);
        expect((await run({ "index.html": "<canvas></canvas>" }, { actions: [] })).text).not.toMatch(/WebGL/);
    }, 40000);

    it("logs what a test's 3D canvases were and what the browser held after", async () => {
        const lines = [];
        const mine = createManagedBrowser({ executablePath: process.env.CHROME, serveApps, log: { write: (kind, entry) => lines.push({ kind, ...entry }) } });
        try {
            const [test] = mine.tools({ ws: Object.assign(appOf({ "index.html": `<canvas id="a" width="640" height="480"></canvas><canvas id="b"></canvas><script>
                for (const canvas of [a, b]) for (let i = 0; i < 2; i++) canvas.getContext("webgl").clear(16384);</script>` }), { session: "drawing" }), reach });
            expect((await test.call({ actions: [{ wait: 100 }] })).isError).toBe(false);
            await vi.waitFor(() => expect(lines).toHaveLength(1), 10_000);
            expect(lines[0]).toMatchObject({ kind: "test", session: "drawing", canvases: 2, largest: "640×480", open: 0 });
            expect(lines[0].after).toBeGreaterThan(1e6);
            expect([...mine.pids.values()]).toEqual(["tests"]);
        } finally { await mine.close(); }
        expect(lines.at(-1)).toMatchObject({ kind: "closed", why: "stopping", pages: 1 });
    }, 60_000);

    it("has no key for a request that needs one", async () => {
        const app = {
            "index.html": "<p>App</p>",
            "agex.json": JSON.stringify({ needs: { secrets: [{ name: "SHOP_KEY", origins: ["https://shop.example"], in: "header:X-Key", why: "to show prices" }] } }),
        };
        const result = await run(app, { actions: [{ eval: "agex.fetch('https://shop.example/', { headers: { 'X-Key': '${SHOP_KEY}' } }).catch((e) => e.message)", label: "sent" }] });
        expect(result.text).toContain("keeps no keys for services");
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

    it("ends however soon it's stopped, as its page is still being made", async () => {
        const mine = createManagedBrowser({ executablePath: process.env.CHROME, serveApps });
        const tool = mine.tools({ ws: appOf({ "index.html": "<p>hi</p>" }), reach })[0];
        const uncaught = vi.fn();
        process.on("uncaughtException", uncaught);
        const stopped = async (ms) => {
            const stop = new AbortController();
            setTimeout(() => stop.abort(new Error("stopped")), ms);
            await expect(tool.call({ actions: [{ wait: 5000 }] }, { signal: stop.signal })).rejects.toThrow("stopped");
        };
        try {
            await tool.call({ actions: [{ read: "p" }] });
            for (const from of [0, 5, 10]) await Promise.all([0, 15, 30, 45].map((ms) => stopped(from + ms)));
            expect(uncaught).not.toHaveBeenCalled();
        } finally {
            process.off("uncaughtException", uncaught);
            await mine.close();
        }
    }, 40000);

    describe("with setup steps", () => {
        /** Counts its frames, and moves by the time that passes. */
        const app = () => ({ "index.html": `<p id="at">out</p><script>
            window.loads = Number(localStorage.loads = Number(localStorage.loads || 0) + 1); window.frames_ = 0; window.leap = 0;
            let last = performance.now();
            const step = (t) => { frames_++; leap = Math.max(leap, t - last, performance.now() - last); last = t; requestAnimationFrame(step); };
            requestAnimationFrame(step);
            window.arrive = () => new Promise((done) => setTimeout(() => { at.textContent = "town"; done("there"); }, 1500));</script>` });
        const setup = [{ eval: "arrive()", timeout: 20000, label: "way" }];
        const look = [{ read: "#at" }, { eval: "at.textContent = 'left'", label: "leaves" }];
        /** A session at work, and its tool. */
        function session(files, more = {}) {
            const ws = Object.assign(appOf(files), { head: 1 });
            const mine = createManagedBrowser({ executablePath: process.env.CHROME, serveApps, lookMs: 100 });
            const tool = mine.tools({ ws, reach: { ...reach, running: () => true, ...more } })[0];
            /** How much of the setup was done before the call. */
            const early = ({ text }) => Number(/ ([\d.]+)s of it before this call/.exec(text)?.[1] ?? 0);
            return { early, close: () => mine.close(), test: (args) => tool.call({ setup, actions: look, ...args }) };
        }
        const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

        it("runs them first, tells only what went wrong, and sets the next page up ahead, fresh and held still", async () => {
            const one = session(app());
            try {
                const first = await one.test();
                expect(first.isError, first.text).toBe(false);
                expect(first.text).toMatch(/^read #at → town/m);
                expect(first.text).not.toContain("[way]");
                expect(one.early(first)).toBe(0);
                await nap(7000);
                const second = await one.test({ actions: [{ eval: "[loads, leap < 2000].join()", label: "state" }, ...look] });
                expect(second.text).toContain('[state] → "1,true"');
                expect(second.text).toMatch(/^read #at → town/m);
                expect(one.early(second)).toBeGreaterThan(1.5);
                // still going once it's let go
                await nap(3000);
                expect((await one.test({ actions: [{ eval: "window.was = frames_", label: "was" }, { waitUntil: "frames_ > was + 10" }, { click: "#at" }] })).isError).toBe(false);
            } finally { await one.close(); }
        }, 60000);

        it("refuses what an edit adds that does more than read, until a call asks for it", async () => {
            const app = (go) => ({ "index.html": `<p id=at>town</p><script>window.go = () => ${go};</script>` });
            async function edit([go, said, reached]) {
                const sent = [];
                /** The first call's page, the next one's, and that one's again after the edit. */
                const closed = [];
                const files = app(1);
                const ws = Object.assign(appOf(files), { head: 1 });
                const mine = createManagedBrowser({ executablePath: process.env.CHROME, lookMs: 100, serveApps: async (context) => {
                    const at = closed.push(false) - 1;
                    context.on("close", () => { closed[at] = true; });
                    await serveApps(context);
                    await context.route("https://example.org/**", (route) => { sent.push(route.request().method()); return route.fulfill({ body: "ok", headers: { "access-control-allow-origin": "*" } }); });
                    await context.routeWebSocket(/example\.org/, (socket) => { sent.push("socket"); socket.connectToServer(); });
                } });
                const task = async () => { sent.push("task"); return { said: "hi" }; };
                const tool = mine.tools({ ws, reach: { ...reach, task, running: () => true } })[0];
                const test = () => tool.call({ setup: [{ eval: "go()" }, { wait: 300 }], actions: [{ read: "#at" }] });
                try {
                    expect((await test()).text).not.toContain("isn't set up ahead");
                    await vi.waitFor(() => expect(closed).toHaveLength(2), { timeout: 15000 });
                    Object.assign(files, app(go));
                    ws.head++;
                    await vi.waitFor(() => expect(closed).toEqual([true, true, true]), { timeout: 15000, interval: 100 });
                    expect([go, sent]).toEqual([go, []]);
                    const { text } = await test();
                    expect(text).toContain(`since getting there ${said}`);
                    expect(text).not.toContain("of it before this call");
                    expect(sent).toEqual(reached);
                } finally { await mine.close(); }
            }
            await Promise.all([
                ["fetch('https://example.org/', { method: 'POST', body: 'x' }).catch(() => 0)", "sends a POST request", ["POST"]],
                ["void new WebSocket('wss://example.org/')", "opens a WebSocket", ["socket"]],
            ].map(edit));
            await Promise.all([
                ["agex.task({ name: 'echo', description: 'Echo', inputs: { word: 'string' }, output: { said: 'string' } })({ word: 'hi' })", "asks the app's agent", ["task"]],
                ["void new SharedWorker('data:text/javascript,1')", "starts a shared worker", []],
            ].map(edit));
        }, 60000);

        it("doesn't ask the app's agent unasked, and says when setup fails", async () => {
            const task = vi.fn(async () => ({ said: "hi" }));
            const one = session(app(), { task });
            const asks = [{ eval: "agex.task({ name: 'echo', description: 'Echo', inputs: { word: 'string' }, output: { said: 'string' } })({ word: 'hi' })" }];
            try {
                const asked = await one.test({ setup: asks });
                expect(asked.isError).toBe(false);
                expect(asked.text).toMatch(/isn't set up ahead, since getting there asks the app's agent$/);
                await nap(3000);
                expect(task).toHaveBeenCalledTimes(1);
                expect(one.early(await one.test({ setup: asks }))).toBe(0);
                expect((await one.test({ setup: [{ eval: "fetch('https://example.org/', { method: 'POST' }).catch(() => 0)" }] })).text).toMatch(/since getting there sends a POST request$/);
                expect((await one.test({ setup: [{ eval: "void new WebSocket('wss://example.org/')" }, { wait: 300 }] })).text).toMatch(/since getting there opens a WebSocket$/);
                const failed = await one.test({ setup: [{ eval: "1 + 1" }, { eval: "nope()" }, { waitFor: "#never", timeout: 100 }] });
                expect(failed.isError).toBe(true);
                expect(failed.text).toMatch(/nope\(\)[\s\S]*setup: ActionError: waitFor "#never"/);
                expect(failed.text).not.toContain("1 + 1");
                expect((await one.test({ setup: "arrive" })).text).toMatch(/^setup: a list/);
            } finally { await one.close(); }
        }, 60000);
    });
});

describe.runIf(process.env.CHROME)("real pages", () => {
    // Sites served here, and a server on loopback that no page may reach.
    const root = process.env.CHROME && mkdtempSync(join(tmpdir(), "hub-browser-"));
    const seen = [];
    const reached = [];
    let site, canary, hub, port, options;
    let sites = ["example.org"];
    /** Held until a page is to leave. */
    const leave = Promise.withResolvers();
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
        "example.org/leaves": () => `<title>Leaves</title>Still here<script>fetch("/leave").then(() => { location = "https://other.test/scripted"; });</script>`,
        "example.org/leave": () => leave.promise,
        "example.org/popup": () => `<title>Popup</title>Opener<script>open("https://other.test/popup"); open("/popped");</script>`,
        "example.org/member": () => `<title>Member</title><p id="out"></p><script>
            const met = document.cookie.includes("member=1") ? "yes" : "no";
            document.cookie = "member=1; max-age=3600; secure";
            Notification.requestPermission().then((answer) => { out.textContent = "met before: " + met + ", permission " + answer; });</script>`,
        "example.org/greets": () => `<title>Greets</title><p id="out">Not yet</p><script>alert("Hello"); out.textContent = "Welcomed: " + confirm("Cookies?");</script>`,
        "example.org/file": () => ({ "content-disposition": "attachment; filename=tool.bin", body: "x".repeat(1000) }),
        "example.org/spin": () => `<title>Spin</title><p style="height: 5000px">Spin</p><script>onscroll = () => { for (;;); };</script>`,
        "example.org/form": () => `<title>Book a room</title><style>p { margin: 8px }</style>
            <p><label>Notes <input id="notes"></label> <label>Guests <select><option>1<option>2</select></label> <label>Arrive <input type="date" id="arrive"></label></p>
            <form action="/results"><label>Where <input name="q"></label><button>Search</button></form>
            <form action="/paid"><label>Card name <input name="card"></label><button>Pay now</button></form>
            <p><button id="reserve">Reserve</button><button id="day">23</button><button id="ask">Remove it</button>
            <a href="/results?new" target="_blank">In a new tab</a><button id="pop">Pop out</button><a href="https://other.test/out" target="_blank">Out, in a new tab</a>
            <a href="https://other.test/gone">Elsewhere</a><a href="/slow">Slow</a><button id="spin">Spin</button></p><p id="log">Log:</p>
            <script>
                const say = (text) => { log.textContent += " " + text + ";"; };
                notes.oninput = (e) => say("typed " + e.isTrusted + " " + notes.value);
                arrive.onchange = () => say("arrive " + arrive.value);
                document.querySelector("select").onchange = (e) => say("guests " + e.target.value);
                reserve.onclick = (e) => say("reserved " + e.isTrusted);
                day.onclick = () => { day.textContent = "24"; };
                ask.onclick = () => { alert("Careful"); say("asked " + confirm("Remove it?")); };
                pop.onclick = () => { open("/results?popped"); };
                spin.onclick = () => { for (;;); };
                globalThis.__agex = "the page's own";
            </script>`,
        "example.org/results?q=Lisbon": () => "<title>Results</title>Hotels in Lisbon",
        "example.org/results?new": () => "<title>New</title>A new page",
        "example.org/results?popped": () => "<title>Popped</title>A popped page",
        "example.org/paid?card=A": () => "<title>Paid</title>Thank you",
        "example.org/slow": () => new Promise((resolve) => setTimeout(resolve, 1200, "<title>Slow</title>Here at last")),
        "example.org/lazy": () => `<title>Lazy</title><ul id="list"></ul><script>
            const more = () => { for (let i = 0; i < 40 && list.children.length < 100; i++) list.append(Object.assign(document.createElement("li"), { textContent: "Item " + (list.children.length + 1) })); };
            more(); onscroll = () => { if (scrollY + innerHeight > document.body.scrollHeight - 50) setTimeout(more, 200); };</script>`,
        "example.org/missing": () => null,
        "cdn.test/site.js": () => `setTimeout(() => { app.textContent = "Blazers 112, Lakers 104"; }, 300);`,
        "cdn.test/site.css": () => "body { background: rgb(1, 2, 3); }",
    };

    beforeAll(async () => {
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org", "-keyout", join(root, "key"), "-out", join(root, "cert")], { stdio: "ignore" });
        site = createServer({ key: readFileSync(join(root, "key")), cert: readFileSync(join(root, "cert")) }, async (request, response) => {
            const at = request.headers.host + request.url;
            seen.push(at);
            const page = await pages[at]?.() ?? null;
            if (page?.body) return response.writeHead(200, { "content-type": "application/octet-stream", "content-disposition": page["content-disposition"] }).end(page.body);
            if (page?.location) return response.writeHead(302, page).end();
            response.writeHead(page === null ? 404 : 200, { "content-type": at.endsWith(".js") ? "text/javascript" : at.endsWith(".css") ? "text/css" : "text/html" }).end(page ?? "Not here");
        });
        canary = createHttp((request, response) => { reached.push(request.url); response.end("private"); });
        canary.on("upgrade", (request, socket) => { reached.push("ws"); socket.destroy(); });
        await Promise.all([site, canary].map((s) => new Promise((resolve) => s.listen(0, "127.0.0.1", resolve))));
        port = canary.address().port;
        options = {
            executablePath: process.env.CHROME, args: ["--ignore-certificate-errors"], resolve: async () => {},
            dial: (host) => host === "example.org" || host.endsWith(".test") ? connect(site.address().port, "127.0.0.1") : dialPublic(host),
        };
        hub = createManagedBrowser(options);
    }, 30000);
    afterAll(async () => {
        await hub?.close();
        for (const server of [site, canary]) { server?.closeAllConnections(); server?.close(); }
        rmSync(root, { recursive: true, force: true });
    }, CLOSE_MS);
    const nobody = { confirm: async () => false };
    const tab = (asks = nobody) => hub.tools({ allowedSites: () => sites, asks })[1];
    /** The tab a call opened, or `at`th of those it names. */
    const idIn = ({ text }, at = 0) => Number([...text.matchAll(/tab (\d+)/g)][at][1]);
    const visit = (browser, path, ...rest) => browser.call({ actions: [{ open: "https://example.org" + path }, ...rest] });

    it("runs a page's scripts and styles from other sites, and reads what they draw", async () => {
        const result = await visit(tab(), "/", { read: true }, { screenshot: true }, { tabs: true });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain("Blazers 112, Lakers 104");
        expect(result.text).toMatch(/tab \d+: Scores · https:\/\/example\.org\//);
        expect(result.images[0]).toMatchObject({ format: "jpeg", data: expect.stringMatching(/^\/9j/) });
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
            expect(result.text).toMatch(/went on to other\.test, .*request_sites/);
        }
        // One that leaves once it's open.
        const there = await visit(browser, "/leaves");
        expect(there.isError, there.text).toBe(false);
        leave.resolve("Now");
        await vi.waitFor(async () => expect((await browser.call({ actions: [{ tabs: true }] })).text).toContain("stopped a load of https://other.test/scripted"), { timeout: 10000, interval: 100 });
        const left = await browser.call({ tab: idIn(there), actions: [{ read: true }] });
        expect(left.text).toContain("stopped this load: https://other.test/scripted");
        expect((await browser.call({ tab: idIn(left), actions: [{ goto: "https://other.test/" }] })).text).toContain("no grant for other.test");
        await visit(browser, "/popup", { read: true });
        expect(seen.filter((at) => at.startsWith("other.test") || at.endsWith("/popped"))).toEqual([]);
        sites = ["example.org", "other.test"];
        expect((await visit(browser, "/away", { read: true })).text).toMatch(/https:\/\/other\.test\/secret\n.*HTTP 404/);
        sites = ["example.org"];
        expect((await browser.call({ actions: [{ tabs: true }] })).text).not.toContain("· https://other.test");
    }, 40000);

    it("keeps a session's tabs its own, and closes them with the grant", async () => {
        const [one, two] = [tab(), tab()];
        const missing = await visit(one, "/missing", { read: true });
        expect(missing.text).toContain("the site answered HTTP 404");
        const id = idIn(missing);
        expect((await two.call({ tab: id, actions: [{ read: true }] })).text).toMatch(/isn't one of this session's/);
        sites = [];
        expect((await one.call({ tab: id, actions: [{ read: true }] })).isError).toBe(true);
        sites = ["example.org"];
        expect((await one.call({ tab: id, actions: [{ read: true }] })).text).toMatch(/isn't one of this session's/);
    }, 30000);

    describe("from code", () => {
        /** What code reaches as `browser`, in `session`'s tabs or its fork's. */
        const code = (tabs, session) => {
            const host = new BrowserHost(session, browserOf(tabs)({ session }));
            const remote = new Proxy({}, { get: (_, method) => async (...args) => structuredClone(await host[method](...args)) });
            return (0, eval)(STUB)(remote);
        };

        it("reads many pages at once and works in them, in the tool's own tabs", async () => {
            const tabs = new Map();
            const [, browser] = hub.tools({ ws: { session: "home" }, allowedSites: () => sites, asks: nobody, tabs });
            const { open, tab } = code(tabs, "home.call-a1b2c3");
            const read = await Promise.all(["/", "/form", "/lazy"].map(async (path) => {
                const at = await open("https://example.org" + path);
                await at.waitFor({ selector: "body" });
                return [at, await at.read({ settle: true })];
            }));
            expect(read.map(([, page]) => page.title)).toEqual(["Scores", "Book a room", "Lazy"]);
            expect(read[0][1].text).toContain("Blazers 112, Lakers 104");
            const [form, page] = read[1];
            await form.type(page.find("Where"), "Lisbon", { submit: true });
            expect((await form.read()).text).toContain("Hotels in Lisbon");
            // The tool sees the tab where code left it, and code's older read is stale after the tool's.
            expect((await browser.call({ tab: form.id, actions: [{ read: true }] })).text).toContain("Hotels in Lisbon");
            await expect(form.click(1)).rejects.toThrow("(stale)");
            await tab(read[2][0].id).close();
            expect((await browser.call({ actions: [{ tabs: true }] })).text).not.toContain("Lazy");
        }, 40000);

        it("asks nobody: a step that commits and a site that isn't allowed are refused", async () => {
            const confirm = vi.fn(async () => true);
            const tabs = new Map();
            hub.tools({ ws: { session: "home" }, allowedSites: () => sites, asks: { confirm }, tabs });
            const browser = code(tabs, "home");
            const form = await browser.open("https://example.org/form");
            const page = await form.read();
            await expect(form.click(page.find("Reserve"))).rejects.toThrow(/\(confirm\): code never takes a step that commits/);
            await expect(form.type(page.find("Card name"), "A", { submit: true })).rejects.toThrow("(confirm)");
            await expect(form.goto("https://other.test/")).rejects.toThrow(/no grant for other\.test \(not-granted\): code can't ask/);
            await expect(browser.open("https://example.org/away")).rejects.toThrow("(not-granted)");
            await expect(browser.open("http://127.0.0.1/")).rejects.toThrow("only https sites");
            expect((await form.read()).text).not.toContain("reserved");
            expect(confirm).not.toHaveBeenCalled();
        }, 30000);

        it("gives each agent its own tabs, eight at most, and a task's helper none", async () => {
            const tabs = new Map();
            for (const session of ["home", "home.scout"]) hub.tools({ ws: { session }, allowedSites: () => sites, tabs });
            const [home, scout] = ["home.call-a1b2c3", "home.scout.call-d4e5f6"].map((session) => code(tabs, session));
            const opened = await Promise.allSettled(Array.from({ length: 10 }, () => home.open("https://example.org/results?new")));
            expect(opened.filter(({ status }) => status === "fulfilled")).toHaveLength(8);
            expect(opened.find(({ status }) => status === "rejected").reason.message).toContain("8 tabs are open");
            expect(await home.tabs()).toHaveLength(8);
            expect(await scout.tabs()).toEqual([]);
            await expect(scout.tab((await home.tabs())[0].id).read()).rejects.toThrow("isn't one of this session's");
            await expect(code(tabs, "pick-1a2b3c4d").tabs()).rejects.toThrow("has no browser tabs");
        }, 40000);
    });

    it("is a person's kind of browser, and remembers a sign-in", async () => {
        const directory = join(root, "kept");
        mkdirSync(directory, { mode: 0o700 });
        for (const said of ["met before: no", "met before: yes"]) {
            const kept = createManagedBrowser({ ...options, directory });
            try {
                const result = await visit(kept.tools({ allowedSites: () => sites })[1], "/member", { read: true });
                expect(result.text).toContain(said);
                expect(result.text).toContain("permission denied");
            } finally {
                await kept.close();
            }
        }
        expect(statSync(join(directory, "browser/extension/link.json")).mode & 0o077).toBe(0);
    }, 60000);

    it("takes over a profile from a browser a killed Hub left behind", async () => {
        const directory = join(root, "left");
        mkdirSync(directory, { mode: 0o700 });
        const [lost, next] = [0, 1].map(() => createManagedBrowser({ ...options, directory }));
        try {
            const [one, two] = [lost, next].map((hub) => hub.tools({ allowedSites: () => sites })[1]);
            await visit(one, "/");
            expect((await visit(two, "/", { read: true })).text).toContain("Blazers");
            // and starts again when its browser has been quit
            expect((await visit(one, "/", { read: true })).text).toContain("Blazers");
        } finally {
            await Promise.all([lost.close(), next.close()]);
        }
    }, 60000);

    it("answers a dialog a page opens as it loads", async () => {
        const result = await visit(tab(), "/greets", { read: true });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain("Welcomed: false");
    }, 40000);

    it("downloads nothing", async () => {
        const directory = join(root, "loads");
        mkdirSync(directory, { mode: 0o700 });
        const hub = createManagedBrowser({ ...options, directory });
        try {
            const result = await visit(hub.tools({ allowedSites: () => sites })[1], "/", { goto: "https://example.org/file" });
            expect(result.isError).toBe(true);
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(readdirSync(join(directory, "browser/downloads"))).toEqual([]);
        } finally {
            await hub.close();
        }
    }, 60000);

    it("closes a page that hangs when the call is stopped", async () => {
        const browser = tab();
        const id = idIn(await visit(browser, "/spin"));
        const started = Date.now();
        const stopping = browser.call({ tab: id, actions: [{ scroll: "down" }, { read: true }] }, { signal: AbortSignal.timeout(2500) });
        await expect(stopping).rejects.toThrow();
        expect(Date.now() - started).toBeLessThan(6000);
        expect((await browser.call({ actions: [{ tabs: true }] })).text).toContain("none open");
        expect((await visit(browser, "/", { read: true })).text).toContain("Blazers");
    }, 30000);

    describe("acting", () => {
        const by = (name) => ({ name });
        const act = (browser, opened, ...actions) => browser.call({ tab: idIn(opened), actions });

        it("clicks, types and chooses as a person's hand does", async () => {
            const browser = tab();
            const result = await visit(browser, "/form", { read: true },
                { type: by("Notes"), text: "hello" }, { type: by("Notes"), text: " there", clear: false }, { select: by("Guests"), value: "2" },
                { type: by("Arrive"), text: "2026-12-03" }, { click: by("23") }, { read: true });
            expect(result.isError, result.text).toBe(false);
            for (const said of ["typed true hello;", "typed true hello there;", "guests 2;", "arrive 2026-12-03;", 'button "24"']) expect(result.text).toContain(said);
            // a ref of an outline that isn't the page's any more
            const again = await act(browser, result, { press: by("24"), key: "Enter" }, { goto: "https://example.org/" }, { click: by("24") });
            expect(again.isError).toBe(true);
            expect(again.text).toContain("another page now");
            const searched = await visit(browser, "/form", { read: true }, { type: by("Where"), text: "Lisbon", submit: true }, { read: true });
            expect(searched.text).toMatch(/went to Results · .*a form was submitted[\s\S]*Hotels in Lisbon/);
        }, 40000);

        it("takes a step that commits only on the owner's yes", async () => {
            const confirm = vi.fn(async () => false);
            const browser = tab({ confirm });
            const no = await visit(browser, "/form", { read: true }, { click: by("Reserve") }, { read: true });
            expect(no.text).toMatch(/the person said no[^\n]*$/);
            expect(confirm).toHaveBeenCalledWith("", { step: 'Click button "Reserve"', tab: idIn(no), title: "Book a room", url: "https://example.org/form" }, undefined);
            confirm.mockResolvedValue(true);
            const yes = await act(browser, no, { read: true }, { click: by("Reserve") }, { read: true }, { type: by("Card name"), text: "A", submit: true });
            expect(yes.text).toContain("reserved true;");
            expect(yes.text).toContain("went to Paid");
            expect(confirm).toHaveBeenLastCalledWith("", expect.objectContaining({ step: 'Press Enter in input "Card name", submitting its form by "Pay now"' }), undefined);
            // nobody to ask
            const alone = await visit(tab(null), "/form", { read: true }, { click: by("Reserve") });
            expect(alone.isError).toBe(true);
            expect(alone.text).toContain("needs the person's yes");
        }, 40000);

        it("keeps a tab open while the owner makes up their mind, asleep", async () => {
            const brief = createManagedBrowser({
                ...options, idle: 200,
            });
            const confirm = async () => { await new Promise((resolve) => setTimeout(resolve, 1000)); return true; };
            const browser = brief.tools({ allowedSites: () => sites, asks: { confirm } })[1];
            try {
                const result = await visit(browser, "/form", { read: true }, { click: by("Reserve") }, { read: true });
                expect(result.text).toContain("reserved true;");
                await vi.waitFor(async () => expect((await browser.call({ actions: [{ tabs: true }] })).text).toContain("none open"), 3000);
            } finally {
                await brief.close();
            }
        }, 30000);

        it("opens what a step opens in a tab of its own, on an allowed site", async () => {
            const browser = tab();
            const result = await visit(browser, "/form", { read: true }, { click: by("In a new tab") }, { click: by("Pop out") }, { click: by("Out, in a new tab") }, { click: by("Elsewhere") }, { tabs: true });
            expect(result.text).toContain("it opened https://example.org/results?new in a new tab, ");
            expect(result.text).toContain("it opened https://example.org/results?popped in a new tab, ");
            expect(result.text).toContain("stopped: https://other.test/out is on a domain you weren't allowed");
            expect(result.text).toContain("stopped: https://other.test/gone is on a domain you weren't allowed");
            expect(result.text).toMatch(/tab \d+: New /);
            expect(result.text).toMatch(/tab \d+: Popped/);
            expect(seen).not.toContain("other.test/gone");
        }, 40000);

        it("answers a page's own dialogs, waits for a slow page, and scrolls a list to its end", async () => {
            const browser = tab();
            const result = await visit(browser, "/form", { read: true }, { click: by("Remove it") }, { read: true }, { click: by("Slow") }, { goto: "https://example.org/lazy" }, { scroll: "bottom" }, { waitFor: "Item 100" });
            expect(result.isError, result.text).toBe(false);
            expect(result.text).toContain('the page said "Careful"; the page asked "Remove it?", and was answered no');
            expect(result.text).toContain("asked false;");
            expect(result.text).toContain("went to Slow");
            expect((await act(browser, result, { waitFor: { selector: "#none" }, timeout: 300 })).text).toContain("still doesn't have #none");
        }, 40000);

        it("closes the tab when a step hangs and the call is stopped", async () => {
            const browser = tab();
            const id = idIn(await visit(browser, "/form", { read: true }));
            await expect(browser.call({ tab: id, actions: [{ click: by("Spin") }] }, { signal: AbortSignal.timeout(1500) })).rejects.toThrow();
            expect((await browser.call({ actions: [{ tabs: true }] })).text).toContain("none open");
        }, 30000);
    });
});
