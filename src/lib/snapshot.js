/**
 * A session as it is now, without its history: one commit from the root
 * holding what a commit holds, less what only makes sense with the
 * history behind it.
 *
 * Left out: the cache (what an agent keeps for its own later work), the
 * agent's own git (its commits are in the history that goes), and the
 * studio's record of where each turn started (what undo checks out, also
 * in that history). The files, the conversation, its folds, and the rest
 * stay.
 *
 * The conversation's images are made small on the way
 * (`compactConversation`): in a long session with screenshots nearly
 * all of its bytes are those screenshots, and a snapshot travels
 * wherever the session does (its sync, its bundles, its gists). Given
 * a media store, it keeps them by reference: each a thumbnail in the
 * record, its full image in the store, outside the history.
 */

import { CACHE_PREFIX, CONVERSATION_INDEX_KEY, CONVERSATION_RUN_PREFIX, FILE_PREFIX, FOLD_PREFIX, GIT_KEY, META_PREFIX, PLANE_PREFIX, inForce } from "@agex-ts/world";
import { byReference } from "agex-ts";
import { isBinaryAppFile } from "./app-assets.js";
import { APP_DIR } from "./app-files.js";
import { compactImage, referenceThumbnail, thumbnailImage } from "./image-compact.js";
import { VARIABLES_KEY, variablesOf } from "./variables.js";

/** The studio's per-turn undo points, on its plane. */
const TURNS_PREFIX = `${PLANE_PREFIX}studio/turns/`;

/** Whether a snapshot keeps `key`. @param {string} key */
export function kept(key) {
    return !key.startsWith(CACHE_PREFIX) && key !== GIT_KEY && !key.startsWith(TURNS_PREFIX);
}

/** @typedef {import("./image-compact.js").Img} Img */
/** @typedef {Img & { kind?: "image", ref?: import("agex-ts").ImageRef }} RecordImage */
/**
 * @typedef {{
 *   compact?: (image: Img) => Promise<Img>,
 *   thumbnail?: (image: Img) => Promise<Img>,
 *   media?: { store: Pick<import("@agex-ts/world").MediaStore, "put">, thumbnail?: (image: Img) => Promise<Img>, again?: boolean },
 * }} ImageOptions
 *   `media`: keep every image by reference in `media.store`, a
 *   thumbnail (`media.thumbnail`, `referenceThumbnail` by default) in
 *   the record; without it, images stay in the record. `again`: those
 *   that have a reference too, since the record's copy is the best there
 *   is, as on a Hub.
 */

/**
 * Branch `branch` (new) at a snapshot of commit `at`; its head.
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {string} at
 * @param {string} branch
 * @param {Record<string, unknown>} [info]
 * @param {ImageOptions} [images] how its images are made small
 *   (`compactConversation`)
 */
export async function snapshotBranch(store, at, branch, info = {}, images = {}) {
    const repo = store.repo;
    const source = await repo.snapshot({ commit: at });
    const keys = (await source.keys()).filter(kept);
    const values = await compactConversation(await source.getMany(keys), images);
    return rootBranch(store, branch, values, { from: at, ...info });
}

/** Branch `branch` (new) at one commit holding `values`; that commit.
 *  @param {import("@agex-ts/world").Store} store @param {string} branch
 *  @param {Map<string, unknown>} values @param {Record<string, unknown>} info */
async function rootBranch({ repo }, branch, values, info) {
    await repo.branches.create(branch);
    const wt = await repo.worktree(branch);
    for (const [key, value] of values) wt.set(key, value);
    const result = await wt.commit({ info: { tool: "studio.snapshot", ...info } });
    return /** @type {string} */ (result.commit);
}

const VARIABLES = `${PLANE_PREFIX}studio/${VARIABLES_KEY}`;

/**
 * Branch `branch` (new) at the app alone, as commit `at` has it: the
 * files in its folder, and the session's variables they name, which its
 * page reads (`env`). Its head.
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {string} at
 * @param {string} branch
 */
export async function appBranch(store, at, branch) {
    const source = await store.repo.snapshot({ commit: at });
    const keys = await source.keys();
    const files = `${FILE_PREFIX}${APP_DIR}/`;
    const folder = `${META_PREFIX}${APP_DIR}`;
    // the folders it's in have records too
    const values = await source.getMany(keys.filter((key) => key.startsWith(files) || key.startsWith(`${folder}/`) || (key.startsWith(META_PREFIX) && `${folder}/`.startsWith(`${key}/`))));
    if (!values.has(`${files}index.html`) && !values.has(`${files}main.js`)) throw new Error("This session has no app to publish.");

    const decoder = new TextDecoder();
    const code = [...values].flatMap(([key, value]) => (key.startsWith(files) && value instanceof Uint8Array && !isBinaryAppFile(key) ? [decoder.decode(value)] : [])).join("\n");
    const names = (/** @type {string} */ word) => new RegExp(`\\b${word}\\b`).test(code);
    if (names("env")) {
        const used = Object.entries(variablesOf(await source.get(VARIABLES))).filter(([name]) => names(name));
        if (used.length > 0) values.set(VARIABLES, Object.fromEntries(used));
    }
    return rootBranch(store, branch, values, {});
}

