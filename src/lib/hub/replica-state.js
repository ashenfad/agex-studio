import { ROOT_COMMIT } from "@agex-ts/kvgit";
import { PLANE_PREFIX } from "@agex-ts/world";
import { kept } from "../snapshot.js";

/** Where a device's copy says which Hub revision it holds, and since
 *  when. Written with the values, so the two can't disagree. */
export const COPY_KEY = `${PLANE_PREFIX}studio/replica`;

/**
 * What a Hub sends a device: how to get from revision `base` (null: from
 * nothing) to the one asked for, then every changed value as stored.
 * @typedef {{ base: string | null, count: number, bytes: number, removed: string[], state: string }} ReplicaHeader
 * @typedef {ReplicaHeader | [string, Uint8Array][]} ReplicaBlock
 */

/**
 * A digest of every key a replica holds and its stored size. Both ends
 * compute it from their own keyset, so a device notices when its copy and
 * the Hub's revision have come apart. It reads no values, which would
 * mean the whole session after each turn. The transport protects those.
 *
 * @param {import("@agex-ts/kvgit").Repo<any>} repo @param {string} commit
 */
export async function replicaState(repo, commit) {
    const { added, sizes } = await repo.diff(ROOT_COMMIT, commit);
    const keys = [...added].filter((key) => kept(key) && key !== COPY_KEY).sort();
    // Entries written by an early kvgit record no size.
    const unsized = keys.filter((key) => typeof sizes.get(key)?.[1] !== "number");
    const values = unsized.length ? await (await repo.snapshot({ commit })).raw.getMany(unsized) : new Map();
    const rows = keys.map((key) => [key, sizes.get(key)?.[1] ?? values.get(key)?.length]);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(rows)));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
