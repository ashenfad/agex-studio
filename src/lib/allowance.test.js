import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Allowance, forgetAllowance, localAllowance, startsLeft } from "./allowance.js";

const HOUR = 3_600_000;
const KEY = "agex-studio:starts:s1";

/** @param {Partial<Storage>} [over] */
function storage(over = {}) {
    const kept = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ key) => kept.get(key) ?? null,
        setItem: (/** @type {string} */ key, /** @type {string} */ value) => void kept.set(key, value),
        removeItem: (/** @type {string} */ key) => void kept.delete(key),
        ...over,
    });
    return kept;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("is one count for every tab, and outlives a reload", () => {
    storage();
    const [a, b] = [localAllowance("s1"), localAllowance("s1")];
    for (let i = 0; i < 5; i++) { a.spend(); b.spend(); }
    expect(() => a.spend()).toThrow("allowance exhausted");
    const later = localAllowance("s1");
    expect(later.take()).toBe(false);
    expect(localAllowance("s2").status().left).toBe(10);
    vi.advanceTimersByTime(HOUR);
    expect(later.take()).toBe(true);
    expect(b.take()).toBe(false);
    a.heard();
    expect(b.status()).toEqual({ capacity: 10, left: 10, nextAt: null });
    b.take();
    forgetAllowance("s1");
    expect(a.status().left).toBe(10);
});

it("still limits a page whose browser won't keep the count", () => {
    storage({ setItem() { throw new Error("full"); } });
    const allowance = localAllowance("s1");
    for (let i = 0; i < 10; i++) expect(allowance.take()).toBe(true);
    expect(allowance.take()).toBe(false);
});

it("reads a count it can't use as a full one, and never waits past an hour", () => {
    const kept = storage();
    for (const bad of ["no", "{}", "7", '{"left":-1,"nextAt":0}', '{"left":2.5}', '{"left":99,"nextAt":1}']) {
        kept.set(KEY, bad);
        expect(localAllowance("s1").status()).toEqual({ capacity: 10, left: 10, nextAt: null });
    }
    // The clock was set back a day since.
    kept.set(KEY, JSON.stringify({ left: 0, nextAt: Date.now() + 24 * HOUR }));
    expect(localAllowance("s1").status().nextAt).toBe(Date.now() + HOUR);
});

it("says what's left only once some is spent", () => {
    const allowance = new Allowance();
    expect(startsLeft(allowance.status())).toBeNull();
    expect(startsLeft(undefined)).toBeNull();
    allowance.take();
    expect(startsLeft(allowance.status())).toMatch(/^9 of 10 automatic starts left, one more .+\.$/);
});
