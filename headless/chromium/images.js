// Images re-encoded by Chromium, as local Studio does in its page: what a
// session keeps, and one too large for a model on its way out.
import { compactImage } from "../../src/lib/image-compact.js";
import { fitImage } from "../../src/lib/image-fit.js";
import { lib, openPage } from "./page.js";

/** @typedef {import("../../src/lib/image-fit.js").Img} Img */
/** @typedef {() => Promise<import("playwright").Browser>} Launched */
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

/** `image` as a session keeps it: the same one when small, or when it can't
 *  be made much smaller. @param {Launched} launched @param {Img} image */
export function compactForRecord(launched, image) {
    return compactImage(image, {
        reencode: (image, opts) => inPage(launched, (page) => page.step(
            async ([image, opts]) => (await import("/image-fit.js")).reencode(image, opts), /** @type {[Img, typeof opts]} */ ([image, opts]))),
    });
}

/** @template T @param {Launched} launched @param {(page: Page) => Promise<T>} run */
async function inPage(launched, run) {
    const page = await openPage(await launched(), {
        policy: POLICY, serve: (at) => at === "/image-fit.js" || at === "/bytes.js" ? lib(at.slice(1)) : null,
    });
    try {
        return await run(page);
    } finally {
        await page.close();
    }
}
