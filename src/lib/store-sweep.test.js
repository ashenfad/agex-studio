import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "./fake-locks.js";
import { turnLock } from "./gate.js";
import { IDLE_RETRY, SWEEP_AGAIN, SWEEP_DELAY, Sweeper, noTurnsRunning } from "./store-sweep.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the store's sweeper", () => {
    it("sweeps once, a while after the last ask", async () => {
        const sweep = vi.fn(async () => 0);
        const sweeper = new Sweeper(sweep);
        sweeper.request();
        vi.advanceTimersByTime(SWEEP_DELAY / 2);
        sweeper.request();
        vi.advanceTimersByTime(SWEEP_DELAY - 1);
        expect(sweep).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(sweep).toHaveBeenCalledTimes(1);
    });

    it("sweeps once more past the hour a sweep keeps, and no more", async () => {
        const sweep = vi.fn(async () => 0);
        const sweeper = new Sweeper(sweep);
        sweeper.request();
        vi.advanceTimersByTime(SWEEP_DELAY);
        vi.advanceTimersByTime(SWEEP_AGAIN - 1);
        expect(sweep).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        expect(sweep).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(10 * SWEEP_AGAIN);
        expect(sweep).toHaveBeenCalledTimes(2);
        // an ask meanwhile moves the one after on, rather than adding one
        sweeper.request();
        vi.advanceTimersByTime(SWEEP_DELAY + SWEEP_AGAIN / 2);
        sweeper.request();
        vi.advanceTimersByTime(SWEEP_DELAY + SWEEP_AGAIN);
        expect(sweep).toHaveBeenCalledTimes(5);
        sweeper.clear();
        vi.advanceTimersByTime(10 * SWEEP_AGAIN);
        expect(sweep).toHaveBeenCalledTimes(5);
    });

    it("warns of a sweep that fails, and sweeps again when asked", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const sweep = vi.fn(async () => {
            throw new Error("busy");
        });
        const sweeper = new Sweeper(sweep, { delay: 10, again: 1_000 });
        sweeper.request();
        await vi.advanceTimersByTimeAsync(10);
        expect(warn).toHaveBeenCalledWith("sweeping the store failed:", expect.any(Error));
        sweeper.request();
        await vi.advanceTimersByTimeAsync(10);
        expect(sweep).toHaveBeenCalledTimes(2);
        warn.mockRestore();
    });
    it("waits while something runs, looking again until nothing does", async () => {
        const sweep = vi.fn(async () => 0);
        let running = true;
        const sweeper = new Sweeper(sweep, { idle: async () => !running });
        sweeper.request();
        await vi.advanceTimersByTimeAsync(SWEEP_DELAY + 3 * IDLE_RETRY);
        expect(sweep).not.toHaveBeenCalled();
        running = false;
        await vi.advanceTimersByTimeAsync(IDLE_RETRY);
        expect(sweep).toHaveBeenCalledTimes(1);
        // nothing more until the one an hour on
        await vi.advanceTimersByTimeAsync(5 * IDLE_RETRY);
        expect(sweep).toHaveBeenCalledTimes(1);
    });

    it("drops a sweep waiting for nothing to run", async () => {
        const sweep = vi.fn(async () => 0);
        const sweeper = new Sweeper(sweep, { idle: () => false });
        sweeper.request();
        await vi.advanceTimersByTimeAsync(SWEEP_DELAY + IDLE_RETRY);
        sweeper.clear();
        await vi.advanceTimersByTimeAsync(10 * SWEEP_AGAIN);
        expect(sweep).not.toHaveBeenCalled();
    });
});

describe("whether turns run", () => {
    it("reads a turn lock any page holds", async () => {
        vi.useRealTimers();
        const locks = new FakeLocks();
        const uninstall = installLocks(locks);
        try {
            expect(await noTurnsRunning(locks)).toBe(true);
            const release = await turnLock("s1");
            expect(await noTurnsRunning(locks)).toBe(false);
            release?.();
            await new Promise((r) => setTimeout(r, 0));
            expect(await noTurnsRunning(locks)).toBe(true);
            await locks.request("agex-studio:sweep", async () => expect(await noTurnsRunning(locks)).toBe(true));
        } finally {
            uninstall();
        }
    });

    it("reads none without Web Locks, or when they can't be read", async () => {
        expect(await noTurnsRunning(undefined)).toBe(true);
        expect(await noTurnsRunning({ query: () => Promise.reject(new Error("gone")) })).toBe(true);
    });
});
