import { formatBytes } from "../bytes.js";

// Render HTML, SVG and Markdown as source. Only raster images get an
// image URL, so saved files can't run scripts or request subresources.
const raster = new Map([
    ["png", "image/png"], ["gif", "image/gif"], ["webp", "image/webp"],
    ["jpeg", "image/jpeg"], ["jpg", "image/jpeg"],
]);

/**
 * Bound decoding and DOM work even when a large file is stored locally.
 * @param {string} path
 * @param {Uint8Array} bytes
 * @returns {{ text: string } | { image: Blob } | { message: string }}
 */
export function filePreview(path, bytes) {
    const mime = raster.get(/\.([a-z]+)$/i.exec(path)?.[1].toLowerCase() ?? "");
    const limit = (mime ? 8 : 1) * 1024 * 1024;
    if (bytes.byteLength > limit) {
        return { message: `This file is too large to preview (${formatBytes(bytes.byteLength)}).` };
    }
    if (mime) return { image: new Blob([new Uint8Array(bytes)], { type: mime }) };
    try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return text.includes("\0") ? { message: "Binary file." } : { text };
    } catch {
        return { message: "This file is not UTF-8 text." };
    }
}
