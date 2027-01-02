// Images re-encoded by Chromium, as local Studio does in its page: what a
// session keeps, and one too large for a model on its way out.
import { compactImage, referenceThumbnail } from "../../src/lib/image-compact.js";
import { fitImage } from "../../src/lib/image-fit.js";
import { lib, openPage } from "./page.js";

/** @typedef {import("../../src/lib/image-fit.js").Img} Img */
/** @typedef {() => Promise<import("../browser-pool.mjs").Contexts>} Launched */
/** @typedef {Awaited<ReturnType<typeof openPage>>} Page */

// The image goes in as a data: URL, which the page fetches.
const POLICY = "default-src 'none'; script-src 'self'; connect-src data:";

/** `image` as a model takes it. One that can't be made smaller goes as it
 *  is, for the provider to judge.
 *  @param {Launched} launched @param {Img} image @returns {Promise<Img>} */
export async function fitForModel(launched, image) {
    try {
        return await fitImage(image, {
            shrink: (image, limit) => inPage(launched, (page) => page.step(
                async ([image, limit]) => (await import("/image-fit.js")).shrinkImage(image, limit), /** @type {[Img, number]} */ ([image, limit]))),
        });
    } catch (error) {
        console.warn("Hub: image not made smaller", error.message);
        return image;
    }
}

/** @type {(page: Page) => typeof import("../../src/lib/image-fit.js").reencode} */
const reencodeIn = (page) => (image, opts) => page.step(
    async ([image, opts]) => (await import("/image-fit.js")).reencode(image, opts), /** @type {[Img, typeof opts]} */ ([image, opts]));

/** `image` as a session keeps it: the same one when small, or when it can't
 *  be made much smaller. @param {Launched} launched @param {Img} image */
export function compactForRecord(launched, image) {
    return compactImage(image, { reencode: (image, opts) => inPage(launched, (page) => reencodeIn(page)(image, opts)) });
}

/**
 * What a whole chat's images are made small with, in one page: `compact` as
 * above, and `thumbnail` for one kept by reference. A WebP image was
 * compacted once and gains nothing from it again.
 *
 * @template T
 * @param {Launched} launched
 * @param {(images: Record<"compact" | "thumbnail", (image: Img) => Promise<Img>>) => Promise<T>} run
 */
export function shrinking(launched, run) {
    return inPage(launched, (page) => {
        const reencode = reencodeIn(page);
        return run({
            compact: async (image) => image.mediaType === "image/webp" ? image : compactImage(image, { reencode }),
            thumbnail: (image) => referenceThumbnail(image, { reencode }),
        });
    });
}

/** Browser grids use the same canvas as a local Studio, offline and
 * isolated from the sites in the session's tabs.
 * @param {Launched} launched @returns {typeof import("../../src/lib/grid.js").tileGrid} */
export function gridRenderer(launched) {
    return (frames, format) => inPage(launched, (page) => page.step(
        async ([frames, format]) => (await import("/grid.js")).tileGrid(frames, format),
        /** @type {[typeof frames, typeof format]} */ ([frames, format])));
}

/** @template T @param {Launched} launched @param {(page: Page) => Promise<T>} run */
async function inPage(launched, run) {
    const page = await openPage(await launched(), {
        policy: POLICY, serve: (at) => at === "/grid.js" || at === "/image-fit.js" || at === "/bytes.js" ? lib(at.slice(1)) : null,
    });
    try {
        return await run(page);
    } finally {
        await page.close();
    }
}
