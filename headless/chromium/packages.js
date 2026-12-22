// npm packages for the agent's code, pdf.js and esbuild, from the CDNs local
// Studio uses. The Hub fetches them itself, so the code's own browser stays
// offline: an import is all it can ask for, and only from esm.sh.
import { PDFJS_URL } from "../../src/lib/cdn.js";

export const ESM = "https://esm.sh";
const ORIGINS = [ESM, new URL(PDFJS_URL).origin];

const FETCH_MS = 20_000;
const KEEP_MS = 10 * 60_000;
const KEEP_BYTES = 64 << 20;

/** @typedef {{ at: number, status: number, contentType: string, body: Buffer }} File */
/** @typedef {ReturnType<typeof createPackages>} Packages */

/** `get(url)`: a module's type and text. Kept a while: every run starts
 *  with an empty browser.
 *  @param {{ fetch?: typeof globalThis.fetch, now?: () => number }} [options] */
export function createPackages({ fetch = globalThis.fetch, now = Date.now } = {}) {
    /** @type {Map<string, File>} */
    const kept = new Map();
    let bytes = 0;

    /** @param {string} url */
    function drop(url) {
        bytes -= kept.get(url)?.body.length ?? 0;
        kept.delete(url);
    }

    /** @param {string} url @returns {Promise<File>} */
    return async function get(url) {
        const hit = kept.get(url);
        if (hit && now() - hit.at < KEEP_MS) return hit;
        const signal = AbortSignal.timeout(FETCH_MS);
        const { origin } = new URL(url);
        if (!ORIGINS.includes(origin)) throw new Error("Refused package address");
        let at = url;
        let response;
        for (let hops = 0; ; hops++) {
            if (new URL(at).origin !== origin || hops > 5) throw new Error("Refused package address");
            response = await fetch(at, { redirect: "manual", signal });
            const next = response.status >= 300 && response.status < 400 && response.headers.get("location");
            if (!next) break;
            at = new URL(next, at).href;
        }
        const file = {
            at: now(), status: response.status,
            contentType: response.headers.get("content-type") ?? "text/plain",
            body: Buffer.from(await response.arrayBuffer()),
        };
        drop(url);
        if (response.ok && file.body.length <= KEEP_BYTES / 4) {
            kept.set(url, file);
            bytes += file.body.length;
            for (const old of kept.keys()) {
                if (bytes <= KEEP_BYTES) break;
                drop(old);
            }
        }
        return file;
    };
}
