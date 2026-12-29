/**
 * Bundles: a session as one file (`.agex`), to keep, share or open
 * elsewhere.
 *
 * A bundle is a line naming the format, a line of JSON saying what it
 * holds, and a kvgit pack (gzip CBOR, as sync pushes: see kvgit's
 * "Pack sync") of the session's commits from its root:
 *
 *     agex-bundle 1\n
 *     {"format": 1, "title": …, "head": …, "shape": "everything" | "current" | "app", …}\n
 *     <pack bytes>
 *
 * Format 2 carries, after the pack, the full images its head refers to
 * (a tool's image kept by reference is a thumbnail in the run record and
 * the full image in the store's media store, outside the history): the
 * header says how long the pack is and lists each image by its SHA-256
 * and length, in the order their bytes follow.
 *
 *     agex-bundle 1\n
 *     {"format": 2, …, "pack": <bytes>, "media": [{"sha256": …, "bytes": …}, …]}\n
 *     <pack bytes><each image's bytes>
 *
 * A bundle with no images to carry is format 1, which every studio
 * opens. The first line stays as it is in format 2, so a studio from
 * before it reads the header and refuses the bundle naming its format.
 *
 * `everything` carries the whole history; `current` the session as it
 * is now, one commit without that history (see `snapshot`), a fraction
 * of the size; `app` its app alone (`appBranch`).
 * Opening one imports it as a new session (a fork of what it holds, so
 * its conversation is that session's own), or switches to the session
 * an earlier import of it made.
 */

import { ExpiredCommitError, applyWire, walkDelta } from "@agex-ts/kvgit";
import { decodePack, encodePack } from "@agex-ts/kvgit/github";
import { sha256Hex } from "@agex-ts/world";
import { mediaInUse } from "agex-ts";

export const BUNDLE_MAGIC = "agex-bundle 1\n";

const SHA256 = /^[0-9a-f]{64}$/;

/**
 * What a bundle says it holds. `pack` and `media` are format 2's.
 *
 * @typedef {{ sha256: string, bytes: number }} MediaEntry
 * @typedef {{ format: 1 | 2, title: string, head: string, shape: "everything" | "current" | "app", commits: number, exportedAt: number, pack?: number, media?: MediaEntry[] }} BundleHeader
 * @typedef {{ sha256: string, bytes: Uint8Array }} BundleImage
 */

/**
 * The commits from the root to `head`, as a bundle, carrying `media`
 * (format 2) when there are any.
 *
 * @param {import("@agex-ts/kvgit").KVStore} kv
 * @param {string} head
 * @param {{ title: string, shape: BundleHeader["shape"] }} about
 * @param {readonly BundleImage[]} [media] the full images it carries
 *   (`bundleMedia`)
 */
export async function encodeBundle(kv, head, about, media = []) {
    /** @type {import("@agex-ts/kvgit").WireCommit[]} */
    const commits = [];
    try {
        for await (const wc of walkDelta(kv, { want: head })) commits.push(wc);
    } catch (e) {
        if (e instanceof ExpiredCommitError) throw new Error("This session’s oldest history is gone. Choose “Current state” instead.");
        throw e;
    }
    const pack = await encodePack(commits, { kernel: "ts", base: null });
    /** @type {BundleHeader} */
    const header = { format: media.length > 0 ? 2 : 1, title: about.title, head, shape: about.shape, commits: commits.length, exportedAt: Date.now() };
    if (media.length > 0) {
        header.pack = pack.length;
        header.media = media.map((m) => ({ sha256: m.sha256, bytes: m.bytes.byteLength }));
    }
    const top = new TextEncoder().encode(`${BUNDLE_MAGIC}${JSON.stringify(header)}\n`);
    const out = new Uint8Array(top.length + pack.length + media.reduce((n, m) => n + m.bytes.byteLength, 0));
    out.set(top, 0);
    out.set(pack, top.length);
    let at = top.length + pack.length;
    for (const m of media) {
        out.set(m.bytes, at);
        at += m.bytes.byteLength;
    }
    return out;
}

/**
 * A bundle's header, and where its pack starts and ends; an error
 * naming what is wrong when the bytes aren't a bundle this studio reads.
 *
 * @param {Uint8Array} bytes
 * @returns {{ header: BundleHeader, packAt: number, packEnd: number }}
 */
