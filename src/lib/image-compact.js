/**
 * Images as a session keeps them. A screenshot is stored in its turn's
 * record, so every later commit holds it, and it travels wherever the
 * session does: its sync (where one commit has to fit in one request),
 * its bundles and its gists. So an image is kept re-encoded when it is
 * large and the re-encoding is much smaller:
 *
 * - `compactImage`, for an image a tool just returned: WebP at the
 *   quality a request's images are fitted at. A screenshot of a busy
 *   page (a map, a game, a photo) is several times smaller as WebP than
 *   as PNG; a small or flat one, whose PNG is already small, is kept as
 *   it came, every pixel.
 * - `thumbnailImage`, for an image the model is no longer sent (a fold
 *   replaced the messages it's in with a summary), which only the
 *   transcript still shows: its longest side at most `THUMB_SIDE`, at a
 *   lower quality.
 * - `referenceThumbnail`, for an image kept by reference: the run record
 *   holds a thumbnail, as `thumbnailImage` makes one, and the full image
 *   goes to the store's media store (agex's `SessionOptions.media`).
 *   `sessionMedia` says whether a session keeps images that way.
 *
 * An image this browser can't decode or encode is kept as it came.
 */

import { reencode as browserReencode } from "./image-fit.js";

/** @typedef {{ data: string, mediaType: string }} Img */
/** @typedef {(image: Img, opts: { maxSide?: number, quality?: number }) => Promise<Img>} Reencode */

/** An image with no more base64 than this is kept as it came. */
export const COMPACT_MIN = 100_000;
/** The most a re-encoding may be, as a share of the original's base64,
 *  to be kept in its place: a smaller saving isn't worth the loss. */
export const KEEP_RATIO = 0.75;
/** A thumbnail's longest side, in pixels. */
export const THUMB_SIDE = 480;
/** A thumbnail's quality. */
export const THUMB_QUALITY = 0.7;
/** An image with no more base64 than this is kept whole rather than by
 *  reference: about what its thumbnail would be, so a reference would
 *  save little and lose the image once the full one is swept. */
export const THUMB_MIN = 40_000;

/**
 * Whether sessions keep their tools' images by reference, and sync
 * carries the full images on the repo's media branch (`media-sync.js`)
 * so another device can fetch them. Off, sessions keep their images
 * whole, and those that hold references keep working: the full images
 * read from this device's media store, the smaller copies elsewhere.
 */
export const IMAGES_BY_REFERENCE = true;

/**
 * `image` as a session keeps it when a tool returns it: re-encoded as
 * WebP when that pays, else as it came.
 *
 * @param {Img} image
 * @param {{ reencode?: Reencode }} [opts]
 * @returns {Promise<Img>}
 */
export function compactImage(image, { reencode = browserReencode } = {}) {
    return smaller(image, () => reencode(image, {}));
}

/**
 * `image` as a thumbnail for the transcript, when that pays, else as it
 * came.
 *
 * @param {Img} image
 * @param {{ reencode?: Reencode }} [opts]
 * @returns {Promise<Img>}
 */
export function thumbnailImage(image, { reencode = browserReencode } = {}) {
    return smaller(image, () => reencode(image, { maxSide: THUMB_SIDE, quality: THUMB_QUALITY }));
}

/**
 * The thumbnail a run record keeps for `image` when the full image goes
 * by reference: as `thumbnailImage` makes one, for any image past
 * `THUMB_MIN`. Answers `image` itself when it is no larger, or the
 * thumbnail saves too little, or can't be made: agex then keeps it
 * whole, unreferenced.
 *
 * @param {Img} image
 * @param {{ reencode?: Reencode }} [opts]
 * @returns {Promise<Img>}
 */
export function referenceThumbnail(image, { reencode = browserReencode } = {}) {
    return smaller(image, () => reencode(image, { maxSide: THUMB_SIDE, quality: THUMB_QUALITY }), THUMB_MIN);
}

/**
 * The `media` option for an agex session: its tools' images by
 * reference, thumbnailed by `referenceThumbnail`, while
 * `IMAGES_BY_REFERENCE`; else none, and they are kept whole. `store` is
 * where full images are put and read (the workspace's store's media
 * store without it): a read-through one (`ReadThroughMedia`) has every
 * method of world's `MediaStore`, which agex's type names.
 *
 * @param {{ on?: boolean, store?: Pick<import("@agex-ts/world").MediaStore, "put" | "get" | "has" | "delete" | "list" | "sweep"> }} [opts]
 * @returns {{ media?: import("agex-ts").MediaOptions }}
 */
export function sessionMedia({ on = IMAGES_BY_REFERENCE, store } = {}) {
    if (!on) return {};
    return {
        media: {
            thumbnail: (image) => referenceThumbnail(image),
            ...(store !== undefined && { store: /** @type {import("@agex-ts/world").MediaStore} */ (/** @type {unknown} */ (store)) }),
        },
    };
}

/** What `make` gives for `image` when `image` is past `min` and that is
 *  at most `KEEP_RATIO` of it; else `image`.
 *  @param {Img} image @param {() => Promise<Img>} make @param {number} [min] @returns {Promise<Img>} */
async function smaller(image, make, min = COMPACT_MIN) {
    if (typeof image.data !== "string" || image.data.length <= min) return image;
    try {
        const out = await make();
        return out.data.length <= image.data.length * KEEP_RATIO ? out : image;
    } catch {
        return image;
    }
}
