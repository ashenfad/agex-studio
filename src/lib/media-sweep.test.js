import { createHash } from "node:crypto";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, MEDIA_RUNS, ScriptedProvider, toBase64 } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MediaSweeper, horizonOf, mediaKept, sweepMedia } from "./media-sweep.js";

/** @typedef {import("@agex-ts/world/conformance").ModelStep} ModelStep */

/** @param {Partial<ModelStep>} over @returns {ModelStep} */
const step = (over) => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...over });
const says = (/** @type {string} */ text) => step({ text });
const shoots = step({ tool_calls: [{ name: "shot", args: {} }] });

/** The `n`th image: each one different, 3,000 bytes. */
const nth = (/** @type {number} */ n) => Uint8Array.from({ length: 3000 }, (_, i) => (i * 7 + n) % 256);
const shaOf = (/** @type {number} */ n) => createHash("sha256").update(nth(n)).digest("hex");
const THUMB = { data: toBase64(new TextEncoder().encode("thumb")), mediaType: "image/webp" };

const HOUR = 3600;
/** The clock, in seconds, the store and the sweep share. */
let t = 1_000_000;
const now = () => t;
/** @type {Store} */
let store;

beforeEach(async () => {
    t = 1_000_000;
    store = await Store.open(new Memory(), { now });
});

/**
 * A session over `ws` whose `shot` tool returns images `shots` in turn,
 * kept by reference.
 *
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {ModelStep[]} steps
 * @param {number[]} shots
 */
function shooting(ws, steps, shots) {
    let k = 0;
    /** @type {import("@agex-ts/world").Tool} */
    const shot = {
        name: "shot",
        description: "Takes a screenshot.",
        parameters: { type: "object", properties: {} },
        async call() {
            const n = /** @type {number} */ (shots[k++]);
            return { text: `screenshot ${n}`, images: [{ data: toBase64(nth(n)), format: "png" }], isError: false };
        },
    };
    return new Agent({ model: new ScriptedProvider(steps) }).session(ws, {
        tools: [shot],
        toolOptions: { vision: true },
        media: { thumbnail: async () => THUMB },
    });
}

/** Whether the media store keeps image `n`. @param {number} n */
const has = (n) => store.media.has(shaOf(n));

describe("the horizon", () => {
    it("is a whole number of runs, at least one, 20 by default", () => {
        expect(horizonOf(undefined)).toBe(MEDIA_RUNS);
        expect(MEDIA_RUNS).toBe(20);
        expect(horizonOf(5)).toBe(5);
        expect(horizonOf(5.7)).toBe(5);
        expect(horizonOf(0)).toBe(MEDIA_RUNS);
        expect(horizonOf(-3)).toBe(MEDIA_RUNS);
        expect(horizonOf("12")).toBe(MEDIA_RUNS);
        expect(horizonOf(Number.NaN)).toBe(MEDIA_RUNS);
        expect(horizonOf(1e9)).toBe(1000);
    });
});

