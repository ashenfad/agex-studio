/**
 * An app database's epochs (`db/<id>/<n>`: see `app-db.js`), as a copy of
 * one reads them.
 */

import { UnknownCommitError, cborCodec } from "@agex-ts/kvgit";
import { DB_BRANCHES } from "../app-db.js";

/** Database `id`'s log name: its epochs are `<log>/<n>`. @param {string} id */
export const dbLog = (id) => `${DB_BRANCHES}${id}`;

/** The epoch number of `branch` of log `log`, or null if it isn't one. @param {string} log @param {string} branch */
export function epochOf(log, branch) {
    const m = /^(0|[1-9][0-9]*)$/.exec(branch.startsWith(`${log}/`) ? branch.slice(log.length + 1) : "");
    return m === null ? null : Number(m[1]);
}

/**
 * Where the snapshot of the epoch whose tip is `commit` was taken in
 * the epoch before, if this repository has that commit: what the epoch
 * holds of the one before.
 * @param {import("@agex-ts/kvgit").Repo<unknown>} repo @param {string} commit
 * @returns {Promise<{ branch: string, base: string } | null>}
 */
export async function takenAt(repo, commit) {
    const snapshot = await repo.snapshot({ commit });
    const bytes = await snapshot.raw.get("epoch");
    if (bytes === undefined) return null;
    const previous = /** @type {{ previous?: { branch?: unknown, base?: unknown } | null }} */ (cborCodec.decode(bytes))?.previous;
    if (typeof previous?.branch !== "string" || typeof previous.base !== "string") return null;
    try {
        await repo.getCommit(previous.base);
    } catch (e) {
        if (e instanceof UnknownCommitError) return null;
        throw e;
    }
    return { branch: previous.branch, base: previous.base };
}
