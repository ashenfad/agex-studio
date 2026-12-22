import { Repo } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { connect } from "@agex-ts/kvsql/client";
import { dbBranch } from "../app-db.js";
import { askPersist } from "../persist.js";
import { identifier } from "./protocol.js";

/**
 * Serialize a whole sync attempt with app reads and writes across tabs.
 * kvsql's own lock elects one worker, but does not prevent other calls
 * from landing between two steps of a sync. The Hub passes its own key.
 * @template T
 * @param {string} key @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withDbLock(key, fn) {
    return navigator.locks.request("agex:db:" + key, () => fn());
}

/** The directory, log store and kvsql lock identify a local copy. Only
 *  the branch carries the Hub's database name. Hash the pair to keep
 *  names short, unambiguous and safe as a single OPFS path component.
 *  @param {string} hubId @param {string} id */
async function replicaKey(hubId, id) {
    if (!identifier(hubId) || !identifier(id) || id.includes("/")) throw new Error("Invalid database identity");
    const bytes = new TextEncoder().encode(JSON.stringify([hubId, id]));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return "agex-replica-" + Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The page's service worker has the database's files with no network,
 *  but serves only a worker whose own script is under `/hub/`. The build
 *  puts one there that starts the real one (`vite.config.js`).
 *  @param {string} url */
function covered(url) {
    const by = navigator.serviceWorker?.controller?.scriptURL;
    return by && new URL(by).pathname === "/hub/worker.js" ? url.replace(/^\/assets\//, "/hub/") : url;
}

/** @param {string} key @param {string} id */
async function start(key, id) {
    const store = await IndexedDB.open({ dbName: key });
    /** @type {Worker | undefined} */
    let worker;
    try {
        const repo = await Repo.open(store, { codec: "bytes" });
        const { default: workerUrl } = await import("./device-db-worker.js?worker&url");
        worker = new Worker(covered(workerUrl), { type: "module", name: key });
        // Detect a missing worker asset before transferring kvsql's port.
        // A client waiting for a worker that never loaded won't get a reply.
        await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => {
                if (data === "ready") resolve(undefined);
            };
            worker.onerror = () => reject(new Error("Could not start the installed database worker"));
        });
        worker.onmessage = worker.onerror = null;
        /** @type {import("@agex-ts/kvsql").DefaultConfig} */
        const config = { id: key, indexedDB: key, branch: dbBranch(id), label: "agex.db", epochs: false };
        const db = connect(worker, config);
        try {
            await db.info();
        } catch (e) {
            await db.close().catch(() => {});
            throw e;
        }
        return { repo, db, store, worker, users: 0 };
    } catch (e) {
        worker?.terminate();
        store.close();
        throw e;
    }
}

/** One client per replica in this tab. Opening and releasing it use the
 *  same lock as its calls. Other tabs have clients of their own.
 *  @type {Map<string, Awaited<ReturnType<typeof start>>>} */
const open = new Map();
let asked = false;

/**
 * Acquire a device's copy for an installed app. A Hub on this same
 * origin has a different file, log and lock. Run every app operation
 * and sync through exclusive(), then release with close() outside it.
 * The raw client is shared. Never close it directly.
 *
 * @param {{ hubId: string, databaseId: string }} installation
 */
export async function openDeviceDb({ hubId, databaseId: id }) {
    const key = await replicaKey(hubId, id);
    if (!asked) {
        asked = true;
        void askPersist();
    }
    return withDbLock(key, async () => {
        const held = open.get(key) ?? await start(key, id);
        open.set(key, held);
        held.users++;
        /** @type {Promise<void> | undefined} */
        let release;
        return {
            id, db: held.db, repo: held.repo,

            /** @template T @param {() => T | Promise<T>} fn @returns {Promise<T>} */
            exclusive(fn) {
                if (release) return Promise.reject(new Error("Database handle closed"));
                return withDbLock(key, fn);
            },

            /** Delete this device's copy, unless something else here has
             *  it open. Instead of `close`. */
            async remove() {
                await withDbLock(key, async () => {
                    if (release) throw new Error("Database handle closed");
                    if (held.users > 1) throw new Error("The app is open.");
                    release = Promise.resolve();
                    open.delete(key);
                    try {
                        await held.db.delete();
                    } finally {
                        held.worker.terminate();
                        held.store.close();
                    }
                    // Goes once other tabs let go of it.
                    indexedDB.deleteDatabase(key);
                });
            },

            close() {
                return release ??= withDbLock(key, async () => {
                    if (--held.users) return;
                    open.delete(key);
                    try {
                        await held.db.close();
                    } finally {
                        held.worker.terminate();
                        held.store.close();
                    }
                });
            },
        };
    });
}