/**
 * `values` (a commit's keys and values) with the conversation's images
 * made small. An image in a message the fold in force covers is one the
 * model is no longer sent, which only the transcript shows: it becomes
 * a thumbnail. Every other image is compacted, as a tool's new image
 * is. A run whose images all stay as they were keeps its body as it
 * was, and every other value is as it was.
 *
 * With `media`, every image is compacted and kept by reference instead,
 * folded or not, as agex keeps a tool's image (`byReference`): the full
 * image put in `media.store`, before this returns, and a thumbnail with
 * a `ref` to it in the record; one too small to be worth it stays whole.
 * The sweep lets go of the full images no session needs. An image that
 * has a reference already is left as it is, with or without `media`,
 * unless `media.again`.
 *
 * The runs are agex's run records: a run body's `messages`, each with
 * `parts`, a tool result's images in its `images`, as
 * `{ kind: "image", data, mediaType }`. A value of any other shape is
 * left alone.
 *
 * @param {Map<string, unknown>} values
 * @param {ImageOptions} [opts]
 * @returns {Promise<Map<string, unknown>>}
 */
export async function compactConversation(values, { compact = compactImage, thumbnail = thumbnailImage, media } = {}) {
    const index = /** @type {{ runs?: unknown } | undefined} */ (values.get(CONVERSATION_INDEX_KEY));
    const ids = Array.isArray(index?.runs) ? index.runs.filter((id) => typeof id === "string") : [];
    /** @type {[string, { messages: any[] }][]} */
    const runs = [];
    for (const id of ids) {
        const body = /** @type {any} */ (values.get(`${CONVERSATION_RUN_PREFIX}${id}`));
        if (Array.isArray(body?.messages)) runs.push([id, body]);
    }
    if (runs.length === 0) return values;

    const folded = foldedMessages(runs.map(([, body]) => body), [...values]
        .filter(([key, value]) => key.startsWith(FOLD_PREFIX) && typeof (/** @type {any} */ (value)?.through) === "string")
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, value]) => /** @type {import("@agex-ts/world").Fold} */ (value)));

    /** Compacted, then by reference in the media store.
     *  @param {Img} image @returns {Promise<RecordImage>} */
    const byRef = async (image) => {
        if (media === undefined) return image;
        const full = await compact(image);
        const [kept] = await byReference([{ kind: "image", data: full.data, mediaType: full.mediaType }], /** @type {import("@agex-ts/world").MediaStore} */ (media.store), media.thumbnail ?? ((i) => referenceThumbnail(i)));
        return /** @type {RecordImage} */ (kept);
    };

    const out = new Map(values);
    for (const [id, body] of runs) {
        const small = await smallerRun(body, (message) => (media !== undefined ? byRef : folded.has(message?.id) ? thumbnail : compact), media?.again);
        if (small !== body) out.set(`${CONVERSATION_RUN_PREFIX}${id}`, small);
    }
    return out;
}

/**
 * The ids of the messages the fold in force covers, which the model is no
 * longer sent.
 *
 * @param {readonly { messages: readonly any[] }[]} runs  the conversation's, oldest first
 * @param {readonly import("@agex-ts/world").Fold[]} folds  oldest first
 */
export function foldedMessages(runs, folds) {
    const order = runs.flatMap((run) => run.messages.map((m) => (typeof m?.id === "string" ? m.id : "")));
    const fold = inForce(folds, order.filter((id) => id !== ""));
    /** @type {Set<string>} */
    const folded = new Set();
    if (fold !== null) {
        // from its first message (the start, for a fold with none) through its anchor;
        // a fold whose first message isn't here covers nothing that can be told
        const start = typeof fold.first === "string" ? order.indexOf(fold.first) : 0;
        const end = order.indexOf(fold.through);
        if (start !== -1) for (const id of order.slice(start, end + 1)) if (id !== "") folded.add(id);
    }
    return folded;
}

/**
 * Run `body` with its tools' images made small, each message's by what
 * `smallFor` gives for it (nothing: they stay). The same body when none
 * changed.
 *
 * @template {{ messages: any[] }} B
 * @param {B} body
 * @param {(message: any) => ((image: Img) => Promise<RecordImage>) | undefined} smallFor
 * @param {boolean} [again]  those that have a reference too
 * @returns {Promise<B>}
 */
export async function smallerRun(body, smallFor, again = false) {
    let changed = false;
    const messages = [];
    for (const message of body.messages) {
        const small = smallFor(message);
        const parts = [];
        if (small && Array.isArray(message?.parts)) for (const part of message.parts) parts.push(await smallerPart(part, small, again));
        if (parts.every((part, i) => part === message.parts[i])) messages.push(message);
        else {
            messages.push({ ...message, parts });
            changed = true;
        }
    }
    return changed ? { ...body, messages } : body;
}

/** `part` with its images made small by `small`: the same part when
 *  it has none, or none changed. An image with a reference is in its
 *  smaller form already, and stays.
 *  @param {any} part @param {(image: Img) => Promise<RecordImage>} small
 *  @param {boolean} [again] that one too */
async function smallerPart(part, small, again = false) {
    if (part?.kind !== "tool_result" || !Array.isArray(part.images)) return part;
    // one at a time: each holds a decoded bitmap and a canvas while it's re-encoded
    const images = [];
    for (const image of part.images) {
        if (typeof image?.data !== "string" || typeof image?.mediaType !== "string" || (image.ref !== undefined && !again)) {
            images.push(image);
            continue;
        }
        const out = await small({ data: image.data, mediaType: image.mediaType });
        if (out.data === image.data && out.ref === undefined) images.push(image);
        else images.push({ ...image, data: out.data, mediaType: out.mediaType, ...(out.ref !== undefined && { ref: out.ref }) });
    }
    return images.some((image, i) => image !== part.images[i]) ? { ...part, images } : part;
}
