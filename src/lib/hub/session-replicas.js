import { Repo, jsonCodec, publishHead } from "@agex-ts/kvgit";
import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { Store } from "@agex-ts/world";
import { readRuns } from "agex-ts";
import { readApp } from "../app-files.js";
import { kept } from "../snapshot.js";
import { PLANE } from "../store.js";
import { VARIABLES_KEY, variablesOf } from "../variables.js";
import { sessionSummary } from "./contract.js";
import { identifier } from "./protocol.js";
import { COPY_KEY, replicaState } from "./replica-state.js";

/** @typedef {import("./contract.js").SessionSummary & {head: string}} Row */
/** @typedef {{id: string, name: string, sessions: Row[]}} Roster */
/** @typedef {{name: string, head: string, syncedAt: number}} Download */
/** @typedef {import("./replica-state.js").ReplicaBlock} Block */
/** @typedef {{replicaChanges(name: string, head: string, have: string | null, received?: (bytes: number) => void): AsyncIterable<Block>}} Source */
/** `local`: the copy's own commit. `head`: the Hub revision it holds.
 *  `updates`: its commits since it was last one commit.
 *  @typedef {Download & {local: string, updates: number}} Copy */

/** Each update keeps what it replaced. Drop that now and then. */
const COLLAPSE_AFTER = 50;

class Mismatch extends Error {}

