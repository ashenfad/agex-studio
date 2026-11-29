/**
 * The full image a transcript image stands for. A tool's image kept by
 * reference is held in its run record as a smaller copy, with a `ref`
 * to the full image in the store's media store (`store.media`), which
 * keeps it until a sweep lets it go. The transcript shows the smaller
 * copy, and the full image when one is opened.
 */

/** @typedef {{ data: string, mediaType: string, ref?: import("agex-ts").ImageRef }} RecordImage */

/**
 * The full image `image` refers to, as a Blob of its media type; null
 * when it refers to none (it's whole already), or `media` no longer
 * keeps it, or can't be read.
 *
 * @param {RecordImage} image
 * @param {{ get(sha256: string): Promise<Uint8Array | null> }} media
 * @returns {Promise<Blob | null>}
 */
export async function readFullImage(image, media) {
    if (image.ref === undefined) return null;
    try {
        const bytes = await media.get(image.ref.sha256);
        return bytes === null ? null : new Blob([new Uint8Array(bytes)], { type: image.ref.mediaType });
    } catch {
        return null;
    }
}
