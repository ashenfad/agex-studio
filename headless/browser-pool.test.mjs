import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserPool } from "./browser-pool.mjs";

const MB = 1e6;
let serial;
let started;
/** What each graphics process holds, by pid. */
let gpu;

beforeEach(() => {
    vi.useFakeTimers();
    serial = 0;
    started = [];
    gpu = {};
});
afterEach(() => { vi.useRealTimers(); });

/** A browser of processes 10 (its own), 11 (graphics) and 12 (a page), then 20... */
async function launch() {
    const pid = ++serial * 10;
    gpu[pid + 1] ??= 20 * MB;
    const browser = Object.assign(new EventEmitter(), {
        pid, contexts: [],
        newContext: vi.fn(async () => {
            const context = Object.assign(new EventEmitter(), { close: async () => { context.emit("close"); } });
            browser.contexts.push(context);
            return context;
        }),
        newBrowserCDPSession: async () => ({
            send: async (method) => method === "SystemInfo.getProcessInfo"
                ? { processInfo: [{ type: "browser", id: pid }, { type: "GPU", id: pid + 1 }, { type: "renderer", id: pid + 2 }] } : Promise.reject(new Error("no " + method)),
            once() {},
        }),
        close: vi.fn(async () => { browser.emit("disconnected"); }),
    });
    started.push(browser);
    return browser;
}
/** A page's own process has far too much, which mustn't count. */
const read = async (pids) => new Map(pids.map((pid) => {
    const now = pid % 10 === 0 ? 30 * MB : pid % 10 === 2 ? 9000 * MB : gpu[pid];
    return [pid, { now, peak: now }];
}));

function pool(options = {}) {
    const lines = [];
    const made = new BrowserPool("tests", launch, { idle: 1000, settle: 10, large: 500 * MB, largeOpen: 1000 * MB, read, log: { write: (kind, entry) => lines.push({ kind, ...entry }) }, ...options });
    return { made, lines, of: (kind) => lines.filter((line) => line.kind === kind) };
}
const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

it("shares a browser, closes it a while after its last page, and starts another when asked", async () => {
    const { made, of } = pool();
    const [one, two] = await Promise.all([made.newContext(), made.newContext()]);
    expect(started).toHaveLength(1);
    expect([...made.pids]).toEqual([[10, "tests"]]);
    await one.close();
    await pass(5000);
    expect(started[0].close).not.toHaveBeenCalled();
    await two.close();
    await pass(900);
    const three = await made.newContext();
    await pass(5000);
    // back in use before it was due
    expect(started[0].close).not.toHaveBeenCalled();
    await three.close();
    await pass(1100);
    expect(started[0].close).toHaveBeenCalledOnce();
    expect(of("closed")).toMatchObject([{ name: "tests", why: "idle", freed: 50 * MB, pages: 3 }]);
    expect(made.pids.size).toBe(0);
    await made.newContext();
    expect(started).toHaveLength(2);
    await made.close();
});

it("starts for `ready` alone, and doesn't stay for it", async () => {
    const { made } = pool();
    await made.ready();
    expect(started).toHaveLength(1);
    await pass(1100);
    expect(started[0].close).toHaveBeenCalledOnce();
});

it("moves to a new browser once one has grown too large, and ends the old with its last page", async () => {
    const { made, of } = pool();
    const [first, test, ahead] = [await made.newContext(), await made.newContext(), await made.newContext()];
    // Which may be what the open ones need.
    gpu[11] = 800 * MB;
    await first.close();
    await pass(20);
    await (await made.newContext()).close();
    expect(started).toHaveLength(1);
    gpu[11] = 1200 * MB;
    await test.close();
    await pass(20);
    expect(started[0].close).not.toHaveBeenCalled();
    const next = await made.newContext();
    expect(started).toHaveLength(2);
    expect(started[1].contexts).toHaveLength(1);
    await ahead.close();
    await pass(20);
    expect(started[0].close).toHaveBeenCalledOnce();
    expect(started[1].close).not.toHaveBeenCalled();
    expect(of("closed")).toMatchObject([{ why: "large", freed: 1230 * MB, pages: 4 }]);
    await next.close();
    await made.close();
});

it("replaces one with nothing open at once, and leaves alone one it can't read", async () => {
    const { made } = pool();
    gpu[11] = 800 * MB;
    await (await made.newContext()).close();
    await pass(20);
    expect(started[0].close).toHaveBeenCalledOnce();
    await made.close();

    const blind = pool({ read: async () => { throw new Error("no such tool"); } });
    await (await blind.made.newContext()).close();
    await pass(20);
    expect(started[1].close).not.toHaveBeenCalled();
    expect(blind.of("closed")).toEqual([]);
    await blind.made.close();
});

it("logs what each test left behind, next to what the one before did", async () => {
    const { made, of } = pool({ each: true });
    const about = { session: "one" };
    const one = await made.newContext({}, about);
    about.canvases = 2;
    gpu[11] = 120 * MB;
    await one.close();
    const two = await made.newContext({}, { session: "two" });
    await pass(4000);
    expect(of("test")).toMatchObject([{ session: "one", canvases: 2, open: 1, before: 20 * MB, after: 120 * MB, peak: 120 * MB }]);
    await two.close();
    await pass(20);
    expect(of("test")[1]).toMatchObject({ session: "two", seconds: 4, open: 0, before: 120 * MB, after: 120 * MB, peak: null });
    await made.close();
});

it("starts afresh after a browser that ended by itself or never started", async () => {
    const { made, of } = pool({ each: true });
    const lost = await made.newContext();
    started[0].emit("disconnected");
    await lost.close();
    await pass(20);
    expect(of("closed")).toMatchObject([{ why: "ended" }]);
    expect(of("test")).toMatchObject([{ after: null }]);
    await made.newContext();
    expect(started).toHaveLength(2);
    await made.close();

    let broken = true;
    const flaky = new BrowserPool("code", () => broken ? Promise.reject(new Error("no Chromium")) : launch(), { read });
    await expect(flaky.ready()).rejects.toThrow("no Chromium");
    broken = false;
    await flaky.ready();
    await flaky.close();
    await expect(flaky.newContext()).rejects.toThrow("the code browser is closed");
});

it("closes every browser, those with pages open too", async () => {
    const { made, of } = pool();
    await made.newContext();
    await made.close();
    expect(started[0].close).toHaveBeenCalledOnce();
    expect(of("closed")).toMatchObject([{ why: "stopping" }]);
});
