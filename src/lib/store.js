/**
 * The world's store, on IndexedDB, and what the studio keeps of its own
 * in it.
 *
 * A session is a branch of the store. What the studio keeps of its own
 * goes on the session's `studio` plane, so it rewinds with a checkout
 * and comes along on a fork: `meta` (title, when it was made and last
 * used), `turns/<runId>` (the head a turn started from, which is what
 * undoing that turn checks out), `source` (where an imported session
 * came from), `published` and `publishedApp` (the gists it and its app
 * alone were published to), `mail/turns` (how often mail woke it since
 * its owner wrote, on a Hub) and
 * `delegates/<name>` (each delegate asked, and whether its answer was
 * read).
 */

import { IndexedDB } from "@agex-ts/kvgit/backends/idb";
import { Store, petName } from "@agex-ts/world";
import { MAIL_TURNS_KEY } from "./hub/mail.js";
import { STORE_DB } from "./store-name.js";

/** @typedef {import("@agex-ts/world").Workspace} Workspace */

/** The plane the studio keeps its own records on. */
export const PLANE = "studio";

/** @type {Promise<Store> | null} */
let opening = null;

/** The store, opened once. */
export function openStore() {
    opening ??= IndexedDB.open({ dbName: STORE_DB }).then((kv) => Store.open(kv));
    return opening;
}

/**
 * A session as the list shows it. `source` says where an imported one
 * came from (the head of the bundle it was made from), so opening the
 * same bundle again finds it: kept on the plane apart from `meta`,
 * which a turn and a rename rewrite.
 * @typedef {{ name: string, title: string, createdAt: number, updatedAt: number, source?: SessionSource }} SessionInfo
 * @typedef {{ head: string, gist?: import("./gist.js").GistRef & { pinned: boolean } }} SessionSource
 */

/** Where each name made here is kept, for good: beside the sessions,
 *  so deleting one leaves its name taken. */
const NAMED = "studio/named/";
/** How many two-word names to try before one of three. */
const PAIRS = 8;

/**
 * A new session's name, such as `sleepy-otter`: a session id, never a
 * delegate's (no dot). It is claimed in `store` as it's given, so two tabs
 * can't take the same one, and a deleted session's is never given again:
 * notes, tags and library records elsewhere may still use it.
 *
 * @param {Store} store @param {() => number} [random]
 */
export async function newName(store, random = Math.random) {
    for (let tries = 0; tries < 100; tries++) {
        const pair = petName(random);
        const name = tries < PAIRS ? pair : `${petName(random).split("-")[0]}-${pair}`;
        if (await store.exists(name)) continue;
        if (await store.repo.store.cas(NAMED + name, new Uint8Array([1]), null)) return name;
    }
    throw new Error("Couldn't find an unused name for the session.");
}

/** Session `ws` as the list shows it. @param {Workspace} ws */
export async function metaOf(ws) {
    const plane = ws.plane(PLANE);
    const meta = /** @type {Partial<SessionInfo> | null} */ (await plane.get("meta"));
    const source = /** @type {SessionInfo["source"] | null} */ (await plane.get("source"));
    return {
        name: ws.session,
        title: meta?.title ?? "",
        createdAt: meta?.createdAt ?? 0,
        updatedAt: meta?.updatedAt ?? meta?.createdAt ?? 0,
        ...(source && { source }),
    };
}

/**
 * Make `child`, just forked, a session of its own: `meta` its record,
 * `source` where it came from (an import's bundle), else none, and never
 * what its parent published or how often mail woke it; committed as `tool`.
 *
 * @param {Workspace} child
 * @param {Record<string, unknown>} meta
 * @param {SessionSource | undefined} source
 * @param {string} tool
 */
export async function settleFork(child, meta, source, tool) {
    const plane = child.plane(PLANE);
    plane.set("meta", meta);
    if (source !== undefined) plane.set("source", source);
    else await plane.delete("source");
    await plane.delete("published");
    await plane.delete("publishedApp");
    await plane.delete(MAIL_TURNS_KEY);
    await child.autoCommit({ tool });
}
