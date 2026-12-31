// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionDb, hasUnsent } from "./session-db.js";

const device = vi.hoisted(() => ({ replica: /** @type {any} */ (null) }));
vi.mock("./device-replica.js", () => ({ openReplica: async () => device.replica }));
vi.mock("./device-sql.js", () => ({ onDevice: async (/** @type {any} */ statements) => statements }));

/** A device's copy, which only counts its syncs. */
function copy() {
    let line = Promise.resolve();
    const head = "a";
    return {
        db: { query: async (/** @type {string} */ sql) => ({ rows: [], changes: sql.startsWith("SELECT") ? 0 : 1 }) },
        exclusive: (/** @type {() => any} */ fn) => {
            const done = line.then(fn);
            line = done.catch(() => {});
            return done;
        },
        connect: () => () => {},
        receipt: async () => ({ head }),
        state: async () => ({ lastSync: 1, warning: "", confirmed: true }),
        reconcile: vi.fn(async () => ({ state: "synced", moved: false, head })),
        close: async () => {},
    };
}

/** A connection that answers what an app asks of its Hub. */
function remote() {
    return {
        appPort: vi.fn(async () => {
            const port = new EventTarget();
            return Object.assign(port, {
                postMessage: ({ serial }) => queueMicrotask(() => port.onmessage?.({ data: { serial, value: "db1" } })),
                close: () => {},
            });
        }),
    };
}

async function opened() {
    const db = new SessionDb("hub", "one");
    await db.attach(/** @type {any} */ (remote()));
    const ask = (/** @type {string} */ sql) => db.answer({ id: 1, op: "query", args: [sql] });
    await ask("SELECT 1");
    device.replica.reconcile.mockClear();
    return { db, ask, syncs: () => device.replica.reconcile.mock.calls.length };
}

beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    device.replica = copy();
});
afterEach(() => vi.useRealTimers());

it("sends what an app wrote once it pauses, and nothing for a read", async () => {
    const { db, ask, syncs } = await opened();
    await ask("SELECT 1");
    expect(hasUnsent("hub", "one")).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(syncs()).toBe(0);
    await ask("INSERT");
    await vi.advanceTimersByTimeAsync(200);
    await ask("INSERT");
    expect(hasUnsent("hub", "one")).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(syncs()).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(syncs()).toBe(1);
    expect(hasUnsent("hub", "one")).toBe(false);
    await db.close();
});

it("sends what an app writes without a pause", async () => {
    const { db, ask, syncs } = await opened();
    for (let ms = 0; ms < 10_000; ms += 100) {
        await ask("UPDATE");
        await vi.advanceTimersByTimeAsync(100);
    }
    // About every two seconds.
    expect(syncs()).toBeGreaterThanOrEqual(4);
    expect(syncs()).toBeLessThanOrEqual(5);
    await db.close();
});

it("waits anew after a sync asked for meanwhile", async () => {
    const { db, ask, syncs } = await opened();
    await ask("UPDATE");
    await vi.advanceTimersByTimeAsync(250);
    await db.sync();
    expect(syncs()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(syncs()).toBe(1);
    await ask("UPDATE");
    await vi.advanceTimersByTimeAsync(200);
    expect(syncs()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(syncs()).toBe(2);
    await db.close();
});
