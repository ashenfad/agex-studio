/**
 * What a store keeps of a session published as a gist (`gist.js`),
 * whether this browser's or a Hub's: the gist on the session's plane, and
 * a store tag for each version, `published/<slug>/<n>`.
 */

import { PLANE } from "./store.js";

/** @typedef {import("./gist.js").GistRef} GistRef */
/** `everything` with its history, `current` as it is now, `app` its app
 *  alone (`bundle.js`).
 *  @typedef {import("./bundle.js").BundleHeader["shape"]} Shape */

/** Where the session's plane keeps the gist. The app alone has its own:
 *  GitHub keeps a gist's earlier versions, so in the session's, the
 *  conversation could still be read. @param {Shape} shape */
const recordOf = (shape) => (shape === "app" ? "publishedApp" : "published");

/**
 * The gist `ws` was published to as `shape`, if it was, from here or a
 * device it synced from. A fork's record is its parent's, and doesn't
 * count.
 *
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {Shape} shape
 * @param {string} [name] the session, when `ws` only shows it
 * @returns {Promise<GistRef | null>}
 */
export async function publishedTo(ws, shape, name = ws.session) {
    const record = /** @type {any} */ (await ws.plane(PLANE).get(recordOf(shape)));
    return record?.session === name ? { owner: record.owner, id: record.id, slug: record.slug, revision: record.revision } : null;
}

/** @param {import("@agex-ts/world").Workspace} ws @param {GistRef} gist @param {Shape} shape */
export async function recordPublished(ws, { owner, id, slug, revision }, shape) {
    ws.plane(PLANE).set(recordOf(shape), { owner, id, slug, revision, shape, session: ws.session, at: Date.now() });
    await ws.autoCommit({ tool: "studio.publish", gist: id });
}

/**
 * Tag what was published as its slug's next version.
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {Parameters<import("@agex-ts/world").Store["tags"]["add"]>[0]} source
 * @param {GistRef} gist
 * @param {{ shape: Shape, session: string, title: string }} about
 */
export async function tagPublished(store, source, { owner, id, slug, revision }, about) {
    const prefix = `published/${slug}/`;
    const versions = [...(await store.tags.list()).keys()].filter((tag) => tag.startsWith(prefix)).length;
    await store.tags.add(source, `${prefix}${versions + 1}`, { info: { gist: { owner, id, revision }, ...about } });
}
