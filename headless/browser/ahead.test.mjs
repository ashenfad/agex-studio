import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ahead, Pages } from "./ahead.mjs";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** A session's `Ahead`, over tests that are set up when told. */
function session(pages = new Pages()) {
    const now = { head: 1, text: "a", variables: {}, data: 1, running: true };
    const started = [];
    const read = async () => ({ head: now.head, app: { files: { "index.html": now.text }, binaries: {} }, variables: now.variables });
    const ahead = new Ahead({
        read, head: () => now.head, data: async () => now.data, running: () => now.running,
        start(wanted, given) {
            const { promise, resolve } = Promise.withResolvers();
            const test = {
                wanted, text: given.app.files["index.html"], settled: promise, up: resolve, acted: "", cached: false, data: undefined, closed: false,
                close: vi.fn(async () => { test.closed = true; }),
            };
            started.push(test);
            return test;
        },
    }, pages);
    const wanted = { setup: [{ eval: "go()" }] };
    return {
        now, started, pages, ahead,
        prepare: async () => ahead.prepare(wanted, await read()),
        take: async (other = wanted) => ahead.take(other, await read()),
    };
}
const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

it("gives a call the page set up for it once, ready or not", async () => {
    const { started, pages, prepare, take } = session();
    expect(await take()).toBe(null);
    await prepare();
    expect(pages.open).toBe(1);
    expect(await take()).toBe(started[0]);
    expect(pages.open).toBe(0);
    expect(await take()).toBe(null);
    expect(started[0].close).not.toHaveBeenCalled();
});

it("gives none that isn't what the call would start itself", async () => {
    for (const change of [
        ({ now }) => { now.text = "b"; },
        ({ now }) => { now.variables = { KEY: "x" }; },
        ({ now, started }) => { started[0].data = Promise.resolve(1); now.data = 2; },
        ({ now, started }) => { started[0].cached = true; now.head = 2; },
        ({ started }) => { started[0].closed = true; },
    ]) {
        const one = session();
        await one.prepare();
        change(one);
        expect(await one.take()).toBe(null);
        expect(one.started[0].closed).toBe(true);
        expect(one.pages.open).toBe(0);
    }
    const { started, prepare, take } = session();
    await prepare();
    expect(await take({ setup: [{ eval: "other()" }] })).toBe(null);
    expect(started[0].closed).toBe(true);
});

it("sets it up again once the app or its data has changed, and not for other commits", async () => {
    const { now, started, prepare, take } = session();
    await prepare();
    now.head = 2;
    await pass(5000);
    expect(started).toHaveLength(1);
    // one edit after another: only the last counts
    for (const text of ["b", "c", "d"]) { now.text = text; now.head++; await pass(1000); }
    expect(started).toHaveLength(1);
    await pass(2000);
    expect(started.map(({ text }) => text)).toEqual(["a", "d"]);
    expect(started[0].closed).toBe(true);
    started[1].data = Promise.resolve(1);
    now.data = 2;
    await pass(1000);
    expect(started).toHaveLength(3);
    expect(await take()).toBe(started[2]);
});

it("waits for a change to mend a setup that failed, and gives up on one that does more than read", async () => {
    const { now, started, pages, prepare, take } = session();
    await prepare();
    started[0].up(false);
    await pass(3000);
    expect(started[0].closed).toBe(true);
    expect(started).toHaveLength(1);
    now.text = "mended"; now.head = 2;
    await pass(3000);
    expect(started).toHaveLength(2);
    started[1].acted = "opens a WebSocket";
    started[1].up(true);
    await pass(0);
    expect(started[1].closed).toBe(true);
    expect(pages.open).toBe(0);
    expect(await take()).toBe(null);
});

it("goes with the turn, or when no call comes, and leaves room for other sessions", async () => {
    const one = session();
    await one.prepare();
    one.now.running = false;
    await pass(1000);
    expect(one.started[0].closed).toBe(true);
    await one.prepare();
    expect(one.started).toHaveLength(1);
    one.now.running = true;
    await one.prepare();
    await pass(5 * 60_000 + 2000);
    expect(one.started[1].closed).toBe(true);
    expect(one.pages.open).toBe(0);
    const [two, three, four] = [1, 2, 3].map(() => session(one.pages));
    for (const each of [two, three, four]) await each.prepare();
    expect([two, three, four].map(({ started }) => started.length)).toEqual([1, 1, 0]);
    await two.take();
    await four.prepare();
    expect(four.started).toHaveLength(1);
});
