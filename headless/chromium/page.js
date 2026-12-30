// A page for one job on something that isn't the Hub's own (a PDF, an
// app's source): an empty, offline context beside the ones code runs in,
// closed with the job, never the Hub's process. It loads what `serve`
// gives it, and nothing else.
import { readFile } from "node:fs/promises";

const ORIGIN = "https://page.invalid";
/** The longest one step may take. */
const STEP_MS = 60_000;

/** @typedef {{ status: number, contentType: string, body: Buffer }} Served */

/** A file of `src/lib`, for `serve`. @returns {Promise<Served>} */
export const lib = async (/** @type {string} */ name) => ({ status: 200, contentType: "text/javascript", body: await readFile(new URL("../../src/lib/" + name, import.meta.url)) });

/** `serve(at)`: what's at a path of the page's own, or at another site's
 *  URL, or nothing. `policy` is the page's, and its workers'.
 *  @param {import("../browser-pool.mjs").Contexts} browser
 *  @param {{ policy: string, serve: (at: string) => Promise<Served> | null | undefined, stepMs?: number }} options */
export async function openPage(browser, { policy, serve, stepMs = STEP_MS }) {
    const headers = { "Content-Security-Policy": policy, "Access-Control-Allow-Origin": "*" };
    const context = await browser.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false });
    const close = () => context.close().catch(() => {});
    try {
        await context.route("**/*", async (route) => {
            const url = route.request().url();
            if (url === ORIGIN + "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html>", headers });
            const file = await Promise.resolve(serve(url.startsWith(ORIGIN + "/") ? url.slice(ORIGIN.length) : url)).catch(() => null);
            return (file ? route.fulfill({ status: file.status, contentType: file.contentType, body: file.body, headers }) : route.abort()).catch(() => {});
        });
        const page = await context.newPage();
        await page.goto(ORIGIN);
        return {
            close,
            /** Runs in the page, for as long as a step may take.
             *  @template A, R @param {(arg: A) => R | Promise<R>} run @param {A} arg @returns {Promise<R>} */
            async step(run, arg) {
                /** @type {NodeJS.Timeout} */
                let timer;
                /** @type {Promise<never>} */
                const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("it took too long")), stepMs); });
                try {
                    return await Promise.race([page.evaluate(/** @type {any} its types unwrap handles */ (run), arg), late]);
                } catch (error) {
                    void close();
                    // Playwright's own words and the page's stack aside.
                    throw new Error(String(error.message).replace(/^page\.evaluate: (\w*Error: )?/, "").split("\n")[0]);
                } finally {
                    clearTimeout(timer);
                }
            },
        };
    } catch (error) {
        await close();
        throw error;
    }
}
