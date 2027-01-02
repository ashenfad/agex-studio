import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SiteApprovals } from "../approvals.mjs";
import { createManagedBrowser } from "./index.js";
import { WebSocketServer } from "ws";
import { BrowserViews, inputOf } from "./views.js";

/** The owner's end of a view: what it was told, and `next(type)`. */
function viewer(open, device = "phone") {
    const { port1, port2 } = new MessageChannel();
    const told = [];
    let slow = false;
    /** @type {object[]} */
    const untaken = [];
    const take = () => { for (const each of untaken.splice(0)) port1.postMessage({ type: "taken", ...each }); };
    port1.onmessage = ({ data }) => {
        told.push(data);
        if (data.type !== "frame" && data.type !== "video") return;
        untaken.push(data.type === "video" ? { video: true } : {});
        if (!slow) take();
    };
    open(port2, device);
    return {
        told,
        say: (type, rest = {}) => port1.postMessage({ type, ...rest }),
        /** The latest told of `type` that fits, once there is one. */
        when: (type, fits = () => true) => vi.waitFor(() => {
            const found = told.findLast((message) => message.type === type && fits(message));
            if (!found) throw new Error(`never told ${type}: ${JSON.stringify(told.map((m) => m.data ? `${m.type} of ${m.tab}, ${m.width} x ${m.height}, ${m.data.length} bytes` : m).slice(-8))}`);
            return found;
        }, { timeout: 15000, interval: 20 }),
        forget: () => { told.length = 0; },
        /** Take no picture till it isn't. */
        lag: (/** @type {boolean} */ on) => {
            slow = on;
            if (!on) take();
        },
        close: () => port1.close(),
    };
}

it("takes only what a pointer or a keyboard can say", () => {
    expect(inputOf({ kind: "tap", x: 1, y: 2, more: "x" })).toEqual({ kind: "tap", x: 1, y: 2 });
    expect(inputOf({ kind: "key", type: "down", key: "a", code: "KeyA", vk: 65, text: "a" })).toMatchObject({ key: "a", modifiers: 0 });
    for (const bad of [
        null, {}, { kind: "eval", text: "1" }, { kind: "mouse", type: "move", x: "1", y: 2 }, { kind: "mouse", type: "down", x: 1, y: NaN },
        { kind: "touch", type: "start", points: Array(6).fill({ x: 1, y: 1, id: 1 }) }, { kind: "key", type: "down", key: "a", code: "KeyA", vk: 65, commands: ["insertText"] },
        { kind: "text", text: 1 }, { kind: "tap", x: 1, y: 2, modifiers: 99 }, { kind: "choose", index: -1 },
    ]) expect(() => inputOf(bad), JSON.stringify(bad)).toThrow("invalid input");
});

