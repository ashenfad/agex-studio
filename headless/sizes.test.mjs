import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it } from "vitest";
import { snapshotBranch } from "../src/lib/snapshot.js";
import { sessionSize } from "./sizes.mjs";

const bytes = (fill, size) => new Uint8Array(size).fill(fill);

/** What the store's values take. */
async function stored(kv) {
    let sum = 0;
    for await (const [, value] of kv.items("kvgit:blob:")) sum += value.length;
    return sum;
}

/** A session whose one file was rewritten, and the rest of its store. */
async function open() {
    const kv = new Memory();
    const store = await Store.open(kv);
    const ws = await store.open("home");
    for (const [i, size] of [50_000, 60_000, 70_000].entries()) await ws.files.write("a.bin", bytes(i, size));
    return { kv, store, ws };
}

/** Puts a copy without history in a session's place; what that freed. */
async function squashed({ kv, store }, name) {
    const before = await stored(kv);
    await snapshotBranch(store, await store.repo.branches.get(name), "copy");
    await store.delete((await store.sessions()).filter((other) => other === name || other.startsWith(name + ".")));
    await store.repo.gc({ minAge: 0 });
    return before - await stored(kv);
}

it("says what a session has now, and what only its history has", async () => {
    const { store } = await open();
    const { current, history } = await sessionSize(store, "home");
    expect(current).toBeGreaterThanOrEqual(70_000);
    expect(current).toBeLessThan(75_000);
    expect(history).toBeGreaterThanOrEqual(110_000);
    expect(history).toBeLessThan(115_000);
});

it("counts what comes back in a later commit once", async () => {
    const { store, ws } = await open();
    await ws.files.write("a.bin", bytes(0, 50_000));
    await ws.files.write("a.bin", bytes(1, 60_000));
    expect((await sessionSize(store, "home")).history).toBeLessThan(125_000);
});

it("says what a copy without history frees, as the store finds it", async () => {
    const f = await open();
    await f.ws.cache.set("kept", "x".repeat(20_000));
    await f.ws.commit();
    const child = await f.ws.fork("home.scout");
    await child.files.write("b.bin", bytes(9, 30_000));
    await child.close();
    const { freed } = await sessionSize(f.store, "home");
    expect(freed).toBeGreaterThan(160_000);
    const came = await squashed(f, "home");
    // The copy's own record of itself is new.
    expect(Math.abs(freed - came)).toBeLessThan(500);
});

it("leaves out what a fork, another session or a published app has too", async () => {
    const f = await open();
    await (await f.ws.fork("fork")).close();
    expect((await sessionSize(f.store, "home")).freed).toBeLessThan(500);
    await f.ws.files.write("a.bin", bytes(5, 40_000));
    await f.ws.files.write("a.bin", bytes(6, 45_000));
    await f.ws.files.write("a.bin", bytes(7, 10));
    const other = await f.store.open("other");
    await other.files.write("same.bin", bytes(5, 40_000));
    const { freed, history } = await sessionSize(f.store, "home");
    expect(history).toBeGreaterThan(260_000);
    expect(freed).toBeGreaterThanOrEqual(45_000);
    expect(freed).toBeLessThan(46_000);
    expect(Math.abs(freed - await squashed(f, "home"))).toBeLessThan(500);
});

it("counts none of what an expired commit had", async () => {
    const f = await open();
    await f.ws.files.write("a.bin", bytes(8, 80_000));
    const { history } = await sessionSize(f.store, "home");
    expect(await f.store.expire({ olderThan: 0, minAge: 0 })).toBeGreaterThan(0);
    const after = await sessionSize(f.store, "home");
    expect(after.current).toBeGreaterThanOrEqual(80_000);
    // The store keeps the state before the one now.
    expect(after.history).toBeLessThan(history - 100_000);
    expect(Math.abs(after.freed - await squashed(f, "home"))).toBeLessThan(500);
});
