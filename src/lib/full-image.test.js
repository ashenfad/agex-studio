import { describe, expect, it } from "vitest";
import { readFullImage } from "./full-image.js";

const SHA = "a".repeat(64);
const FULL = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const thumb = { data: "VEhVTUI=", mediaType: "image/webp" };
const byRef = { ...thumb, ref: { sha256: SHA, mediaType: "image/png", bytes: FULL.length } };

/** A media store holding `kept`, by SHA-256, that notes what it was asked. */
function media(/** @type {Record<string, Uint8Array>} */ kept) {
    /** @type {string[]} */
    const asked = [];
    return {
        asked,
        get: async (/** @type {string} */ sha256) => {
            asked.push(sha256);
            return kept[sha256] ?? null;
        },
    };
}

describe("an opened image's full image", () => {
    it("is read from the media store, as its own media type", async () => {
        const store = media({ [SHA]: FULL });
        const blob = await readFullImage(byRef, store);
        expect(blob?.type).toBe("image/png");
        expect(new Uint8Array(await /** @type {Blob} */ (blob).arrayBuffer())).toEqual(FULL);
        expect(store.asked).toEqual([SHA]);
    });

    it("is none for an image kept whole, which isn't looked for", async () => {
        const store = media({ [SHA]: FULL });
        expect(await readFullImage(thumb, store)).toBeNull();
        expect(store.asked).toEqual([]);
    });

    it("is none once the media store no longer keeps it, or can't be read", async () => {
        expect(await readFullImage(byRef, media({}))).toBeNull();
        const broken = {
            get: async () => {
                throw new Error("IndexedDB is closed");
            },
        };
        expect(await readFullImage(byRef, broken)).toBeNull();
    });
});