describe("an agent's tab in the owner's hands", () => {
    const tabs = [{ id: 1, url: "https://example.org/", title: "", loading: false, session: "7" }];
    const start = (away) => {
        const browser = { started: true, window: false, call: vi.fn(async (op) => op === "viewTabs" ? tabs : null) };
        return { browser, views: new BrowserViews(/** @type {any} */ (browser), { sessions: new Map(), nameOf: () => "home", away }) };
    };
    const freed = (views) => {
        const done = vi.fn();
        void views.free(1).then(done);
        return done;
    };

    it("interrupts a recording on takeover and never resumes it on return", async () => {
        const { views } = start(200);
        const view = viewer((...args) => views.open(...args));
        const interrupt = vi.fn(), other = vi.fn();
        const release = views.recording(1, interrupt);
        const releaseOther = views.recording(2, other);
        view.say("show", { tab: 1, size: null });
        view.say("take", { tab: 1 });
        await view.when("tabs", ({ tabs }) => tabs[0].mine);
        expect(interrupt).toHaveBeenCalledOnce();
        expect(other).not.toHaveBeenCalled();
        expect(() => views.recording(1, vi.fn())).toThrow("using this tab");
        view.say("give", { tab: 1 });
        await views.free(1);
        release();
        releaseOther();
        expect(interrupt).toHaveBeenCalledOnce();
        view.close();
        views.close();
    });

    it("keeps the agent out until it's given back, or left", async () => {
        const { views } = start(150);
        const view = viewer((...args) => views.open(...args));
        view.say("show", { tab: 1, size: null });
        view.say("take", { tab: 1 });
        await view.when("tabs", ({ tabs }) => tabs[0].mine);
        let done = freed(views);
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(done).not.toHaveBeenCalled();
        view.say("give", { tab: 1 });
        await vi.waitFor(() => expect(done).toHaveBeenCalled());

        view.say("take", { tab: 1 });
        await view.when("tabs", ({ tabs }) => tabs[0].mine);
        done = freed(views);
        view.close();
        await vi.waitFor(() => expect(done).toHaveBeenCalled(), 2000);
        views.close();
    });

    it("stays with the device that has it now, or shows a popup from it", async () => {
        const { views, browser } = start(200);
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const desk = viewer((...args) => views.open(...args), "desk");
        desk.say("show", { tab: 1, size: null });
        desk.say("take", { tab: 1 });
        await desk.when("tabs", ({ tabs }) => tabs[0].mine);
        const done = freed(views);
        const phone = viewer((...args) => views.open(...args), "phone");
        desk.close();
        phone.say("show", { tab: 1, size: null });
        await wait(100);
        phone.say("take", { tab: 1 });
        await phone.when("tabs", ({ tabs }) => tabs[0].mine);
        await wait(300);
        expect(done).not.toHaveBeenCalled();
        /** @type {any} */ (browser).onEvent({ event: "popup", view: "none", tab: 2, from: 1 });
        phone.say("show", { tab: 2, size: null });
        await wait(300);
        expect(done).not.toHaveBeenCalled();
        phone.say("show", { tab: null, size: null });
        await vi.waitFor(() => expect(done).toHaveBeenCalled(), 2000);
        views.close();
    });

    it("is taken and given back in turn, and agreed on again after a break", async () => {
        const { views, browser } = start(60000);
        const view = viewer((...args) => views.open(...args));
        await view.when("ready");
        const slow = Promise.withResolvers();
        const said = [];
        browser.call.mockImplementation(async (op, args) => {
            if (op === "viewTake") {
                if (args.on) await slow.promise;
                said.push(args.on);
            }
            return op === "viewTabs" ? tabs : null;
        });
        view.say("take", { tab: 1 });
        await vi.waitFor(() => expect(browser.call).toHaveBeenCalledWith("viewTake", { tab: 1, on: true }));
        view.say("give", { tab: 1 });
        await new Promise((resolve) => setTimeout(resolve, 50));
        slow.resolve();
        await vi.waitFor(() => expect(said).toEqual([true, false]));
        await freed(views);
        // the browser still has it driven, which nobody here does
        browser.call.mockImplementation(async (op) => op === "viewTabs" ? [{ ...tabs[0], driven: true }] : null);
        browser.call.mockClear();
        view.forget();
        /** @type {any} */ (browser).onEvent({ event: "linked" });
        await view.when("ready");
        await vi.waitFor(() => expect(browser.call).toHaveBeenCalledWith("viewTake", { tab: 1, on: false }));
        views.close();
    });

    it("says which session each tab is of: a popup's is its opener's", async () => {
        const { views, browser } = start(60000);
        const all = [...tabs, ...[2, 3, 4].map((id) => ({ id, url: "https://example.org/", title: "", loading: false }))];
        browser.call.mockImplementation(async (op) => op === "viewTabs" ? all : op === "viewOpen" ? { tab: 2 } : null);
        const view = viewer((...args) => views.open(...args));
        await view.when("ready");
        view.say("open", { url: "https://example.org/", session: "work" });
        expect(await view.when("opened")).toMatchObject({ tab: 2, session: "work" });
        for (const [tab, from] of [[3, 2], [4, 1]]) /** @type {any} */ (browser).onEvent({ event: "popup", view: "none", tab, from });
        /** @type {any} */ (browser).onEvent({ event: "tabs" });
        const homes = (want) => view.when("tabs", ({ tabs }) => JSON.stringify(tabs.map(({ session, home }) => session ?? home)) === JSON.stringify(want));
        await homes(["home", "work", "work", "home"]);
        view.say("bring", { tab: 3, session: "play" });
        await homes(["home", "work", "play", "home"]);
        views.close();
    });

    it("goes to one device at a time, and its waiting stops when the call does", async () => {
        const { views, browser } = start(60000);
        const [phone, desk] = ["phone", "desk"].map((device) => viewer((...args) => views.open(...args), device));
        for (const view of [phone, desk]) view.say("show", { tab: 1, size: null });
        phone.say("take", { tab: 1 });
        await phone.when("tabs", ({ tabs }) => tabs[0].mine);
        desk.say("input", { tab: 1, input: { kind: "text", text: "hunter2" } });
        expect((await desk.when("failed")).text).toBe("Another device of yours is using this tab.");
        expect(browser.call).not.toHaveBeenCalledWith("viewInput", expect.anything());
        const stop = new AbortController();
        const waiting = views.free(1, stop.signal);
        stop.abort(new Error("stopped"));
        await expect(waiting).rejects.toThrow("stopped");
        views.close();
        await phone.when("ended");
    });
});

