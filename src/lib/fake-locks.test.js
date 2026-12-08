import { describe, expect, it } from "vitest";
import { FakeLocks } from "./fake-locks.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Hold lock `name` in `mode` on `locks` until the returned function is called. */
function holding(/** @type {FakeLocks} */ locks, /** @type {string} */ name, mode = "exclusive") {
    /** @type {() => void} */
    let letGo = () => {};
    void locks.request(name, { mode }, () => new Promise((resolve) => (letGo = () => resolve(undefined))));
    return () => letGo();
}

const held = async (/** @type {FakeLocks} */ locks) => (await locks.query()).held.map((l) => l.mode);

describe("FakeLocks", () => {
    it("grants an exclusive lock to one waiter at a time", async () => {
        const locks = new FakeLocks();
        const first = holding(locks, "x");
        const second = holding(locks, "x");
        const third = holding(locks, "x");
        await tick();
        expect(await held(locks)).toEqual(["exclusive"]);

        first();
        await tick();
        expect(await held(locks)).toEqual(["exclusive"]);
        second();
        await tick();
        expect(await held(locks)).toEqual(["exclusive"]);
        third();
        await tick();
        expect(await held(locks)).toEqual([]);
    });

    it("grants shared waiters together, and an exclusive one after them", async () => {
        const locks = new FakeLocks();
        const first = holding(locks, "x");
        const a = holding(locks, "x", "shared");
        const b = holding(locks, "x", "shared");
        const last = holding(locks, "x");
        await tick();
        first();
        await tick();
        expect(await held(locks)).toEqual(["shared", "shared"]);
        a();
        b();
        await tick();
        expect(await held(locks)).toEqual(["exclusive"]);
        last();
    });

    it("refuses one asked ifAvailable while another holds it", async () => {
        const locks = new FakeLocks();
        const first = holding(locks, "x");
        expect(await locks.request("x", { ifAvailable: true }, (lock) => lock)).toBeNull();
        first();
    });

    it("lets go of what a closing tab held, granting the next waiter", async () => {
        const locks = new FakeLocks();
        holding(locks, "x");
        const next = holding(locks, "x");
        await tick();
        locks.drop((name) => name === "x");
        await tick();
        expect(await held(locks)).toEqual(["exclusive"]);
        next();
    });
});