describe("the media sweep", () => {
    it("lets go of the full images a fold covers past the horizon, once they're old enough", async () => {
        const ws = await store.open("s");
        const s = shooting(ws, [shoots, says("one"), shoots, says("two"), shoots, says("three"), says("SUMMARY")], [1, 2, 3]);
        await s.say("one");
        await s.say("two");
        await s.say("three");
        expect(await s.fold()).not.toBeNull();
        // within the minimum age: nothing goes
        expect(await sweepMedia(store, { runs: 1, now })).toBe(0);
        expect(await has(1)).toBe(true);
        t += 2 * HOUR;
        expect(await sweepMedia(store, { runs: 1, now })).toBe(2);
        expect([await has(1), await has(2), await has(3)]).toEqual([false, false, true]);
    });

    it("keeps what any session needs, a delegate's too", async () => {
        const main = shooting(await store.open("s"), [shoots, says("one"), shoots, says("two"), says("SUMMARY")], [1, 2]);
        await main.say("one");
        await main.say("two");
        await main.fold();
        // the delegate's one turn takes image 1 too, and no fold covers it
        const delegate = shooting(await store.open("s.d1"), [shoots, says("seen")], [1]);
        await delegate.say("look");
        t += 2 * HOUR;
        expect(await mediaKept(store, { runs: 1 })).toEqual(new Set([shaOf(1), shaOf(2)]));
        expect(await sweepMedia(store, { runs: 1, now })).toBe(0);
    });

    it("keeps the images of the turns an undo took back, for redo", async () => {
        const ws = await store.open("s");
        const s = shooting(ws, [shoots, says("one"), shoots, says("two"), says("SUMMARY"), shoots, says("three")], [1, 2, 3]);
        await s.say("one");
        await s.say("two");
        await s.fold();
        const before = ws.head;
        await s.say("three");
        const after = ws.head;
        // undo the third turn
        await ws.checkout(before);
        t += 2 * HOUR;
        expect(await sweepMedia(store, { runs: 1, extra: [`s@${after}`], now })).toBe(1);
        expect([await has(1), await has(2), await has(3)]).toEqual([false, true, true]);
        // and without the redo point, the third turn's goes too
        expect(await sweepMedia(store, { runs: 1, now })).toBe(1);
        expect(await has(3)).toBe(false);
    });

    it("reads no session while nothing is old enough to go", async () => {
        await store.media.put(nth(9));
        const sessions = vi.fn(async () => {
            throw new Error("read");
        });
        const watched = { media: store.media, sessions, resolve: store.resolve.bind(store) };
        expect(await sweepMedia(/** @type {any} */ (watched), { now })).toBe(0);
        expect(sessions).not.toHaveBeenCalled();
    });

    it("lets nothing go when a session can't be read", async () => {
        await store.open("s");
        await store.media.put(nth(9));
        t += 2 * HOUR;
        const broken = {
            media: store.media,
            sessions: () => store.sessions(),
            resolve: async () => {
                throw new Error("unreadable");
            },
        };
        await expect(sweepMedia(/** @type {any} */ (broken), { now })).rejects.toThrow("unreadable");
        expect(await has(9)).toBe(true);
    });

    it("reads a commit's runs once, keeping only the commits in use", async () => {
        const ws = await store.open("s");
        await store.media.put(nth(9));
        t += 2 * HOUR;
        /** @type {import("./media-sweep.js").InUseCache} */
        const cache = new Map([["gone:1", new Set()]]);
        await mediaKept(store, { runs: 1, cache });
        const key = `${ws.head}:1`;
        expect([...cache.keys()]).toEqual([key]);
        // what the cache holds for the head is taken as read
        cache.set(key, new Set([shaOf(9)]));
        expect(await sweepMedia(store, { runs: 1, cache, now })).toBe(0);
        expect(await has(9)).toBe(true);
    });
});

describe("the sweeper", () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    /** A sweeper over an empty store, counting its sweeps. */
    function counting(/** @type {{ idle?: () => boolean, fail?: boolean }} */ { idle = () => true, fail = false } = {}) {
        const swept = { n: 0, errors: /** @type {unknown[]} */ ([]) };
        const sweeper = new MediaSweeper({
            store: async () => {
                swept.n += 1;
                if (fail) throw new Error("no store");
                return store;
            },
            idle,
            runs: () => 1,
            delay: 1000,
            onError: (e) => swept.errors.push(e),
        });
        return { sweeper, swept };
    }

    it("sweeps once, a while after the last call", async () => {
        const { sweeper, swept } = counting();
        sweeper.soon();
        await vi.advanceTimersByTimeAsync(900);
        sweeper.soon();
        await vi.advanceTimersByTimeAsync(900);
        expect(swept.n).toBe(0);
        await vi.advanceTimersByTimeAsync(100);
        expect(swept.n).toBe(1);
    });

    it("waits while something runs", async () => {
        let busy = true;
        const { sweeper, swept } = counting({ idle: () => !busy });
        expect(await sweeper.now()).toBeNull();
        expect(swept.n).toBe(0);
        busy = false;
        await vi.advanceTimersByTimeAsync(1000);
        expect(swept.n).toBe(1);
    });

    it("tells a failed sweep, and answers null", async () => {
        const { sweeper, swept } = counting({ fail: true });
        expect(await sweeper.now()).toBeNull();
        expect(swept.errors).toHaveLength(1);
    });
});
