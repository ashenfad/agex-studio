import { ExpiredCommitError, ROOT_COMMIT, UnknownCommitError, cborCodec, isAncestor, walkDelta } from "@agex-ts/kvgit";
import { encodePack } from "@agex-ts/kvgit/github";
import { hasPeerNotes } from "../peers.js";
import { kept } from "../snapshot.js";
import { metaOf } from "../store.js";
import { sessionSummary } from "./contract.js";
import { replicaState } from "./replica-state.js";

/** @typedef {import("@agex-ts/world").Store} Store */
/** @typedef {import("./replica-state.js").ReplicaHeader} ReplicaHeader */
/** @typedef {import("./identity.js").HubIdentity & {
 *   sessions: (import("./contract.js").SessionSummary & {head: string})[]
 * }} ReplicaRoster */
/** `busy`: the sessions at work (see `status.js`). `noted`: those another
 *  session's note waits in. A Hub that doesn't say leaves them out.
 *  @typedef {ReplicaRoster & { busy?: string[], noted?: string[] }} LiveRoster */

const PAGE_BYTES = 1024 * 1024;

/**
 * The trusted Studio UI can replicate the committed history of any
 * top-level chat. There is no branch write, key lookup or push API.
 * @param {Store} store
 * @param {import("./identity.js").HubIdentity} identity
 * @param {{ hidden?: (name: string) => boolean, busy?: (name: string) => boolean | Promise<boolean> }} [options]
 *   `hidden`: in the trash. `busy`: at work.
 */
export function replicaSource(store, identity, { hidden = () => false, busy = () => false } = {}) {
    // Read the metadata from the exact revision advertised. Never open
    // a live session or return a workspace, checkpoint or arbitrary KV.
    async function* roster() {
        const sessions = [];
        for (const name of await store.sessions()) {
            if (name.includes(".") || hidden(name)) continue;
            const view = await store.resolve(name);
            try {
                sessions.push({ ...sessionSummary(await metaOf(view)), head: view.head });
            } finally {
                await view.close();
            }
        }
        sessions.sort((a, b) => b.updatedAt - a.updatedAt);
        const names = sessions.map(s => s.name);
        const [working, notes] = await Promise.all([Promise.all(names.map(busy)), Promise.all(names.map(name => hasPeerNotes(store, name)))]);
        yield cborCodec.encode({ id: identity.id, name: identity.name, sessions, busy: names.filter((_, i) => working[i]), noted: names.filter((_, i) => notes[i]) });
    }

    /** @param {string} name @param {string} head */
    async function checkTip(name, head) {
        if (name.includes(".") || hidden(name) || !await store.exists(name) || await store.repo.branches.get(name) !== head) {
            throw new Error("Session changed. Refresh the roster.");
        }
    }

    // The full history, for Spokes from before `changes`.
    /** @param {string} name @param {string} head @param {string} have */
    async function* packs(name, head, have) {
        await checkTip(name, head);
        const kv = store.repo.store;
        if (have && !await isAncestor(kv, have, head)) throw new Error("Invalid replica base");
        // Use kvgit's local pack codec so Python floats in commit metadata
        // and exact value bytes survive both structured clone and CBOR.
        let batch = [];
        let size = 0;
        try {
            for await (const commit of walkDelta(kv, { want: head, have: have ? [have] : [] })) {
                batch.push(commit);
                for (const bytes of commit.updates.values()) size += bytes.length;
                if (size >= PAGE_BYTES || batch.length >= 32) {
                    yield await encodePack(batch, { kernel: "ts", base: have || null });
                    batch = [];
                    size = 0;
                }
            }
        } catch (error) {
            if (error instanceof ExpiredCommitError) throw new Error("Reload Studio to download this session.");
            throw error;
        }
        if (batch.length) yield await encodePack(batch, { kernel: "ts", base: have || null });
    }

    // Only what the session holds now. A device reads the current chat
    // and files, never their history, and kvgit can't extend a partial
    // history. So send the keys that differ from the revision it has.
    /** @param {string} name @param {string} head @param {string} have */
    async function* changes(name, head, have) {
        await checkTip(name, head);
        const { repo } = store;
        // An unknown, expired or unrelated revision gets everything. Never compare
        // with another branch's commit on behalf of a device.
        const base = have && await holds(have, head) ? have : null;
        const diff = await repo.diff(base ?? ROOT_COMMIT, head);
        const keys = [...diff.added, ...diff.modified].filter(kept).sort();
        const { raw } = await repo.snapshot({ commit: head });
        yield cborCodec.encode(/** @satisfies {ReplicaHeader} */ ({
            base, count: keys.length,
            bytes: keys.reduce((sum, key) => sum + (diff.sizes.get(key)?.[1] ?? 0), 0),
            removed: [...diff.removed].filter(kept),
            state: await replicaState(repo, head),
        }));
        let batch = [];
        let size = 0;
        for (const key of keys) {
            batch.push(key);
            size += diff.sizes.get(key)?.[1] ?? PAGE_BYTES;
            if (size < PAGE_BYTES && batch.length < 256) continue;
            yield cborCodec.encode([...await raw.getMany(batch)]);
            batch = [];
            size = 0;
        }
        if (batch.length) yield cborCodec.encode([...await raw.getMany(batch)]);
    }

    /** Whether `head` can be compared with `have`, which came before it.
     *  @param {string} have @param {string} head */
    async function holds(have, head) {
        try {
            // Only what an old one held is gone, not that there was one.
            if ((await store.repo.getCommit(have)).expired) return false;
        } catch (error) {
            if (error instanceof UnknownCommitError) return false;
            throw error;
        }
        return isAncestor(store.repo.store, have, head);
    }

    return { roster, packs, changes };
}

/** @param {AsyncIterable<Uint8Array>} stream */
async function* pages(stream) {
    for await (const block of stream) {
        for (let at = 0; at < block.length; at += PAGE_BYTES) {
            // Copy exactly the requested range, including for Node Buffers.
            const bytes = new Uint8Array(block.subarray(at, at + PAGE_BYTES));
            yield { bytes, last: at + PAGE_BYTES >= block.length };
        }
    }
}

/** Each port owns its cursors. A read requests one bounded page,
 * even for a single very large commit.
 * @param {ReturnType<typeof replicaSource>} source */
export function replicaTransfers(source) {
    /** @type {Map<string, ReturnType<typeof pages>>} */
    const pulls = new Map();
    const reading = new Set();
    /** @param {string} key */
    function cancel(key) {
        const stream = pulls.get(key);
        pulls.delete(key);
        void stream?.return().catch(() => {});
    }
    return {
        /** @param {string} method @param {string} name @param {string[]} args */
        async dispatch(method, name, [a, b]) {
            if (method === "replicaRoster" || method === "replicaStart" || method === "replicaChanges") {
                if (pulls.size >= 16) throw new Error("Too many concurrent replica pulls");
                const key = crypto.randomUUID();
                pulls.set(key, pages(
                    method === "replicaRoster" ? source.roster()
                        : method === "replicaStart" ? source.packs(name, a, b) : source.changes(name, a, b),
                ));
                return key;
            }
            if (method === "replicaCancel") return cancel(a);
            const stream = pulls.get(a);
            if (method !== "replicaRead" || !stream || reading.has(a)) throw new Error("Invalid replica cursor");
            reading.add(a);
            try {
                const next = await stream.next();
                if (!next.done) return next.value;
                pulls.delete(a);
                return null;
            } catch (error) {
                pulls.delete(a);
                throw error;
            } finally {
                reading.delete(a);
            }
        },
        close() {
            for (const key of pulls.keys()) cancel(key);
        },
    };
}
