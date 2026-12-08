import { Memory } from "@agex-ts/kvgit/backends/memory";
import { NOT_A_RUN, Sessions, Store, latestRun } from "@agex-ts/world";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPEN_LOCK, RetentionSweeper, SWEEP_LOCK, holdOpen, openAnywhere, sweepStore } from "./retention.js";

const HOUR = 3_600_000;
const IDLE = { idle: HOUR, minAge: 0 };
const LONG_AGO = 2 * HOUR;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** @type {Store} */
let store;
/** @type {Sessions[]} */
let helpers = [];
/** @type {import("@agex-ts/world").CallTable[]} */
let tables = [];

beforeEach(async () => {
    store = await Store.open(new Memory());
    helpers = [];
    tables = [];
});

afterEach(async () => {
    for (const helper of helpers) await helper.close();
    for (const table of tables) table.close();
});

/** A session that exists, with nothing in it. @param {string} name */
async function session(name) {
    await (await store.open(name)).close();
}

/**
 * A delegate of `parent` that ran and answered, its run and record
 * ended `ago` ms back; its full name. Its job is kept in `parent`'s
 * shared call table, as a session the person made keeps its jobs.
 *
 * @param {string} parent @param {string} name @param {{ ago?: number, pinned?: boolean }} [options]
 */
async function delegate(parent, name, { ago = LONG_AGO, pinned = false } = {}) {
    const ws = await store.open(parent);
    const calls = store.calls(parent, { liveness: null });
    tables.push(calls);
    const helper = new Sessions(ws, { run: async () => "done" }, { inbox: ws.inbox(), calls });
    helpers.push(helper);
    const job = await helper.ask("look around", { name, wait: true });
    const child = /** @type {string} */ (job.branch);
    if (pinned) await helper.pin(child);
    const then = Date.now() - ago;
    await helper.calls.records.change((rows) => {
        const record = rows.children.get(child);
        if (record !== undefined) rows.children.set(child, { ...record, touched: then });
        const row = latestRun(rows, child);
        if (row !== null && row.finished !== null) rows.calls.set(row.id, { ...row, finished: then });
        return { result: undefined };
    });
    return child;
}

/**
 * A call of `parent`'s that ran on fork `fork` and ended `state` (its
 * change held, or the call lost) `ago` ms back.
 *
 * @param {string} parent @param {string} fork @param {{ state?: "held" | "lost", ago?: number }} [options]
 */
async function forkedCall(parent, fork, { state = "held", ago = LONG_AGO } = {}) {
    await (await store.fork(parent, fork)).close();
    const table = store.calls(parent, { liveness: null });
    const then = Date.now() - ago;
    await table.records.change((rows) => {
        const id = `t${rows.next}`;
        rows.calls.set(id, {
            ...NOT_A_RUN,
            id,
            tool: "terminal",
            summary: "echo hi",
            state,
            started: then,
            finished: then,
            error: state === "lost",
            commit: null,
            fork,
            owner: "gone",
            locked: false,
            beat: then,
            killRequested: false,
            landing: false,
            detached: false,
            noted: true,
            heard: true,
            scope: null,
            run: null,
            quiet: false,
        });
        rows.next += 1;
        return { result: undefined };
    });
    table.close();
}