export function readBundleHeader(bytes) {
    const magic = new TextEncoder().encode(BUNDLE_MAGIC);
    if (bytes.length < magic.length || magic.some((b, i) => bytes[i] !== b)) {
        throw new Error("this isn't an agex studio bundle (.agex)");
    }
    const end = bytes.indexOf(0x0a, magic.length);
    if (end < 0) throw new Error("the bundle's header is cut short");
    /** @type {any} */
    let header;
    try {
        header = JSON.parse(new TextDecoder().decode(bytes.subarray(magic.length, end)));
    } catch {
        throw new Error("the bundle's header isn't JSON");
    }
    if ((header?.format !== 1 && header?.format !== 2) || typeof header.head !== "string") {
        throw new Error(`the bundle is format ${JSON.stringify(header?.format)}, which this studio doesn't read`);
    }
    const packAt = end + 1;
    let packEnd = bytes.length;
    if (header.format === 2) {
        const whole = (/** @type {unknown} */ n) => typeof n === "number" && Number.isInteger(n) && n >= 0;
        const media = header.media;
        if (!whole(header.pack) || !Array.isArray(media) || !media.every((m) => SHA256.test(m?.sha256) && whole(m?.bytes))) {
            throw new Error("the bundle's header doesn't say where its images are");
        }
        packEnd = packAt + header.pack;
        const total = media.reduce((n, m) => n + m.bytes, packEnd);
        if (total !== bytes.length) throw new Error(total > bytes.length ? "the bundle is cut short" : "the bundle has more in it than its header says");
    }
    return { header: { ...header, title: typeof header.title === "string" ? header.title : "" }, packAt, packEnd };
}

/**
 * The full images a bundle carries, each checked against its SHA-256;
 * none for a format 1 bundle.
 *
 * @param {Uint8Array} bytes
 * @returns {Promise<BundleImage[]>}
 * @throws Error when an image isn't what the header says it is
 */
export async function readBundleMedia(bytes) {
    const { header, packEnd } = readBundleHeader(bytes);
    /** @type {BundleImage[]} */
    const out = [];
    let at = packEnd;
    for (const { sha256, bytes: n } of header.media ?? []) {
        const image = bytes.slice(at, at + n);
        at += n;
        if ((await sha256Hex(image)) !== sha256) throw new Error("the bundle's images aren't what its header says: it may be damaged");
        out.push({ sha256, bytes: image });
    }
    return out;
}

/**
 * Put the full images a bundle carries in `media`, so the references
 * its commits hold find them; how many. For a bundle whose commits are
 * here already (an earlier import of it); a new one's go with its
 * commits (`applyBundle`).
 *
 * @param {Uint8Array} bytes
 * @param {Pick<import("@agex-ts/world").MediaStore, "put">} media
 */
export async function putBundleMedia(bytes, media) {
    const images = await readBundleMedia(bytes);
    for (const image of images) await media.put(image.bytes);
    return images.length;
}

/**
 * Write a bundle's commits into `kv` as branch `branch` (which must not
 * exist), and its images into `media`; its header.
 *
 * The pack is read and checked first, so a damaged bundle writes
 * nothing; then the images, so a reference never lands without its
 * image; then the commits. Commits that don't land take with them the
 * images this call added (not those `media` held before).
 *
 * @param {import("@agex-ts/kvgit").KVStore} kv
 * @param {Uint8Array} bytes
 * @param {string} branch
 * @param {{ media?: Pick<import("@agex-ts/world").MediaStore, "put" | "has" | "delete"> }} [opts]
 */
export async function applyBundle(kv, bytes, branch, { media } = {}) {
    const { header, packAt, packEnd } = readBundleHeader(bytes);
    const pack = await decodePack(bytes.subarray(packAt, packEnd));
    if (pack.tip !== header.head) throw new Error("the bundle's pack doesn't end at the head its header names");
    /** @type {string[]} */
    const added = [];
    if (media !== undefined) {
        for (const image of await readBundleMedia(bytes)) {
            if (!(await media.has(image.sha256))) added.push(image.sha256);
            await media.put(image.bytes);
        }
    }
    try {
        await applyWire(kv, pack.commits, { createBranch: branch });
    } catch (e) {
        if (media !== undefined && added.length > 0) await media.delete(added).catch(() => undefined);
        throw e;
    }
    return header;
}

/**
 * The full images a bundle of `ref` (`<session>` or `<session>@<commit>`)
 * carries: what its head still needs (agex's `mediaInUse`, with the
 * horizon `runs`), as `media` (the store's media store by default) gives
 * them; one it doesn't have stays a thumbnail. With the media store
 * empty, and `media` reaching nowhere else (`reaches`: a read-through
 * one reading the sync repo), there are none, and the session's runs
 * (an old one's hold their images inline) aren't read.
 *
 * @param {import("@agex-ts/world").Store} store
 * @param {string} ref
 * @param {{ runs?: number, media?: Pick<import("@agex-ts/world").MediaStore, "get">, reaches?: boolean }} [opts]
 * @returns {Promise<BundleImage[]>}
 */
export async function bundleMedia(store, ref, { media = store.media, reaches = false, ...opts } = {}) {
    let any = reaches;
    if (!any) {
        for await (const _ of store.media.list()) {
            any = true;
            break;
        }
    }
    if (!any) return [];
    const ws = await store.resolve(ref);
    /** @type {Set<string>} */
    let inUse;
    try {
        inUse = await mediaInUse(ws, opts);
    } finally {
        await ws.close();
    }
    /** @type {BundleImage[]} */
    const out = [];
    for (const sha256 of [...inUse].sort()) {
        const bytes = await media.get(sha256);
        if (bytes !== null) out.push({ sha256, bytes });
    }
    return out;
}

/** A file name for a bundle of a session titled `title`. @param {string} title */
export function bundleFileName(title) {
    const slug = title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 50);
    return `${slug || "session"}.agex`;
}
