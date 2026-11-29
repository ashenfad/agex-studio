/**
 * The page's side of the minter: the local helper's routes (`pnpm
 * helper`, minter/) that hold the Nuance key and mint the persona's
 * session tokens, one per call. Requests go without cookies, with the
 * key this browser paired with (`helper-client.js`); the helper answers
 * only the studio's own pages, and only a paired browser.
 */

import { helperHeaders } from "./helper-client.js";

/** The setup the studio's calls are minted with unless the settings
 *  name another: the persona that fronts a session. */
export const SETUP = "builder";

/** The service the minter mints for. */
export const MINTER_SERVICE = "nuance";

/** A minter that couldn't mint, in words for the person. */
export class MinterError extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = "MinterError";
    }
}

/** @param {string} url */
function base(url) {
    return url.trim().replace(/\/+$/, "");
}

/** @param {string} url */
function unreachable(url) {
    // a refused origin reads the same: the minter answers it without CORS headers
    return `The local helper didn't answer at ${base(url)}. Is it running (pnpm helper, or pnpm minter), and does it answer this page?`;
}

/**
 * Why the minter refused, from its answer.
 *
 * @param {number} status
 * @param {any} body
 * @returns {string}
 */
export function minterRefusal(status, body, setup = SETUP) {
    const error = body?.error;
    if (error === "unpaired") return "This browser isn't paired with the local helper: enter the code it printed, under Pair below.";
    if (error === "no_key") return "The minter has no Nuance API key: put NUANCE_API_KEY in its .env and restart it.";
    if (error === "setup") return `The minter has no setup named ${setup}.`;
    if (error === "too_many") return `Too many calls started in the last minute: try again in ${body.retry_after_seconds ?? 60}s.`;
    if (error === "timeout") return "Nuance didn't answer the minter in time: try again.";
    if (error === "unreachable") return "The minter couldn't reach Nuance.";
    if (error === "refused") {
        const said = body.nuance?.detail ?? body.nuance?.message ?? (typeof body.nuance === "string" ? body.nuance : null);
        const code = body.nuance?.code ?? body.nuance?.error?.code ?? null;
        return `Nuance refused the token (${body.status}${code ? `, ${code}` : ""})${said ? `: ${typeof said === "string" ? said : JSON.stringify(said)}` : "."}`;
    }
    return `The minter answered ${status}${body?.detail ? `: ${body.detail}` : "."}`;
}

/**
 * A session token for one call.
 *
 * @param {string} url  the minter's
 * @param {typeof fetch} [fetchImpl]
 * @param {string} [setup]  the minter's setup to mint for
 * @returns {Promise<string>}
 * @throws {MinterError}
 */
export async function mintToken(url, fetchImpl = fetch, setup = SETUP) {
    let response;
    try {
        response = await fetchImpl(`${base(url)}/token`, {
            method: "POST",
            headers: { "content-type": "application/json", ...helperHeaders(url) },
            body: JSON.stringify({ setup }),
            credentials: "omit",
        });
    } catch {
        throw new MinterError(unreachable(url));
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new MinterError(minterRefusal(response.status, body, setup));
    if (typeof body?.token !== "string") throw new MinterError("The minter answered without a token.");
    return body.token;
}

/**
 * Whether the minter answers and can mint, in words for the person.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @param {string} [setup]  the setup calls are minted for
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function checkMinter(url, fetchImpl = fetch, setup = SETUP) {
    let response;
    try {
        response = await fetchImpl(`${base(url)}/health`, { headers: helperHeaders(url), credentials: "omit" });
    } catch {
        return { ok: false, text: unreachable(url) };
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) return { ok: false, text: minterRefusal(response.status, body) };
    if (!body?.key) return { ok: false, text: minterRefusal(503, { error: "no_key" }) };
    if (!Array.isArray(body.setups) || !body.setups.includes(setup)) return { ok: false, text: minterRefusal(404, { error: "setup" }, setup) };
    return { ok: true, text: "The helper answers, with a Nuance key." };
}

/**
 * The minter's setups for its service, to choose one from; none when it
 * doesn't answer.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ name: string, description: string }[]>}
 */
export async function minterSetups(url, fetchImpl = fetch) {
    try {
        const response = await fetchImpl(`${base(url)}/setups`, { headers: helperHeaders(url), credentials: "omit" });
        const body = response.ok ? await response.json() : null;
        if (!Array.isArray(body)) return [];
        return body
            .filter((setup) => typeof setup?.name === "string" && (setup.service ?? MINTER_SERVICE) === MINTER_SERVICE)
            .map((setup) => ({ name: setup.name, description: typeof setup.description === "string" ? setup.description : "" }));
    } catch {
        return [];
    }
}
