// PDFs for the agent's `pdf`, read by the same pdf.js local Studio uses.
// A PDF can be anyone's, so each is opened in an empty, offline browser of
// its own beside the ones code runs in, never in the Hub's process.
import { readFile } from "node:fs/promises";
import { PDFJS_URL, PDFJS_WORKER_URL } from "../../src/lib/cdn.js";

const ORIGIN = "https://pdf.invalid";
const DOCUMENT = new URL("../../src/lib/pdf-document.js", import.meta.url);
const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; img-src blob: data:; font-src data:; style-src 'unsafe-inline'";
/** The longest one step (opening, or a page) may take. */
const STEP_MS = 60_000;

/** @returns {Promise<import("../../src/lib/pdf-document.js").PdfDocument>} */
export async function openPdf(browser, packages, data, stepMs = STEP_MS) {
    const files = {
        "/pdf.mjs": () => packages(PDFJS_URL),
        "/pdf.worker.mjs": () => packages(PDFJS_WORKER_URL),
        "/document.js": async () => ({ status: 200, body: await readFile(DOCUMENT) }),
    };
    // Before a page waits on it: no network, say, isn't a broken PDF.
    for (const file of ["/pdf.mjs", "/pdf.worker.mjs"]) {
        if ((await files[file]().catch(() => null))?.status !== 200) throw new Error("the Hub couldn't download pdf.js, which reads PDFs");
    }
    const context = await browser.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false });
    const close = () => context.close().catch(() => {});
    /** Runs in the page, for as long as a step may take. */
    async function step(page, run, arg) {
        let timer;
        const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("it took too long")), stepMs); });
        try {
            return await Promise.race([page.evaluate(run, arg), late]);
        } catch (error) {
            void close();
            // Playwright's own words and the page's stack aside.
            throw new Error(String(error.message).replace(/^page\.evaluate: (\w*Error: )?/, "").split("\n")[0]);
        } finally {
            clearTimeout(timer);
        }
    }
    try {
        await context.route("**/*", async (route) => {
            const url = route.request().url();
            if (url === ORIGIN + "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>", headers: { "Content-Security-Policy": POLICY } });
            const file = url.startsWith(ORIGIN) && await files[url.slice(ORIGIN.length)]?.().catch(() => null);
            return file ? route.fulfill({ status: file.status, contentType: "text/javascript", body: file.body, headers: { "Content-Security-Policy": POLICY } }) : route.abort();
        });
        const page = await context.newPage();
        await page.goto(ORIGIN);
        const count = await step(page, async (bytes) => {
            const [pdfjs, { openDocument }] = await Promise.all([import("/pdf.mjs"), import("/document.js")]);
            pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
            window.pdf = await openDocument(pdfjs, bytes);
            return window.pdf.count;
        }, data);
        return {
            count,
            text: (n) => step(page, (n) => window.pdf.text(n), n),
            render: (n, scale) => step(page, ([n, scale]) => window.pdf.render(n, scale), [n, scale]),
            close,
        };
    } catch (error) {
        await close();
        throw error;
    }
}
