// PDFs for the agent's `pdf`, read by the same pdf.js local Studio uses.
// A PDF can be anyone's, so each is opened in a page of its own.
import { PDFJS_URL, PDFJS_WORKER_URL } from "../../src/lib/cdn.js";
import { lib, openPage } from "./page.js";

const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src blob: data:; font-src data:; style-src 'unsafe-inline'";

/** @param {import("../browser-pool.mjs").Contexts} browser @param {import("./packages.js").Packages} packages
 *  @param {Uint8Array} data @param {number} [stepMs]
 *  @returns {Promise<import("../../src/lib/pdf-document.js").PdfDocument>} */
export async function openPdf(browser, packages, data, stepMs) {
    /** @type {Record<string, () => ReturnType<typeof lib>>} */
    const files = {
        "/pdf.mjs": () => packages(PDFJS_URL),
        "/pdf.worker.mjs": () => packages(PDFJS_WORKER_URL),
        "/document.js": () => lib("pdf-document.js"),
    };
    // Before a page waits on it: no network, say, isn't a broken PDF.
    for (const file of ["/pdf.mjs", "/pdf.worker.mjs"]) {
        if ((await files[file]().catch(() => null))?.status !== 200) throw new Error("the Hub couldn't download pdf.js, which reads PDFs");
    }
    const { step, close } = await openPage(browser, { policy: POLICY, serve: (at) => files[at]?.(), stepMs });
    const count = await step(async (bytes) => {
        const [pdfjs, { openDocument }] = await Promise.all([import("/pdf.mjs"), import("/document.js")]);
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
        window.pdf = await openDocument(pdfjs, bytes);
        return window.pdf.count;
    }, data);
    return {
        count,
        text: (n) => step((n) => window.pdf.text(n), n),
        render: (n, scale) => step(([n, scale]) => window.pdf.render(n, scale), /** @type {[number, number]} */ ([n, scale])),
        close,
    };
}
