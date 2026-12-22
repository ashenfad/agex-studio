/**
 * One PDF, read with pdf.js: its page count, a page's text and a page as
 * a PNG. It needs a page's canvas and imports nothing, so the Hub loads
 * this file as it is in the browser it keeps for the agent's code.
 */

/** A canvas's PNG bytes. @param {HTMLCanvasElement} canvas */
async function pngOf(canvas) {
    const blob = await new Promise((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("the page could not be encoded"))), "image/png"),
    );
    return new Uint8Array(await /** @type {Blob} */ (blob).arrayBuffer());
}

/**
 * A page's text from pdf.js's text items, with the separators their
 * positions imply: pdf.js marks some line ends (`hasEOL`) but not the
 * space between two runs of text (a change of font, a table's cells),
 * so a gap along the line is a space and a move to another line is a
 * line break.
 *
 * @param {any[]} items
 */
export function pageText(items) {
    let text = "";
    /** @type {{ y: number, end: number } | null} */
    let last = null;
    for (const item of items) {
        if (typeof item?.str !== "string") continue; // marked content, no text
        const [, , c = 0, d = 0, x = 0, y = 0] = Array.isArray(item.transform) ? item.transform : [];
        // the font's size, from its matrix
        const size = Math.hypot(c, d) || item.height || 1;
        if (last !== null && item.str !== "" && !text.endsWith("\n")) {
            if (Math.abs(y - last.y) > size / 2) text += "\n";
            else if (x - last.end > size * 0.1 && !/\s$/.test(text) && !/^\s/.test(item.str)) text += " ";
        }
        text += item.str;
        if (item.hasEOL) text += "\n";
        if (item.str !== "" || item.hasEOL) last = { y, end: x + (item.width ?? 0) };
    }
    return text.trim();
}

/**
 * What a PDF gives, its pages numbered from 1. `close` lets go of it.
 *
 * @typedef {{
 *   count: number,
 *   text(page: number): Promise<string>,
 *   render(page: number, scale: number): Promise<{ png: Uint8Array, width: number, height: number }>,
 *   close(): Promise<unknown>,
 * }} PdfDocument
 */

/**
 * @param {any} pdfjs  pdf.js, pointed at its worker
 * @param {Uint8Array} data  taken over by pdf.js
 * @returns {Promise<PdfDocument>}
 */
export async function openDocument(pdfjs, data) {
    const doc = await pdfjs.getDocument({ data }).promise;
    return {
        count: doc.numPages,
        text: async (n) => pageText((await (await doc.getPage(n)).getTextContent()).items),
        async render(n, scale) {
            const page = await doc.getPage(n);
            const viewport = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
            return { png: await pngOf(canvas), width: canvas.width, height: canvas.height };
        },
        close: () => doc.destroy(),
    };
}
