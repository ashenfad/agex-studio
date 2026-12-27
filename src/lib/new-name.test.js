import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, petName } from "@agex-ts/world";
import { describe, expect, it } from "vitest";
import { titleOf } from "./hub/title.js";
import { newName } from "./store.js";

const fresh = () => Store.open(new Memory());
/** Draws the same name every time. */
const same = () => 0;
/** Draws in turn, each number twice: a pair's adjective, then its animal. */
const turns = (/** @type {number[]} */ ...draws) => () => /** @type {number} */ (draws.length > 1 ? draws.shift() : draws[0]);
const make = async (/** @type {Store} */ store, /** @type {string} */ name) => {
    const ws = await store.open(name);
    await ws.files.write("a.txt", "a");
    await ws.commit();
    await ws.close();
};

describe("newName", () => {
    it("is two words, and shown as a new session until it's titled", async () => {
        const name = await newName(await fresh());
        expect(name).toMatch(/^[a-z]+-[a-z]+$/);
        expect(titleOf({ name })).toBe("New session");
        expect(titleOf({ name, title: "Trip" })).toBe("Trip");
    });

    it("draws again when a session has the name", async () => {
        const store = await fresh();
        const taken = petName(same);
        await make(store, taken);
        expect(await newName(store, turns(0, 0, 0.5, 0.5))).toBe(petName(() => 0.5));
    });

    it("never gives a deleted session's name again, even after a sweep", async () => {
        const store = await fresh();
        const name = await newName(store, same);
        await make(store, name);
        await store.delete(name);
        await store.clean();
        await store.repo.gc({ minAge: 0 });
        expect(await store.exists(name)).toBe(false);
        expect(await newName(store, turns(0, 0, 0.5, 0.5))).not.toBe(name);
    });

    it("gives one name once, asked for at the same moment", async () => {
        const store = await fresh();
        const names = await Promise.all(Array.from({ length: 40 }, () => newName(store)));
        expect(new Set(names).size).toBe(40);
    });

    it("takes a third word when the pairs run short, and still reads as made", async () => {
        const store = await fresh();
        const pair = await newName(store, same);
        const longer = await newName(store, same);
        expect(longer).toBe(`${pair.split("-")[0]}-${pair}`);
        expect(titleOf({ name: longer })).toBe("New session");
        await expect(newName(store, same)).rejects.toThrow("unused name");
    });
});

it("knows the names made before, and the ones people chose", () => {
    expect(titleOf({ name: "s-mb3k2x9f-7qpd" })).toBe("New session");
    expect(titleOf({ name: "home" })).toBe("home");
});
