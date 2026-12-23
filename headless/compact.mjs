/**
 * The Hub's store without its sessions' histories, once and for all: each
 * session as it is now, one in the trash too, its conversation's images
 * made small. App databases and everything else stay as they are.
 *
 * All of it happens in a copy. That takes the store's place only once it
 * has been compared with the original, which stays beside it.
 */
import { closeSync, existsSync, linkSync, openSync, renameSync, rmSync, statSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { Sqlite } from "@agex-ts/kvgit/backends/sqlite";
import { CONVERSATION_RUN_PREFIX, Store } from "@agex-ts/world";
import { kept, snapshotBranch } from "../src/lib/snapshot.js";
import { checkpoints } from "./sessions.mjs";
import { holdHub } from "./store.mjs";

/** @typedef {import("../src/lib/image-compact.js").Img} Img */

const STORE = "workspace.sqlite";
export const BACKUP = "workspace.before-compact.sqlite";
const COPY = "workspace.compacting.sqlite";
/** Sessions at once: each may have an image in the browser. */
const LANES = 4;

/** @param {string} file */
const withLogs = (file) => [file, file + "-wal", file + "-shm", file + "-journal"];

/** @param {string} file @param {string} sql */
function run(file, sql) {
    const db = new DatabaseSync(file);
    try { return db.prepare(sql).all(); } finally { db.close(); }
}

/**
 * @param {string} path the Hub's directory, with the Hub stopped
 * @param {{ compactImage: (image: Img) => Promise<Img> }} options
 */
export async function compactHub(path, { compactImage }) {
    const { directory, release } = await holdHub(path);
    const [original, backup, copy] = [STORE, BACKUP, COPY].map((name) => join(directory, name));
    try {
        if (existsSync(backup)) throw new Error(`${backup} is still there from last time. Delete it first, if the Hub has been fine since.`);
        for (const file of withLogs(copy)) rmSync(file, { force: true });
        run(original, "PRAGMA wal_checkpoint(TRUNCATE)");
        const before = statSync(original).size;
        const { bavail, bsize } = statfsSync(directory);
        // The copy, and SQLite's own of it while it's made smaller.
        if (bavail * bsize < before * 2) throw new Error(`Not enough free space: this needs about ${Math.ceil(before * 2 / 1e9)} GB for a while.`);
        closeSync(openSync(copy, "wx", 0o600));
        run(original, `VACUUM INTO '${copy.replaceAll("'", "''")}'`);

        const done = await squash(copy, compactImage);
        run(copy, "VACUUM");
        await compare(original, copy, done.sessions);
        const [{ integrity_check: sound }] = run(copy, "PRAGMA integrity_check");
        if (sound !== "ok") throw new Error("The smaller store is damaged");
        run(copy, "PRAGMA wal_checkpoint(TRUNCATE)");

        // A log left beside the store would be taken for the new one's.
        for (const file of [original, copy]) {
            if (withLogs(file).slice(1).some(existsSync)) throw new Error("The store is in use");
        }
        linkSync(original, backup);
        renameSync(copy, original);
        return { sessions: done.sessions.length, whole: done.whole, before, after: statSync(original).size, backup };
    } finally {
        for (const file of withLogs(copy)) rmSync(file, { force: true });
        release();
    }
}

/** @template T @param {string} file @param {(store: Store) => Promise<T>} work */
async function opened(file, work) {
    const kv = await Sqlite.open({ path: file });
    try { return await work(await Store.open(kv)); } finally { kv.close(); }
}

/** @param {string} file @param {(image: Img) => Promise<Img>} compactImage */
const squash = (file, compactImage) => opened(file, async (store) => {
    const { repo } = store;
    const names = await store.sessions();
    /** An image is often in many messages. @type {Map<string, Promise<Img>>} */
    const made = new Map();
    const compact = (/** @type {Img} */ image) => {
        const key = image.mediaType + image.data;
        const small = made.get(key) ?? compactImage(image);
        made.set(key, small);
        return small;
    };
    /** @type {string[]} */
    const sessions = [];
    /** @type {string[]} */
    const whole = [];
    for (const name of names) {
        // A helper's work is merged by the commit it started from, and an
        // unfinished turn is recovered onto the one it had reached.
        const root = name.split(".")[0];
        const busy = names.some((other) => other.startsWith(root + ".")) || await repo.store.has(checkpoints + root);
        (busy ? whole : sessions).push(name);
    }
    const left = [...sessions];
    await Promise.all(Array.from({ length: LANES }, async () => {
        for (let name = left.shift(); name !== undefined; name = left.shift()) {
            const next = name + ".compact";
            const head = await repo.branches.get(name);
            const at = await snapshotBranch(store, head, next, { session: name }, { compact, thumbnail: compact });
            await repo.branches.delete(name, { expected: head });
            await repo.branches.create(name, at);
            await repo.branches.delete(next);
        }
    }));
    // Nothing else has the store open, so nothing it lets go of is in use.
    await repo.gc({ minAge: 0 });
    return { sessions, whole };
});

/** A message with its images taken out, and how many there were.
 *  @param {any} body */
function withoutImages(body) {
    let images = 0;
    const text = JSON.stringify(body, function (key, value) {
        if (key !== "images" || !Array.isArray(value)) return value;
        return value.map(({ data, mediaType, ...rest }) => {
            if (typeof data === "string" && data && mediaType) images++;
            return rest;
        });
    });
    return { text, images };
}

/** Throws unless `copy` has all that `original` does now.
 *  @param {string} original @param {string} copy @param {string[]} squashed */
const compare = (original, copy, squashed) => opened(original, (was) => opened(copy, async (is) => {
    const lost = (/** @type {string} */ what) => new Error(`The smaller store doesn’t match at ${what}, so the store was left as it was.`);
    const names = (await was.repo.branches.list()).sort();
    if (!isDeepStrictEqual(names, (await is.repo.branches.list()).sort())) throw lost("its sessions");
    for (const name of names) {
        const [from, to] = await Promise.all([was, is].map(({ repo }) => repo.branches.get(name)));
        const [old, now] = await Promise.all([was.repo.snapshot({ commit: from }), is.repo.snapshot({ commit: to })]);
        const all = squashed.includes(name);
        if (!all && from !== to) throw lost(name);
        const keys = [...await old.raw.keys()].filter((key) => !all || kept(key)).sort();
        if (!isDeepStrictEqual(keys, [...await now.raw.keys()].sort())) throw lost(name);
        for (const key of keys) {
            const [a, b] = await Promise.all([old, now].map(({ raw }) => raw.get(key)));
            if (a && b && Buffer.compare(a, b) === 0) continue;
            if (!all || !key.startsWith(CONVERSATION_RUN_PREFIX)) throw lost(name);
            const [c, d] = await Promise.all([old, now].map((from) => from.get(key).then(withoutImages)));
            if (!isDeepStrictEqual(c, d)) throw lost(name);
        }
    }
    // What's beside the branches: images, calls, the trash, the Hub's identity.
    for (const prefix of ["world:", "studio/"]) {
        let count = 0;
        for await (const [key, value] of was.repo.store.items(prefix)) {
            const other = await is.repo.store.get(key);
            if (!other || Buffer.compare(value, other) !== 0) throw lost(key);
            count++;
        }
        for await (const _ of is.repo.store.keys(prefix)) count--;
        if (count) throw lost(prefix);
    }
}));
