/**
 * `pdf`, a host object: a workspace PDF's page count, its pages as PNGs
 * written into the workspace (for view_image), and its text.
 *
 * pdf.js needs a canvas, so it runs here on the page, not in the code's
 * worker; it loads from the jsDelivr CDN on first use, its own worker
 * with it. A Hub, with no page of its own, says how it opens one. Pages
 * are numbered from 1, as a reader shows them.
 */

import { hostFactory, typedHost, withCall } from "@agex-ts/world";
import { z } from "zod";
import { inWorkspace, parentOf, writeFile } from "./ws-paths.js";
import { errorText } from "./errors.js";
import { loadModule, PDFJS_URL, PDFJS_WORKER_URL } from "./cdn.js";
import { openDocument } from "./pdf-document.js";

/** The pages rendered when none are named: bounds "render this PDF"
 *  against an 800-page document. */
const DEFAULT_PAGES = 20;

/** A stand-in for pdf.js a test has set, or null. @type {any} */
let pdfjs = null;

/** pdf.js, pointed at its worker, loaded once; a failed load is tried
 *  again on the next call. */
async function loadPdfjs() {
    if (pdfjs !== null) return pdfjs;
    return loadModule(PDFJS_URL, (mod) => {
        mod.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        return mod;
    });
}

/** Test seam: a stand-in for pdf.js, with its `getDocument({data})
 *  .promise` → `{numPages, getPage(n)}` shape; null restores the real
 *  one. @param {any} fake */
export function _setPdfjsForTesting(fake) {
    pdfjs = fake;
}

/** @typedef {import("./pdf-document.js").PdfDocument} PdfDocument */

/** Open a PDF on this page. @param {Uint8Array} data @returns {Promise<PdfDocument>} */
const openHere = async (data) => openDocument(await loadPdfjs(), data);

/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/** @typedef {import("@agex-ts/world").HostCall} HostCall */

/** Read the PDFs in one session's workspace. */
export class Pdf {
    /** @param {Workspace} ws @param {(data: Uint8Array) => Promise<PdfDocument>} [open] */
    constructor(ws, open = openHere) {
        this._ws = ws;
        this._document = open;
    }

    /** How many pages the PDF at `path` has. */
    pages = withCall(
        /** @param {HostCall | undefined} call @param {string} path */
        (call, path) => this._with(call, "pdf.pages", path, async ({ doc }) => doc.count),
    );

    /**
     * Render pages of the PDF at `path` to PNGs: `pages` (from 1; the
     * first 20 when left out) at `scale` (2, about 144 DPI, by default),
     * each written to `dir` (by default `<name>-pages/` beside the PDF) as
     * `page-<n>.png`.
     */
    render = withCall(
        /**
         * @param {HostCall | undefined} call
         * @param {string} path
         * @param {{ pages?: number[], scale?: number, dir?: string }} [options]
         */
        (call, path, options = {}) => this._with(call, "pdf.render", path, async ({ doc, src, fs }) => {
            const pages = this._pages("pdf.render", doc.count, options.pages, DEFAULT_PAGES);
            const stem = src.slice(src.lastIndexOf("/") + 1).replace(/\.pdf$/i, "");
            const dir = inWorkspace("pdf.render", this._ws.root, options.dir ?? `${parentOf(src)}/${stem}-pages`);
            const scale = options.scale ?? 2;
            const out = [];
            for (const n of pages) {
                const { png, width, height } = await doc.render(n, scale);
                const target = `${dir}/page-${n}.png`;
                await writeFile(fs, target, png);
                out.push({ page: n, path: target, width, height });
            }
            return out;
        }),
    );

    /**
     * The text of pages of the PDF at `path` (from 1; every page when
     * left out), as `{page, text}`: what the PDF holds as text, so a
     * scanned page reads empty (render it instead).
     */
    text = withCall(
        /**
         * @param {HostCall | undefined} call
         * @param {string} path
         * @param {{ pages?: number[] }} [options]
         */
        (call, path, options = {}) => this._with(call, "pdf.text", path, async ({ doc }) => {
            const out = [];
            for (const n of this._pages("pdf.text", doc.count, options.pages, doc.count)) out.push({ page: n, text: await doc.text(n) });
            return out;
        }),
    );

    /**
     * What `use` makes of the PDF at `path`, let go of after.
     *
     * @template T
     * @param {HostCall | undefined} call @param {string} label @param {string} path
     * @param {(opened: { doc: PdfDocument, src: string, fs: Workspace["files"]["fs"] }) => Promise<T>} use
     */
    async _with(call, label, path, use) {
        const fs = (call?.ws ?? this._ws).files.fs;
        const src = inWorkspace(label, this._ws.root, path);
        /** @type {Uint8Array} */
        let bytes;
        try {
            bytes = await fs.read(src);
        } catch {
            throw new Error(`${label}: no file at ${src}`);
        }
        /** @type {PdfDocument} */
        let doc;
        try {
            // pdf.js takes over the buffer it is given: hand it a copy
            doc = await this._document(bytes.slice());
        } catch (e) {
            throw new Error(`${label}: ${src} could not be read as a PDF: ${errorText(e)}`);
        }
        try {
            return await use({ doc, src, fs });
        } finally {
            await doc.close().catch(() => {});
        }
    }

    /** The pages asked for, checked, or the first `fallback`.
     *  @param {string} label @param {number} count @param {number[] | undefined} asked @param {number} fallback */
    _pages(label, count, asked, fallback) {
        if (asked === undefined) return Array.from({ length: Math.min(count, fallback) }, (_, i) => i + 1);
        for (const n of asked) {
            if (n < 1 || n > count) throw new Error(`${label}: there is no page ${n}; the PDF has ${count}, numbered from 1`);
        }
        return asked;
    }
}

const pageList = z.array(z.number().int()).optional();

/** `pdf` as the profile grants it: one per session, its arguments
 *  checked. `open`: how to open a PDF, when not on this page.
 *  @param {(data: Uint8Array) => Promise<PdfDocument>} [open] */
export function pdfHost(open) {
    return typedHost(
        hostFactory((ws) => new Pdf(ws, open)),
        {
            pages: { args: { path: z.string() }, returns: z.number() },
            render: {
                args: {
                    path: z.string(),
                    options: z
                        .strictObject({ pages: pageList, scale: z.number().min(0.5).max(4).optional(), dir: z.string().optional() })
                        .optional(),
                },
                returns: z.array(z.object({ page: z.number(), path: z.string(), width: z.number(), height: z.number() })),
            },
            text: {
                args: { path: z.string(), options: z.strictObject({ pages: pageList }).optional() },
                returns: z.array(z.object({ page: z.number(), text: z.string() })),
            },
        },
    );
}
