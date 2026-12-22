/**
 * A single installed database. Only the Hub compacts it. The Spoke
 * rebases on its current epoch, then proposes a fast-forward. Unlike a
 * GitHub sync, the exchange's ref is never evidence of acceptance.
 */
import {
    MemoryRemote, ROOT_COMMIT, Repo, applyWire, cborCodec, clearSyncHead,
    getSyncHead, publishHead, setSyncHead, walkDelta,
} from "@agex-ts/kvgit";
import { dbLog, epochOf, takenAt } from "../db-sync.js";

/** @typedef {{ branch: string, head: string }} Tip */
/** @typedef {import("@agex-ts/kvgit").KVStore} KVStore */
/** @typedef {import("@agex-ts/kvgit").Remote & {
 *   prepare(): Promise<Tip>, accept(tip: Tip): Promise<boolean>
 * }} ReplicaRemote */
/** @typedef {Pick<import("@agex-ts/kvsql/client").DatabaseClient, "info" | "rebase" | "flush" | "checkpoint">} Client */
/** @typedef {{repo: Repo<unknown>, db: Client, id: string}} Replica */
/** What an exchange takes of the Hub's own database.
 * @typedef {Pick<Client, "rebase" | "flush"> & {
 *   info(): Promise<Pick<import("@agex-ts/kvsql/client").DatabaseInfo, "branch" | "base">>
 * }} Source */
/** @typedef {{
 *   state: "synced" | "rejected" | "blocked" | "waiting", moved: boolean,
 *   detail: string, head?: string, base?: string,
 *   checkpoint?: import("@agex-ts/kvsql/client").Checkpoint
 * }} ReplicaResult */

/** @param {string} id @param {string} branch */
function epoch(id, branch) {
    const n = epochOf(dbLog(id), branch);
    if (n === null || !Number.isSafeInteger(n)) throw new Error("Wrong database or epoch");
    return n;
}

/** @param {Source} db @param {string} id */
async function current(db, id) {
    await db.flush();
    const { branch, base: head } = await db.info();
    epoch(id, branch);
    return { branch, head };
}

/**
 * Only consecutive kvsql changesets. Even a fast-forward must never
 * introduce SQL from a Spoke or replace the Hub's snapshot.
 * @param {KVStore} kv @param {string} from @param {string} head
 */
async function dataOnly(kv, from, head) {
    for await (const commit of walkDelta(kv, { want: head, have: [from] })) {
        const bytes = commit.updates.get("entry");
        if (commit.parents.length !== 1 || commit.parents[0] !== from ||
            commit.removals.size || commit.updates.size !== 1 || bytes?.[0] !== 1) return false;
        // kvsql entry format 1: [kind, from, to, schema, body]. 0 is
        // a changeset, 1 is SQL. kvsql verifies the full record below.
        const pieces = cborCodec.decode(bytes.subarray(1));
        if (!Array.isArray(pieces) || !pieces.every((p) => Array.isArray(p) && p[0] === 0)) return false;
        from = commit.hash;
    }
    return from === head;
}

/**
 * kvsql can move its ref before catching the file up. Replay on a
 * private branch pinned to the candidate before touching the live log.
 * @param {KVStore} kv @param {string} head
 */
async function preflight(kv, head) {
    const { openLog, MemoryDirectory } = await import("@agex-ts/kvsql");
    const repo = await Repo.open(kv, { codec: "bytes" });
    const branch = "verify-" + crypto.randomUUID();
    await repo.branches.create(branch, head);
    try {
        const copy = await openLog({ repo, branch, name: "verify.db", dir: new MemoryDirectory(), epochs: false });
        await copy.close();
    } finally {
        await repo.branches.delete(branch);
    }
}

/**
 * One dedicated staging store per connection. Serialize each prepare
 * and accept separately with local writes, never across network I/O.
 */
export class DatabaseExchange {
    /** @type {Tip | null} */
    #prepared = null;

    /** @param {Omit<Replica, "db"> & {db: Source, kv: KVStore}} deps */
    constructor({ repo, db, id, kv }) {
        if (repo.store === kv) throw new Error("Use a separate exchange store");
        this.repo = repo;
        this.db = db;
        this.id = id;
        this.stage = new MemoryRemote(kv);
    }

    prepare = async () => {
        const { branch, head } = await current(this.db, this.id);
        // Replace even an unacknowledged proposal with the worker's
        // durable head. No other Spoke can see this connection's writes.
        const refs = await this.stage.listRefs();
        for (const ref of refs) {
            if (ref.branch !== branch && epochOf(dbLog(this.id), ref.branch) !== null) {
                await this.stage.deleteBranch(ref.branch, ref.head);
            }
        }
        const old = refs.find((r) => r.branch === branch)?.head ?? null;
        const have = this.#prepared?.branch === branch ? [this.#prepared.head] : [];
        if (old !== head && !await this.stage.push(branch, old, head, walkDelta(this.repo.store, { want: head, have }))) {
            throw new Error("Exchange changed while preparing");
        }
        this.#prepared = { branch, head };
        return { branch, head };
    };