/** @param {string} name */
function checkName(name) {
    if (!identifier(name) || !/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid replica session");
}

/** Everything one pull sends, checked. Nothing is stored yet.
 * @param {Source} remote @param {string} name @param {string} head @param {string | null} have
 * @param {(fraction: number) => void} [progress] */
async function receive(remote, name, head, have, progress) {
    /** @type {import("./replica-state.js").ReplicaHeader | undefined} */
    let header;
    /** @type {Map<string, Uint8Array>} */
    const values = new Map();
    let received = 0;
    for await (const block of remote.replicaChanges(name, head, have, (bytes) => {
        if (!header?.bytes) return;
        received += bytes;
        progress?.(Math.min(received / header.bytes, 1));
    })) {
        if (!header) {
            if (Array.isArray(block) || (block.base !== null && block.base !== have) || !Array.isArray(block.removed)) {
                throw new Error("Invalid session download");
            }
            header = block;
        } else {
            for (const [key, bytes] of /** @type {[string, Uint8Array][]} */ (block)) {
                if (typeof key !== "string" || !kept(key) || !(bytes instanceof Uint8Array)) throw new Error("Invalid session download");
                values.set(key, bytes);
            }
        }
    }
    if (!header || values.size !== header.count) throw new Error("Incomplete session download");
    return { ...header, values };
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
    // Values go in as the Hub stored them, never decoded.
    const raw = await Repo.open(kv);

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

    /** @param {string} name @returns {Promise<Copy | null>} */
    async function copy(name) {
        if (!await branches.has(name)) return null;
        const local = await branches.get(name);
        const bytes = await (await raw.snapshot({ commit: local })).raw.get(COPY_KEY);
        if (bytes) return { .../** @type {Omit<Copy, "name" | "local">} */ (jsonCodec.decode(bytes)), name, local };
        // Downloaded with its full history, as the Hub's own commits.
        // The next update collapses it.
        const syncedAt = Number(await get(`studio/synced/${name}/${local}`));
        return { name, head: local, syncedAt, local, updates: COLLAPSE_AFTER };
    }

    /** @param {Copy | null} saved @returns {Download | null} */
    const download = (saved) => saved && { name: saved.name, head: saved.head, syncedAt: saved.syncedAt };

    /**
     * Build the next revision beside the published one, check it, then
     * switch. Call with the lock held.
     * @param {string} name @param {string} head @param {Copy | null} saved
     * @param {Copy | null} from what the update is to: `saved`, or for a
     *   new copy, the one of the session it was forked from
     * @param {Awaited<ReturnType<typeof receive>>} update
     */
    async function publish(name, head, saved, from, update) {
        const next = name + ".next";
        const discard = async () => { if (await branches.has(next)) await branches.delete(next); };
        // Left by a tab that closed while it held the lock.
        await discard();
        const onto = update.base !== null && from && from.updates < COLLAPSE_AFTER ? from : null;
        try {
            await branches.create(next, onto?.local);
            const tree = await raw.worktree(next);
            if (update.base !== null && from && !onto) {
                const old = (await raw.snapshot({ commit: from.local })).raw;
                const keys = (await old.keys()).filter((key) => kept(key) && key !== COPY_KEY);
                for (const [key, bytes] of await old.getMany(keys)) tree.set(key, bytes);
            }
            for (const [key, bytes] of update.values) tree.set(key, bytes);
            for (const key of update.removed) await tree.delete(key);
            const row = { head, syncedAt: Date.now(), updates: onto ? onto.updates + 1 : 0 };
            tree.set(COPY_KEY, jsonCodec.encode(row));
            await tree.commit({ info: { tool: "studio.replica" } });
            if (await replicaState(raw, tree.head) !== update.state) throw new Mismatch("This copy doesn’t match the Hub");
            if (!await publishHead(kv, name, saved?.local ?? null, tree.head)) throw new Error("Download changed");
            if (saved && !onto) {
                await kv.remove(`studio/synced/${name}/${saved.local}`);
                await discard();
                // The replaced history. Only this lock's holder writes.
                await store.repo.gc({ minAge: 0 });
            }
            return { name, head, syncedAt: row.syncedAt };
        } finally {
            await discard();
        }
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
            const names = (await branches.list()).filter(name => !name.includes("."));
            const rows = await Promise.all(names.map(async name => download(await copy(name))));
            return rows.filter(row => row !== null);
        }),

        /** Only explicit downloads may add a session to this device.
         * @param {Source} remote @param {Row} row
         * @param {{refresh?: boolean, progress?: (fraction: number) => void, forkOf?: string}} [options]
         *   `forkOf`: the session it was just forked from. With a copy of
         *   that here, only what differs is sent. */
        async pull(remote, { name, head }, { refresh = false, progress, forkOf } = {}) {
            checkName(name);
            const before = await locked(async () => {
                const generation = await current(name, head);
                const prior = await copy(name);
                if (refresh && !prior) throw new Error("Download removed");
                return { generation, prior, from: prior ?? (forkOf ? await copy(forkOf) : null) };
            });
            if (before.prior?.head === head) return download(before.prior);
            /** @param {string | null} have */
            const attempt = async (have) => {
                // A full retry has a different size. Even a removal-only
                // change with no values left to send still needs publishing.
                if (refresh) progress?.(0);
                const update = await receive(remote, name, head, have, progress);
                if (refresh) progress?.(1);
                return locked(async () => {
                    // The session may have moved on since. This is still a
                    // complete revision, and the next refresh catches up.
                    if (await get("studio/removed/" + name) !== before.generation) throw new Error("Download removed");
                    const actual = await copy(name);
                    if (actual?.head === head) return download(actual);
                    if (actual?.local !== before.prior?.local) throw new Error("Download changed");
                    // What the fork's copy starts from may have been
                    // updated, and its earlier commit let go.
                    if (update.base !== null && !actual && forkOf && (await copy(forkOf))?.local !== before.from?.local) {
                        throw new Mismatch("The copy it was forked from changed");
                    }
                    return publish(name, head, actual, before.from, update);
                });
            };
            const have = before.from?.head ?? null;
            try {
                return await attempt(have);
            } catch (error) {
                if (!(error instanceof Mismatch) || have === null) throw error;
                return attempt(null);
            }
        },

        /** @param {string} name */
        async remove(name) {
            checkName(name);
            await locked(async () => {
                await kv.set("studio/removed/" + name, jsonCodec.encode(crypto.randomUUID()));
                const prior = await copy(name);
                if (prior) {
                    await branches.delete(name, { expected: prior.local });
                    await kv.remove(`studio/synced/${name}/${prior.local}`);
                }
            });
            // Other sessions may share some history. Let kvgit retain
            // their commits and protect the objects of ongoing pulls.
            await store.repo.gc({ minAge: 0 });
        },

        /** @param {string} name */
        runs: name => read(name, readRuns),
        /** @param {string} name */
        folds: name => read(name, view => view.compaction.folds()),
        /** @param {string} name */
        files: name => read(name, view => view.files.list("/workspace", { recursive: true })),
        /** Its app's files, and the variables the app is given.
         *  @param {string} name */
        app: name => read(name, async view => ({
            app: await readApp(view), variables: variablesOf(await view.plane(PLANE).get(VARIABLES_KEY)),
        })),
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