describe("the retention sweep", () => {
    it("deletes a held change and a lost call's fork once idle past the TTL, not before", async () => {
        await session("s");
        await forkedCall("s", "s.call-t1", { state: "held" });
        await forkedCall("s", "s.call-t2", { state: "lost" });
        await forkedCall("s", "s.call-t3", { state: "held", ago: 0 });

        expect(await sweepStore(store, { ...IDLE, open: [] })).toEqual(["s.call-t1", "s.call-t2"]);
        expect(await store.sessions()).toEqual(["s", "s.call-t3"]);
    });

    it("deletes an idle delegate with its own delegates, and its job reads expired", async () => {
        await session("s");
        const helper = await delegate("s", "helper");
        const scout = await delegate(helper, "scout", { ago: 0 });
        const fresh = await delegate("s", "fresh", { ago: 0 });

        expect(await sweepStore(store, { ...IDLE, open: [] })).toEqual([helper, scout]);
        expect(await store.sessions()).toEqual(["s", fresh]);
        const jobs = await helpers[0]?.list();
        expect(jobs?.find((j) => j.name === helper)?.status).toBe("expired");
    });

    it("spares a delegate whose answer waits unread, until it is read", async () => {
        await session("s");
        const ws = await store.open("s");
        const calls = store.calls("s", { liveness: null });
        tables.push(calls);
        const inbox = ws.inbox();
        const helper = new Sessions(ws, { run: async () => "found it" }, { inbox, calls });
        helpers.push(helper);
        const name = (await helper.ask("look around", { name: "scout" })).name;
        for (let i = 0; i < 100 && (await helper.list()).some((j) => j.status === "running"); i++) await tick();
        const then = Date.now() - LONG_AGO;
        await calls.records.change((rows) => {
            const record = rows.children.get(name);
            if (record !== undefined) rows.children.set(name, { ...record, touched: then });
            const row = latestRun(rows, name);
            if (row !== null && row.finished !== null) rows.calls.set(row.id, { ...row, finished: then });
            return { result: undefined };
        });
        const [note] = await inbox.pending();
        expect(note?.call).not.toBeNull();

        expect(await sweepStore(store, { ...IDLE, open: [] })).toEqual([]);
        await inbox.withdraw(/** @type {any} */ (note).id);
        expect(await sweepStore(store, { ...IDLE, open: [] })).toEqual([name]);
    });

    it("never deletes a session the person made, however long idle", async () => {
        await session("s");
        await session("t");
        expect(await sweepStore(store, { idle: 0, minAge: 0, open: [] })).toEqual([]);
        expect(await store.sessions()).toEqual(["s", "t"]);
    });

    it("spares a pinned delegate, and every session above one", async () => {
        await session("s");
        const helper = await delegate("s", "helper");
        await delegate(helper, "scout", { pinned: true });

        expect(await sweepStore(store, { ...IDLE, open: [] })).toEqual([]);
        expect(await store.sessions()).toHaveLength(3);
    });

    it("spares a delegate open in a page, and every session above one", async () => {
        await session("s");
        const helper = await delegate("s", "helper");
        const scout = await delegate(helper, "scout");
        const other = await delegate("s", "other");

        expect(await sweepStore(store, { ...IDLE, open: [scout] })).toEqual([other]);
        expect(await store.sessions()).toEqual(["s", helper, scout]);
    });

    it("deletes what's below a session that is gone, unless it's open", async () => {
        await session("s");
        await session("t");
        await forkedCall("s", "s.call-t1", { ago: 0 });
        await forkedCall("t", "t.call-t1", { ago: 0 });
        await store.delete(["s", "t"], { minAge: 0 });

        expect(await sweepStore(store, { ...IDLE, open: ["t.call-t1"] })).toEqual(["s.call-t1"]);
        expect(await store.sessions()).toEqual(["t.call-t1"]);
    });
});

/** A stand-in for the browser's Web Locks, shared and exclusive, a
 *  request waiting while what it needs is held (or, with `ifAvailable`,
 *  given null). */
function fakeLocks() {
    /** @type {{ name: string, mode: string }[]} */
    const held = [];
    /** @type {(() => void)[]} */
    let waiting = [];
    const conflicts = (/** @type {string} */ name, /** @type {string} */ mode) =>
        held.some((l) => l.name === name && (l.mode === "exclusive" || mode === "exclusive"));
    return {
        held,
        /** @type {LockManager} */
        locks: /** @type {any} */ ({
            async request(/** @type {string} */ name, /** @type {any} */ options, /** @type {any} */ fn) {
                const callback = fn ?? options;
                const mode = options?.mode ?? "exclusive";
                if (conflicts(name, mode) && options?.ifAvailable) return callback(null);
                while (conflicts(name, mode)) await new Promise((resolve) => waiting.push(() => resolve(undefined)));
                const lock = { name, mode };
                held.push(lock);
                try {
                    return await callback(lock);
                } finally {
                    held.splice(held.indexOf(lock), 1);
                    const woken = waiting;
                    waiting = [];
                    for (const wake of woken) wake();
                }
            },
            async query() {
                return { held: [...held], pending: [] };
            },
        }),
    };
}

