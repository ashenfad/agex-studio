import { applyWire, isAncestor, jsonCodec, publishHead } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { Store } from "@agex-ts/world";
import { readRuns } from "agex-ts";
import { sessionSummary } from "./contract.js";
import { identifier } from "./protocol.js";

/** @typedef {import("./contract.js").SessionSummary & {head: string}} Row */
/** @typedef {{id: string, name: string, sessions: Row[]}} Roster */
/** @typedef {{name: string, head: string, syncedAt: number}} Download */
/** @typedef {{replicaCommits(name: string, head: string, have: string | null): AsyncIterable<import("@agex-ts/kvgit").WireCommit>}} Source */

/** @param {string} name */
function checkName(name) {
    if (!identifier(name) || !/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid replica session");
}

/** One kvgit store per durable Hub ID, shared by this origin's tabs.
 *  The only published branches are complete downloads. No live
 *  Workspace, local session, agent or writable remote leaves here.
 *  @param {string} id */
export async function openReplicas(id) {
    if (!identifier(id)) throw new Error("Missing Hub identity");
    const dbName = "agex-session-replicas:" + id;
    const kv = await IndexedDB.open({ dbName });
    let closed = false;
    const store = await Store.open(kv).catch(error => {
        kv.close();
        throw error;
    });
    const { branches } = store.repo;

    // Share one short publication lock with roster updates and removal.
    // No network operation holds it. The generation changes on removal,
    // even if the same session is downloaded again at the same head.
    /** @template T @param {() => Promise<T>} fn */
    function locked(fn) {
        return navigator.locks.request(dbName, () => {
            if (closed) throw new Error("Replica store closed");
            return fn();
        });
    }

    /** @param {string} key */
    async function get(key) {
        const bytes = await kv.get(key);
        return bytes && jsonCodec.decode(bytes);
    }

    /** @returns {Promise<Roster | null>} */
    const roster = async () => /** @type {Roster | null} */ (await get("studio/roster"));

    /** @param {string} name @returns {Promise<Download | null>} */
    async function download(name) {
        if (!await branches.has(name)) return null;
        const head = await branches.get(name);
        const syncedAt = await get(`studio/synced/${name}/${head}`);
        return { name, head, syncedAt: Number(syncedAt) };
    }

    /** @param {string} name @param {string} head */
    async function current(name, head) {
        const saved = await roster();
        if (!saved?.sessions.some(row => row.name === name && row.head === head)) {
            throw new Error("Session changed. Refresh the roster.");
        }
        return get("studio/removed/" + name);
    }

    /** @template T @param {string} name
     * @param {(view: import("@agex-ts/world").Workspace) => Promise<T>} inspect */
    async function read(name, inspect) {
        checkName(name);
        return locked(async () => {
            const view = await store.resolve(name);
            try { return await inspect(view); }
            finally { await view.close(); }
        });
    }

    return {
        /** @param {Roster} value */
        async saveRoster(value) {
            if (value.id !== id) throw new Error("Wrong Hub");
            const sessions = value.sessions.map(row => {
                checkName(row.name);
                if (!/^[a-f0-9]{40}$/.test(row.head)) throw new Error("Invalid replica head");
                return { ...sessionSummary(row), head: row.head };
            });
            const bytes = jsonCodec.encode({ id, name: value.name, sessions });
            return locked(() => kv.set("studio/roster", bytes));
        },
        roster: () => locked(roster),
        downloads: () => locked(async () => {
            const rows = await Promise.all((await branches.list()).map(download));
            return rows.filter(row => row !== null);
        }),

        /** Only explicit downloads may add a session to this device.
         * @param {Source} remote @param {Row} row @param {{refresh?: boolean}} [options] */
        async pull(remote, { name, head }, { refresh = false } = {}) {
            checkName(name);
            const before = await locked(async () => {
                const generation = await current(name, head);
                const prior = await download(name);
                if (refresh && !prior) throw new Error("Download removed");
                return { generation, prior };
            });
            if (before.prior?.head === head) return before.prior;
            const have = before.prior?.head ?? null;
            const result = await applyWire(kv, remote.replicaCommits(name, head, have));
            if (result.head !== head || (have && !await isAncestor(kv, have, head))) {
                throw new Error("Incomplete or stale session download");
            }
            return locked(async () => {
                if (await current(name, head) !== before.generation) throw new Error("Download removed");
                const actual = await download(name);
                if (actual?.head === head) return actual;
                if ((actual?.head ?? null) !== have) throw new Error("Download changed");
                // Store the time first. Until publishHead succeeds, the
                // old head and its own timestamp remain authoritative.
                const syncedAt = Date.now();
                await kv.set(`studio/synced/${name}/${head}`, jsonCodec.encode(syncedAt));
                if (!await publishHead(kv, name, have, head, { inFlight: result.inFlight })) {
                    throw new Error("Download changed");
                }
                if (have) await kv.remove(`studio/synced/${name}/${have}`).catch(() => {});
                return { name, head, syncedAt: Number(syncedAt) };
            });
        },

        /** @param {string} name */
        async remove(name) {
            checkName(name);
            await locked(async () => {
                await kv.set("studio/removed/" + name, jsonCodec.encode(crypto.randomUUID()));
                const prior = await download(name);
                if (prior) {
                    await branches.delete(name, { expected: prior.head });
                    await kv.remove(`studio/synced/${name}/${prior.head}`);
                }
            });
            // Other sessions may share some history. Let kvgit retain
            // their commits and protect the objects of ongoing pulls.
            await store.repo.gc({ minAge: 0 });
        },

        /** @param {string} name */
        runs: name => read(name, readRuns),
        /** @param {string} name */
        files: name => read(name, view => view.files.list("/workspace", { recursive: true })),
        /** @param {string} name @param {string} path */
        async readFile(name, path) {
            if (/[\\\0]/.test(path) || path.split("/").some(part => !part || part === "." || part === "..")) {
                throw new Error("Expected a workspace-relative file path");
            }
            return read(name, view => view.files.read("/workspace/" + path));
        },
        async close() {
            closed = true;
            kv.close();
        },
    };
}