    /** @param {Tip} tip */
    accept = async ({ branch, head }) => {
        const prior = this.#prepared;
        if (prior?.branch !== branch) return false;
        const stage = this.stage;
        if (!(await stage.listRefs()).some((r) => r.branch === branch && r.head === head)) return false;
        if (!await dataOnly(stage.store, prior.head, head)) throw new Error("Only row changes can be uploaded");
        if (head !== prior.head) await preflight(stage.store, head);
        const now = await current(this.db, this.id);
        if (now.branch !== branch || now.head !== prior.head) return false;
        // Import objects only. The worker owns the ref as well as the file.
        if (head !== prior.head) {
            await applyWire(this.repo.store, stage.fetch(head, [prior.head]));
            const result = await this.db.rebase(head);
            if (result.status === "conflict") return false;
        }
        const durable = await current(this.db, this.id);
        return durable.branch === branch && durable.head === head;
    };
}

/** @param {boolean} moved @returns {ReplicaResult} */
const blocked = (moved) => ({
    state: "blocked", moved,
    detail: "Sync stopped. Export this device's database before replacing it with the Hub copy.",
});

/**
 * Run under this installation's write lock. A disconnect rejects the
 * call. On reconnect always prepare again, even without a notification.
 * @param {Replica & {remote: ReplicaRemote}} deps
 * @returns {Promise<ReplicaResult>}
 */
export async function syncReplica({ repo, db, id, remote }) {
    const kv = repo.store;
    const here = await current(db, id);
    const { branch, head } = await remote.prepare();
    const diff = epoch(id, branch) - epoch(id, here.branch);
    if (diff < 0) return blocked(false);
    const last = await getSyncHead(kv, here.branch, remote);
    if (head !== here.head) {
        await applyWire(kv, remote.fetch(head, last ? [last] : []));
    }

    let base;
    if (diff > 0) {
        // A lost acknowledgement immediately before compaction can
        // leave a newer shared commit than our last recorded sync.
        const taken = await takenAt(repo, head);
        base = taken?.branch === here.branch ? await repo.mergeBase(here.head, taken.base) : last;
        if (!base && here.head !== ROOT_COMMIT) return blocked(false);
        // kvsql discovers the newer epoch by its branch. This is never
        // the live worker's branch. Retry a previously interrupted move.
        const staged = await repo.branches.has(branch) ? await repo.branches.get(branch) : null;
        if (staged !== head) {
            if (staged && await repo.mergeBase(staged, head) !== staged) return blocked(false);
            if (!await publishHead(kv, branch, staged, head)) return blocked(false);
        }
    } else {
        base = await repo.mergeBase(here.head, head);
        if (!base) return blocked(false);
    }

    const opts = diff > 0 ? { synced: base } : {};
    const result = await db.rebase(head, opts);
    let checkpoint;
    if (result.status === "conflict") {
        // Tag the actual local tip, retaining its ancestry including
        // the shared base. Name that base durably before replacing it.
        try {
            checkpoint = await db.checkpoint(`Rejected local edits from base ${base}`);
        } catch {
            return blocked(false);
        }
        const kept = await db.rebase(head, { ...opts, keep: "theirs" });
        if (kept.status !== "kept" || kept.base !== head) return blocked(false);
    }
    const moved = result.status !== "up-to-date";
    // The fetched head is already durable. Never record our proposed
    // tip here, even if the upload succeeds.
    await setSyncHead(kv, branch, head, remote);
    if (diff > 0) {
        await clearSyncHead(kv, here.branch, remote);
        if (await repo.branches.has(here.branch)) await repo.branches.delete(here.branch, { expected: here.head });
    }
    if (checkpoint) {
        return {
            state: "rejected", moved: true, checkpoint, base: base ?? ROOT_COMMIT,
            detail: `The Hub copy replaced conflicting edits. Recover them from checkpoint ${checkpoint.id}.`,
        };
    }
    const proposed = result.base;
    if (proposed !== head) {
        if (!await dataOnly(kv, head, proposed)) return blocked(moved);
        const delta = walkDelta(kv, { want: proposed, have: [head] });
        if (!await remote.push(branch, head, proposed, delta) || !await remote.accept({ branch, head: proposed })) {
            return { state: "waiting", moved, detail: "The Hub changed during sync. Sync again to reconcile." };
        }
        await setSyncHead(kv, branch, proposed, remote);
    }
    return { state: "synced", moved, head: proposed, detail: "" };
}