/** Now and then a page changes a little, as with a caret's blink, till its
 *  wheel is turned: one that's still may give nothing to film. */
const BLINKS = `<i style="position: fixed; left: 0; top: 0; width: 4px; height: 4px; background: red"></i><script>
    const dot = document.querySelector("i"), blink = setInterval(() => { dot.style.opacity = 1 - (dot.style.opacity || 1); }, 700);
    addEventListener("wheel", () => clearInterval(blink), { once: true });</script>`;

describe.runIf(process.env.CHROME)("the owner's view", () => {
    const root = process.env.CHROME && mkdtempSync(join(tmpdir(), "hub-browser-"));
    const pages = {
        "/": `<title>Front</title><meta name="viewport" content="width=device-width"><style>body { margin: 0 } input, select, button, a { position: absolute; left: 20px; width: 200px; height: 30px }</style>
            <input id="name" style="top: 20px"><input id="secret" type="password" style="top: 60px"><select id="size" style="top: 100px"><option>S<option>M<option>L</select>
            <button id="ask" style="top: 140px">Ask</button><a href="/next" target="_blank" style="top: 180px">Next</a>
            <script>ask.onclick = () => { document.title = "answered " + prompt("Your name?", "Ann"); };
            const say = () => { document.title = [name.value, secret.value.length, size.value, innerWidth].join("|"); };
            name.oninput = secret.oninput = size.onchange = onresize = say; const name_ = 0;</script>`.replaceAll("name.", "document.getElementById('name').").replace(" const name_ = 0;", ""),
        "/hang": `<title>Hang</title><button style="position: absolute; left: 20px; top: 20px; width: 200px; height: 30px" onclick="for (;;) {}">Hang</button>`,
        "/slow": `<title>Slow</title><meta name="viewport" content="width=device-width"><style>body { margin: 0; height: 9000px }</style>${BLINKS}<script>let moves = 0, turns = 0, at;
            const slow = () => { for (const from = performance.now(); performance.now() - from < 40;); };
            onmousemove = (e) => { moves++; at = e.clientX; slow(); };
            addEventListener("wheel", () => { turns++; slow(); }, { passive: false });
            onscroll = () => { document.title = [Math.round(scrollY), turns < 30].join("|"); };
            onmouseup = (e) => { document.title = [at, e.clientX, moves < 30].join("|"); };
            addEventListener("touchmove", (e) => { e.preventDefault(); moves++; at = e.touches[0].clientX; slow(); }, { passive: false });
            addEventListener("touchend", (e) => { document.title = ["touch", at, e.changedTouches[0].clientX, moves < 30].join("|"); });</script>`,
        "/ends": `<title>Ends</title><style>body { margin: 0 }</style><canvas width="390" height="700"></canvas><script>
            const g = document.querySelector("canvas").getContext("2d");
            const draw = (n) => {
                for (let i = 0; i < (n < 30 ? 1 : 20000); i++) { g.fillStyle = "hsl(" + (n * 40 + i * 77) % 360 + ",80%,50%)"; g.fillRect(i * 53 % 390, i * 97 % 700, 9, 9); }
                if (n < 30) requestAnimationFrame(() => draw(n + 1));
                else document.title = "Ended";
            };
            addEventListener("wheel", () => draw(0), { once: true });</script>`,
        "/noise": `<title>Noise</title><style>body { margin: 0 }</style><canvas width="1400" height="900"></canvas>${BLINKS}<script>
            const g = document.querySelector("canvas").getContext("2d");
            let until = 0;
            const draw = () => {
                for (let i = 0; i < 6000; i++) { g.fillStyle = "hsl(" + Math.random() * 360 + ",80%,50%)"; g.fillRect(Math.random() * 1400, Math.random() * 900, 14, 14); }
                if (performance.now() < until) requestAnimationFrame(draw);
                else until = 0;
            };
            addEventListener("wheel", () => {
                const still = !until;
                until = performance.now() + 2500;
                if (still) draw();
            });</script>`,
        "/blinks": `<title>Blinks</title>${BLINKS}`,
        "/asks": `<title>Asks</title><button style="position: absolute; left: 20px; top: 20px; width: 200px; height: 30px" onclick="document.title = String(confirm('Sure?'))">Sure</button>`,
        "/long": "<title>Long</title><script>let n = 0; setInterval(() => { document.body.append(Object.assign(document.createElement('p'), { textContent: 'line ' + n++, style: 'height: 900px' })); }, 200);</script>",
        "/next": "<title>Next</title>Next page",
        "/ads": `<title>Loading</title><script src="https://ads.example.net/ad.js"></script><script src="https://cdn.example.net/ad.js"></script><script>document.title = String(window.ran);</script>`,
        "/ad.js": "window.ran = (window.ran ?? '') + document.currentScript.src.slice(8, 11);",
        "/login": `<title>Log in</title><input id="who" autofocus><script>who.oninput = () => { document.title = "Welcome " + who.value; };</script>`,
    };
    let site, hub, link;
    const manage = (more) => createManagedBrowser({
        executablePath: process.env.CHROME, args: ["--ignore-certificate-errors"], resolve: async () => {},
        dial: () => connect(site.address().port, "127.0.0.1"),
        adRules: async () => JSON.stringify([{ id: 1, priority: 1, action: { type: "block" }, condition: { urlFilter: "||ads.example.net^" } }]),
        ...more,
    });
    beforeAll(async () => {
        const { handleUpgrade } = WebSocketServer.prototype;
        vi.spyOn(WebSocketServer.prototype, "handleUpgrade").mockImplementation(function (request, stream, head, done) {
            return handleUpgrade.call(this, request, stream, head, (socket, ...rest) => { link = socket; done(socket, ...rest); });
        });
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org", "-keyout", join(root, "key"), "-out", join(root, "cert")], { stdio: "ignore" });
        site = createServer({ key: readFileSync(join(root, "key")), cert: readFileSync(join(root, "cert")) }, (request, response) => {
            response.writeHead(200, { "content-type": "text/html" }).end(pages[request.url] ?? "Not here");
        });
        await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
        hub = manage();
    }, 30000);
    afterAll(async () => {
        await hub?.close();
        site?.closeAllConnections();
        site?.close();
        rmSync(root, { recursive: true, force: true });
    }, 40000);
    /** @type {ReturnType<typeof viewer>[]} */
    const open = [];
    afterEach(() => { for (const view of open.splice(0)) view.close(); });
    const look = (device) => {
        const view = viewer(hub.view, device);
        open.push(view);
        return view;
    };
    const size = { width: 390, height: 700, scale: 2, touch: true };
    const titled = (view, tab, title) => view.when("tabs", ({ tabs }) => tabs.find(({ id }) => id === tab)?.title === title);
    /** Turns the wheel in `tab` till `done`: a still page may give no video. */
    const turning = async (view, tab, done) => {
        for (const until = Date.now() + 10000; !done();) {
            if (Date.now() > until) throw new Error(`still turning: ${JSON.stringify(view.told.map(({ type }) => type).slice(-20))}`);
            view.say("input", { tab, input: { kind: "mouse", type: "wheel", x: 50, y: 50, dy: 10 } });
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    };
    /** What's seen of what was told: a quiet piece of video isn't. */
    const shown = ({ told }) => told.filter(({ data, quiet }) => data && !quiet);
    const videos = ({ told }) => told.filter(({ type }) => type === "video").length;
    const visit = async (view, path, at = size) => {
        view.say("open", { url: "https://example.org" + path });
        const { tab } = await view.when("opened");
        view.say("show", { tab, size: at });
        await view.when("frame", (frame) => frame.tab === tab && frame.width === at.width);
        return tab;
    };

    it("shows a page at the device's size, and takes its taps and typing", async () => {
        const view = look();
        const tab = await visit(view, "/");
        const { data, width, height } = await view.when("frame");
        expect([...data.slice(0, 2)]).toEqual([0xff, 0xd8]);
        expect({ width, height }).toEqual({ width: 390, height: 700 });
        const send = (input) => view.say("input", { tab, input });
        send({ kind: "tap", x: 60, y: 35 });
        expect((await view.when("focus")).kind).toBe("text");
        send({ kind: "text", text: "Ann" });
        send({ kind: "tap", x: 60, y: 75 });
        await view.when("focus", ({ kind }) => kind === "password");
        for (const type of ["down", "up"]) send({ kind: "key", type, key: "x", code: "KeyX", vk: 88, text: type === "down" ? "x" : "" });
        send({ kind: "tap", x: 60, y: 115 });
        expect((await view.when("select")).options.map(({ label }) => label)).toEqual(["S", "M", "L"]);
        send({ kind: "choose", index: 1 });
        await titled(view, tab, "Ann|1|M|390");
        // what's selected can be had, but for a password
        send({ kind: "tap", x: 60, y: 75 });
        send({ kind: "key", type: "down", key: "a", code: "KeyA", vk: 65, modifiers: 4, commands: ["selectAll"] });
        view.say("copy", { request: 1 });
        expect((await view.when("copied", ({ request }) => request === 1)).text).toBe("");
        send({ kind: "tap", x: 60, y: 35 });
        send({ kind: "key", type: "down", key: "a", code: "KeyA", vk: 65, modifiers: 4, commands: ["selectAll"] });
        view.say("copy", { request: 2 });
        expect((await view.when("copied", ({ request }) => request === 2)).text).toBe("Ann");
        view.say("close", { tab });
        await view.when("gone");
    }, 40000);

    it("asks what a page asks, and follows a link to its new tab", async () => {
        const view = look();
        const tab = await visit(view, "/");
        view.say("input", { tab, input: { kind: "tap", x: 60, y: 155 } });
        expect(await view.when("dialog")).toMatchObject({ dialog: "prompt", message: "Your name?", value: "Ann" });
        view.say("dialog", { accept: true, text: "Bo" });
        await titled(view, tab, "answered Bo");
        view.say("input", { tab, input: { kind: "tap", x: 60, y: 195 } });
        const popup = await view.when("popup");
        expect(popup.from).toBe(tab);
        view.say("show", { tab: popup.tab, size });
        await titled(view, popup.tab, "Next");
        for (const url of ["http://example.org/", "file:///etc/hosts", "javascript:alert(1)", "https://a:b@example.org/"]) {
            view.forget();
            view.say("open", { url });
            expect((await view.when("failed")).text).toContain("only https sites");
        }
    }, 40000);

    it("doesn't play moves on after they've stopped, and loses none of the way", async () => {
        const view = look();
        const tab = await visit(view, "/slow", { ...size, touch: false });
        const send = (type, rest) => view.say("input", { tab, input: { kind: "mouse", type, x: 50, y: 50, ...rest } });
        for (let i = 0; i < 60; i++) send("wheel", { dy: 10 });
        await titled(view, tab, "600|true");
        send("down", { buttons: 1, clicks: 1 });
        for (let i = 1; i <= 60; i++) send("move", { x: 50 + i, buttons: 1 });
        send("up", { x: 120, clicks: 1 });
        await titled(view, tab, "110|120|true");
        view.say("close", { tab });
        view.forget();
        const touched = await visit(view, "/slow");
        const finger = (type, ...points) => view.say("input", { tab: touched, input: { kind: "touch", type, points: points.map((x) => ({ x, y: 50, id: 1 })) } });
        finger("start", 50);
        for (let i = 1; i <= 60; i++) finger("move", 50 + i);
        finger("end");
        await titled(view, touched, "touch|110|110|true");
        view.say("close", { tab: touched });
    }, 40000);

    it("shows how a page ended up, to a view too slow for all of the way there", async () => {
        const view = look();
        const tab = await visit(view, "/ends");
        view.lag(true);
        view.say("input", { tab, input: { kind: "mouse", type: "wheel", x: 50, y: 50, dy: 10 } });
        await titled(view, tab, "Ended");
        await new Promise((resolve) => setTimeout(resolve, 600));
        view.forget();
        view.lag(false);
        // many colours make a long picture, as those on the way there aren't
        await view.when("frame", ({ data }) => data.length > 12_000);
        view.say("close", { tab });
    }, 40000);

    it("shows a large page small while it moves, and sharp once it's still", async () => {
        const view = look();
        const large = { width: 2800, height: 1400, scale: 1, touch: false };
        const tab = await visit(view, "/slow", large);
        /** How wide the picture itself is, by its JPEG's frame header. */
        const wide = ({ data }) => {
            let at = 2;
            while (data[at + 1] < 0xc0 || data[at + 1] > 0xc2) at += 2 + data[at + 2] * 256 + data[at + 3];
            return data[at + 7] * 256 + data[at + 8];
        };
        const pictures = (fits) => view.when("frame", (frame) => frame.tab === tab && frame.width === 2800 && fits(wide(frame)));
        await pictures((width) => width === 2800);
        view.forget();
        view.say("input", { tab, input: { kind: "mouse", type: "wheel", x: 50, y: 50, dy: 100 } });
        await pictures((width) => width < 2000);
        view.forget();
        await pictures((width) => width === 2800);
        // and stays so: neither that nor a scrollbar as it fades is taken for a page that moves
        view.forget();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(view.told.filter(({ type }) => type === "frame").map(wide).filter((width) => width !== 2800)).toEqual([]);
        view.say("close", { tab });
    }, 40000);

    it("shows a page that moves as video, and a picture of it once it's still", async () => {
        const view = look();
        const tab = await visit(view, "/slow", { ...size, video: true });
        // The first is whole, and goes ahead of any that's to be seen.
        expect(await view.when("video")).toMatchObject({ tab, key: true, quiet: true, width: 390, height: 700 });
        view.forget();
        // Its last blink may still come first, as a picture and a quiet piece.
        // A busy machine may draw a few turns as pictures too.
        const moving = () => shown(view).find(({ type }) => type === "video");
        await turning(view, tab, moving);
        expect(moving()).toMatchObject({ key: false });
        await vi.waitFor(() => expect(shown(view).at(-1).type).toBe("frame"), { timeout: 8000 });

        // One that can't play it looks too: pictures, for both.
        const other = look("desk");
        await other.when("tabs");
        view.forget();
        other.say("show", { tab, size });
        await other.when("frame");
        view.forget();
        view.say("input", { tab, input: { kind: "mouse", type: "wheel", x: 50, y: 50, dy: 50 } });
        await view.when("frame");
        await other.when("frame");
        expect(view.told.some(({ type }) => type === "video")).toBe(false);
        view.say("close", { tab });
    }, 40000);

    it("keeps video to its bitrate, whatever is drawn", async () => {
        const view = look();
        const tab = await visit(view, "/noise", { width: 1400, height: 900, scale: 1, touch: false, video: true });
        await view.when("video", ({ quiet }) => quiet);
        view.forget();
        const began = performance.now();
        // A busy machine draws few pictures a second.
        await turning(view, tab, () => videos(view) > 5 && performance.now() - began > 2500);
        const pieces = view.told.filter(({ type }) => type === "video");
        const rate = pieces.reduce((bits, { data }) => bits + data.length * 8, 0) / (performance.now() - began) / 1000;
        if (process.env.VERBOSE) console.log(`${rate.toFixed(1)} Mbit/s, ${pieces.length} pieces`);
        expect(rate).toBeLessThan(14);
        view.say("close", { tab });
    }, 40000);

    it("goes on with the video once a device that had fallen behind leaves", async () => {
        const view = look();
        const at = { ...size, video: true };
        const tab = await visit(view, "/noise", at);
        const other = look("desk");
        await other.when("tabs");
        other.say("show", { tab, size: at });
        await other.when("frame");
        other.lag(true);
        await turning(view, tab, () => videos(other) >= 10);
        // What was on its way comes, and then no more, though it moves.
        let [last, since] = [0, Date.now()];
        await turning(view, tab, () => {
            if (videos(view) !== last) [last, since] = [videos(view), Date.now()];
            return Date.now() - since > 700;
        });
        view.forget();
        other.say("show", { tab: null, size: null });
        await turning(view, tab, () => videos(view) > 5);
        view.say("close", { tab });
    }, 40000);

    /** The extension with `line` of what films a tab changed. */
    const filming = (name, line, to) => {
        const source = join(root, name);
        for (const part of ["src", "hub", "manifest.json"]) cpSync(join("extension", part), join(source, part), { recursive: true });
        const capture = join(source, "hub/capture.js");
        const code = readFileSync(capture, "utf8");
        expect(code).toContain(line);
        writeFileSync(capture, code.replace(line, () => to));
        return source;
    };

    it("leaves the picture of a still page there when its last video comes late", async () => {
        const line = 'port.postMessage({ type: "chunk"';
        // Past a scrollbar's fade, whose pictures would cover it again.
        const source = filming("late", line, 'setTimeout((piece) => port.postMessage(piece), 900, { type: "chunk"');
        const ours = link;
        const late = manage({ source });
        try {
            const view = viewer(late.view);
            open.push(view);
            const tab = await visit(view, "/slow", { ...size, video: true });
            await view.when("video", ({ quiet }) => quiet);
            view.forget();
            for (let i = 0; i < 5; i++) view.say("input", { tab, input: { kind: "mouse", type: "wheel", x: 50, y: 50, dy: 10 } });
            await view.when("video");
            await new Promise((resolve) => setTimeout(resolve, 1500));
            expect(view.told.findLast(({ data }) => data).type).toBe("video");
            expect(shown(view).at(-1).type).toBe("frame");
        } finally {
            await late.close();
            link = ours;
        }
    }, 40000);

    it("goes back to pictures at once when filming fails while a page moves", async () => {
        const line = "const quiet = film.quiet.delete(chunk.timestamp);";
        const source = filming("failing", line, `${line} if (!quiet && chunk.timestamp > 4) return failed("broken");`);
        const ours = link;
        const failing = manage({ source });
        try {
            const view = viewer(failing.view);
            open.push(view);
            const tab = await visit(view, "/noise", { ...size, video: true });
            await turning(view, tab, () => videos(view) > 0);
            view.forget();
            // Without a rest, after which one comes anyway.
            await turning(view, tab, () => view.told.filter(({ type }) => type === "frame").length > 5);
        } finally {
            await failing.close();
            link = ours;
        }
    }, 40000);

    it("blocks what the ad blocker's rules do, and nothing else", async () => {
        const view = look();
        const tab = await visit(view, "/ads");
        await titled(view, tab, "cdn");
        view.say("close", { tab });
    }, 40000);

    it("shares a tab of the owner's with a session, to read and then to act in", async () => {
        const browser = hub.tools({ ws: { session: "home" }, allowedSites: () => [], asks: new SiteApprovals() })[1];
        const view = look();
        const tab = await visit(view, "/");
        view.say("share", { tab, session: "home", acts: false });
        expect(await view.when("shared")).toMatchObject({ domain: "example.org", acts: false });
        const read = await browser.call({ tab, actions: [{ tabs: true }, { read: true }, { click: { name: "Ask" } }] });
        expect(read.text, read.text).toMatch(/shared[\s\S]*outline[\s\S]*click.* failed: .*read/);
        view.say("mode", { tab, session: "home", acts: true });
        await view.when("tabs", ({ tabs }) => tabs.find(({ id }) => id === tab)?.acts);
        const acted = await browser.call({ tab, actions: [{ goto: "https://example.org/login" }, { read: true }, { type: 1, text: "you" }] });
        expect(acted.isError, acted.text).toBe(false);
        view.say("unshare", { tab, session: "home" });
        await view.when("unshared");
        expect((await browser.call({ tab, actions: [{ read: true }] })).isError).toBe(true);
        // it was the owner's all along
        view.say("show", { tab, size });
        await titled(view, tab, "Welcome you");
    }, 40000);

    it("goes on showing a page nobody touches as it changes, turned back to while an agent works in it too", async () => {
        const browser = hub.tools({ ws: { session: "home" }, allowedSites: () => [], asks: new SiteApprovals() })[1];
        const view = look();
        const at = { ...size, video: true };
        const pictures = (tab) => view.told.filter((message) => message.type === "frame" && message.tab === tab).length;
        const blinking = async (tab) => {
            await view.when("frame", (frame) => frame.tab === tab);
            // Past those it begins with.
            await new Promise((resolve) => setTimeout(resolve, 1000));
            view.forget();
            await vi.waitFor(() => expect(pictures(tab)).toBeGreaterThan(1), { timeout: 5000 });
        };
        const tab = await visit(view, "/blinks", at);
        await blinking(tab);
        view.forget();
        const other = await visit(view, "/blinks", at);
        expect(other).not.toBe(tab);
        // On Linux, one hidden when the debugger comes back to it isn't drawn till it's woken.
        view.say("share", { tab, session: "home", acts: false });
        await view.when("shared");
        expect((await browser.call({ tab, actions: [{ read: true }] })).isError).toBe(false);
        view.forget();
        view.say("show", { tab, size: at });
        await blinking(tab);
        for (const each of [tab, other]) view.say("close", { tab: each });
    }, 40000);

    /** An agent's tab on `path`, and its tool. */
    const agentOn = async (name, path) => {
        const approvals = new SiteApprovals();
        const browser = hub.tools({ ws: { session: name }, allowedSites: () => ["example.org"], asks: approvals })[1];
        const opened = await browser.call({ actions: [{ open: "https://example.org" + path }] });
        expect(opened.isError, opened.text).toBe(false);
        const view = look();
        const { tabs } = await view.when("tabs", ({ tabs }) => tabs.some(({ session }) => session === name));
        return { browser, view, tab: tabs.find(({ session }) => session === name).id };
    };
    const takes = async (view, tab) => {
        view.say("show", { tab, size });
        view.say("take", { tab });
        await view.when("tabs", ({ tabs }) => tabs.find(({ id }) => id === tab)?.mine);
    };

    it("stops an agent's step once the owner takes its tab, which stopping the agent leaves open", async () => {
        const { browser, view, tab } = await agentOn("scroller", "/long");
        const stop = new AbortController();
        const scrolling = browser.call({ tab, actions: [{ scroll: "bottom" }] }, { signal: stop.signal });
        await view.when("tabs", ({ tabs }) => tabs.find(({ id }) => id === tab)?.working);
        await takes(view, tab);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        view.forget();
        await view.when("frame");
        stop.abort(new Error("stopped"));
        await expect(scrolling).rejects.toThrow();
        await new Promise((resolve) => setTimeout(resolve, 300));
        view.say("give", { tab });
        const { tabs } = await view.when("tabs", ({ tabs }) => { const at = tabs.find(({ id }) => id === tab); return at && !at.taken; });
        expect(tabs.find(({ id }) => id === tab)).toMatchObject({ title: "Long", working: false });
        view.say("close", { tab });
    }, 40000);

    it("gives a tab back with a question open in it, answered no", async () => {
        const { browser, view, tab } = await agentOn("asker", "/asks");
        await takes(view, tab);
        await view.when("frame", ({ width }) => width === size.width);
        view.say("input", { tab, input: { kind: "tap", x: 60, y: 35 } });
        await view.when("dialog", ({ dialog }) => dialog === "confirm");
        view.say("give", { tab });
        const { text, isError } = await browser.call({ tab, actions: [{ read: true }] });
        expect(isError, text).toBe(false);
        expect(text).toContain("false");
        view.say("close", { tab });
    }, 40000);

    it("turns from a page that hangs, and goes on after losing the browser's extension", async () => {
        const view = look();
        const tab = await visit(view, "/");
        view.say("open", { url: "https://example.org/hang" });
        const { tab: hung } = await view.when("opened", ({ tab: at }) => at !== tab);
        view.say("show", { tab: hung, size });
        await view.when("frame", (frame) => frame.tab === hung && frame.width === size.width);
        view.say("input", { tab: hung, input: { kind: "tap", x: 60, y: 35 } });
        // the first one has its window's size again, for whoever draws it next
        const browser = hub.tools({ ws: { session: "reader" }, allowedSites: () => [], asks: new SiteApprovals() })[1];
        view.say("share", { tab, session: "reader", acts: false });
        await view.when("shared");
        const { text, isError } = await browser.call({ tab, actions: [{ read: { settle: true } }, { screenshot: true }] });
        expect(text).toMatch(/\|S\|(?!390)\d+/);
        expect(isError, text).toBe(false);
        view.forget();
        view.say("show", { tab, size });
        await view.when("frame", (frame) => frame.tab === tab && frame.width === size.width);
        view.say("close", { tab: hung });

        view.forget();
        link.terminate();
        await view.when("ready");
        view.forget();
        view.say("show", { tab, size });
        await view.when("frame", (frame) => frame.tab === tab);
        view.say("input", { tab, input: { kind: "tap", x: 60, y: 35 } });
        view.say("input", { tab, input: { kind: "text", text: "back" } });
        await view.when("tabs", ({ tabs }) => tabs.find(({ id }) => id === tab)?.title.startsWith("back|"));
        view.say("close", { tab });
    }, 40000);

    it("hands a tab to the owner, and back once they're done", async () => {
        const approvals = new SiteApprovals();
        const browser = hub.tools({ ws: { session: "work" }, allowedSites: () => ["example.org"], asks: approvals })[1];
        const working = browser.call({ actions: [{ open: "https://example.org/login" }, { handoff: "log in" }, { read: true }] });
        const question = await vi.waitFor(async () => {
            const [asked] = await approvals.controls.approvals("work");
            expect(asked).toMatchObject({ kind: "handoff", what: "log in", url: "https://example.org/login" });
            return asked;
        }, 20000);
        const view = look();
        const mine = (is) => view.when("tabs", ({ tabs }) => { const at = tabs.find(({ id }) => id === question.tab); return at?.session === "work" && !!at.mine === is; });
        view.say("show", { tab: question.tab, size });
        // watching isn't using
        view.say("input", { tab: question.tab, input: { kind: "text", text: "early" } });
        expect((await view.when("frame")).width).toBeGreaterThan(size.width);
        // It waits afresh for an owner who has taken it over.
        const heard = vi.spyOn(approvals, "heard");
        view.say("take", { tab: question.tab });
        await mine(true);
        expect(heard.mock.calls).toEqual([["work"]]);
        await view.when("frame", ({ width }) => width === size.width);
        view.say("input", { tab: question.tab, input: { kind: "tap", x: 60, y: 18 } });
        view.say("input", { tab: question.tab, input: { kind: "text", text: "Ann" } });
        await titled(view, question.tab, "Welcome Ann");
        await approvals.controls.answer("work", question.id, true);
        const { text, isError } = await working;
        expect(isError, text).toBe(false);
        expect(text).toMatch(/the person says it's done[\s\S]*Welcome Ann/);
        await mine(false);
        await view.when("frame", ({ width }) => width > size.width);
    }, 40000);
});