describe("the locks the sweep reads", () => {
    it("see the sessions held open in any page, until let go", async () => {
        const { locks } = fakeLocks();
        const hold = holdOpen("s.helper", locks);
        await hold.ready;
        expect([...(await openAnywhere(["mine"], locks))].sort()).toEqual(["mine", "s.helper"]);
        hold.release();
        await tick();
        expect([...(await openAnywhere([], locks))]).toEqual([]);
    });

    it("hold a session the person made without the sweep lock", async () => {
        const { locks, held } = fakeLocks();
        let sweeping = () => {};
        void locks.request(SWEEP_LOCK, () => new Promise((resolve) => (sweeping = () => resolve(undefined))));
        const hold = holdOpen("s", locks);
        await hold.ready;
        expect(held).toContainEqual({ name: `${OPEN_LOCK}s`, mode: "shared" });
        hold.release();
        sweeping();
    });

    it("open a delegate only once a sweep running has ended", async () => {
        const { locks, held } = fakeLocks();
        let sweeping = () => {};
        void locks.request(SWEEP_LOCK, () => new Promise((resolve) => (sweeping = () => resolve(undefined))));
        let ready = false;
        const hold = holdOpen("s.helper", locks);
        void hold.ready.then(() => (ready = true));
        await tick();
        expect(ready).toBe(false);
        expect(held.some((l) => l.name === `${OPEN_LOCK}s.helper`)).toBe(false);

        sweeping();
        await hold.ready;
        expect(held).toEqual([{ name: `${OPEN_LOCK}s.helper`, mode: "shared" }]);
        hold.release();
    });
});

describe("the sweeper", () => {
    it("sweeps nothing with the setting at 0", async () => {
        await session("s");
        await forkedCall("s", "s.call-t1");
        const sweeper = new RetentionSweeper({ store: async () => store, open: () => [], hours: () => 0, locks: fakeLocks().locks });
        expect(await sweeper.run()).toEqual([]);
        expect(await store.sessions()).toContain("s.call-t1");
    });

    it("sweeps nothing while a page opens a delegate", async () => {
        await session("s");
        await forkedCall("s", "s.call-t1");
        const { locks, held } = fakeLocks();
        held.push({ name: SWEEP_LOCK, mode: "shared" });
        const sweeper = new RetentionSweeper({ store: async () => store, open: () => [], hours: () => 1, locks });
        expect(await sweeper.run()).toEqual([]);
        expect(await store.sessions()).toContain("s.call-t1");
    });

    it("sweeps nothing while another page sweeps", async () => {
        await session("s");
        await forkedCall("s", "s.call-t1");
        const { locks, held } = fakeLocks();
        held.push({ name: SWEEP_LOCK, mode: "exclusive" });
        const sweeper = new RetentionSweeper({ store: async () => store, open: () => [], hours: () => 1, locks });
        expect(await sweeper.run()).toEqual([]);
        expect(await store.sessions()).toContain("s.call-t1");
    });

    it("sweeps what's idle past the setting, sparing what this page has open", async () => {
        await session("s");
        await forkedCall("s", "s.call-t1");
        const helper = await delegate("s", "helper");
        const sweeper = new RetentionSweeper({ store: async () => store, open: () => [helper], hours: () => 1, locks: fakeLocks().locks });
        expect(await sweeper.run()).toEqual(["s.call-t1"]);
        expect(await store.sessions()).toEqual(["s", helper]);
    });
});
