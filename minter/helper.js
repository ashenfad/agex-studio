/**
 * The local helper: the minter's routes (Nuance Live session tokens,
 * `handler.js`), Phonic's (`phonic.js`) and the ChatGPT plan's
 * (`chatgpt.js`) on one server,
 * behind one gate.
 *
 * The gate: a request from a browser has to carry a key from pairing
 * (`pairing.js`) in `x-agex-helper-key`. That is what keeps code the
 * agent runs, which shares the studio's origin, from minting tokens or
 * spending the plan. A browser's request is told by what a page can't
 * leave off: an `Origin`, or the `Sec-Fetch-*` headers every current
 * browser sends. A request with neither is a local program (curl, a
 * script), as trusted as anything that can read the helper's files.
 *
 * Left open, besides the preflight: the sign-in callback, which only
 * completes the sign-in its own `state` names, and pairing, which needs
 * the code the helper printed.
 *
 * Routes of its own:
 *   POST /pair         {"code"} in, {"key"} out: pairs this browser
 *   GET  /pair         {"paired"}: whether the key sent is one the helper gave
 *   POST /pair/forget  forgets the key sent, as its browser unpairs
 */

import { CALLBACK_PATH } from "./chatgpt.js";
import { DEFAULT_ORIGINS } from "./handler.js";

/** The header a paired browser sends its key in. */
export const KEY_HEADER = "x-agex-helper-key";

/**
 * @param {number} status
 * @param {unknown} body
 * @param {Record<string, string>} [headers]
 */
function json(status, body, headers = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
    });
}

/** Whether a browser sent `request`: it carries what a page can't leave off.
 *  @param {Request} request */
export function fromBrowser(request) {
    return request.headers.has("origin") || request.headers.has("sec-fetch-site") || request.headers.has("sec-fetch-mode");
}

/**
 * @param {object} options
 * @param {(request: Request) => Promise<Response>} options.minter  the Nuance minter's handler
 * @param {(request: Request) => Promise<Response>} options.chatgpt  the ChatGPT plan's handler
 * @param {(request: Request) => Promise<Response>} [options.phonic]  Phonic's session tokens (`phonic.js`)
 * @param {ReturnType<typeof import("./pairing.js").createPairing>} options.pairing
 * @param {string[]} options.hosts  the `host:port` values it answers to
 * @param {string[]} [options.origins]  the pages it answers
 * @param {(line: string) => void} [options.log]
 * @returns {(request: Request) => Promise<Response>}
 */
export function createHelper(options) {
    const { minter, chatgpt, phonic, pairing, hosts, origins = DEFAULT_ORIGINS, log = () => {} } = options;

    return async function handle(request) {
        const url = new URL(request.url);
        // the ChatGPT handler checks the callback's host and state itself
        if (url.pathname === CALLBACK_PATH) return chatgpt(request);

        // a page that rebinds its own name to this machine sends its name as the host
        if (!hosts.includes(url.host)) return json(421, { error: "host", detail: `this server answers as ${hosts.join(" or ")}` });
        const origin = request.headers.get("origin");
        if (origin !== null && !origins.includes(origin)) return json(403, { error: "origin", detail: `${origin} isn't one of the studio's pages` });
        /** @type {Record<string, string>} */
        const cors = origin === null ? {} : { "access-control-allow-origin": origin, vary: "origin" };

        if (request.method === "OPTIONS") {
            if (origin === null) return json(400, { error: "preflight", detail: "a preflight names its origin" });
            /** @type {Record<string, string>} */
            const headers = {
                ...cors,
                "access-control-allow-methods": "GET, POST",
                "access-control-allow-headers": `content-type, x-agex-session, ${KEY_HEADER}`,
                "access-control-max-age": "600",
            };
            // Chrome asks before a public page reaches a private address
            if (request.headers.get("access-control-request-private-network") === "true") {
                headers["access-control-allow-private-network"] = "true";
            }
            return new Response(null, { status: 204, headers });
        }

        const key = request.headers.get(KEY_HEADER);
        if (url.pathname === "/pair") {
            if (request.method === "GET") return json(200, { paired: await pairing.valid(key) }, cors);
            if (request.method !== "POST") return json(405, { error: "method" }, cors);
            // a page elsewhere could post a form without asking first; JSON it can't
            if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
                return json(415, { error: "content_type", detail: "pairing takes a JSON body" }, cors);
            }
            let body;
            try {
                body = JSON.parse(await request.text());
            } catch {
                return json(400, { error: "body", detail: 'the body is {"code": "…"}' }, cors);
            }
            const paired = await pairing.pair(body?.code);
            if (paired === null) return json(403, { error: "code", detail: "that isn't the code the helper printed (it prints a new one after a few wrong ones)" }, cors);
            return json(200, { key: paired }, cors);
        }

        if (fromBrowser(request) && !(await pairing.valid(key))) {
            return json(401, { error: "unpaired", detail: "this browser isn't paired with the helper: enter the code it printed in the studio's settings" }, cors);
        }
        if (url.pathname === "/pair/forget") {
            if (request.method !== "POST") return json(405, { error: "method" }, cors);
            if (key !== null) await pairing.forget(key);
            log("pairing: a browser unpaired");
            return json(200, { paired: false }, cors);
        }
        if (url.pathname.startsWith("/chatgpt/") || url.pathname.startsWith("/v1/")) return chatgpt(request);
        if (phonic !== undefined && url.pathname.startsWith("/phonic/")) return phonic(request);
        return minter(request);
    };
}
