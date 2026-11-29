/**
 * The page's side of the local helper (`pnpm helper`, minter/): the key
 * this browser paired with, and pairing.
 *
 * The helper answers a browser only with a key from pairing
 * (minter/pairing.js), which is how it tells the studio's page from
 * code the agent runs: both are on the studio's origin, but the agent's
 * code runs in a worker, which can't read `localStorage`, and its pages
 * in sandboxed iframes, which can't either. So the key lives here, in
 * `localStorage` under its own name, and nowhere a worker reaches: not
 * the settings object, not IndexedDB, not a session.
 */

import { readLocalJson, writeLocalJson } from "./local.js";

export const KEY_HEADER = "x-agex-helper-key";
/** This browser's keys, by the helper's URL. */
const STORAGE_KEY = "agex-studio-helper-keys";
export const DEFAULT_HELPER_URL = "http://127.0.0.1:8791";

/** A helper's URL without a trailing slash, as keys are filed. @param {string} url */
export function helperBase(url) {
    return (url.trim() || DEFAULT_HELPER_URL).replace(/\/+$/, "");
}

/** @returns {Record<string, string>} */
function keys() {
    const kept = readLocalJson(STORAGE_KEY);
    return kept !== null && typeof kept === "object" && !Array.isArray(kept) ? /** @type {Record<string, string>} */ (kept) : {};
}

/** The key this browser paired with the helper at `url`, if it has. @param {string} url */
export function helperKey(url) {
    const key = keys()[helperBase(url)];
    return typeof key === "string" && key !== "" ? key : null;
}

/** The headers a request to the helper at `url` goes with. @param {string} url
 *  @returns {Record<string, string>} */
export function helperHeaders(url) {
    const key = helperKey(url);
    return key === null ? {} : { [KEY_HEADER]: key };
}

/** @param {string} url @param {string | null} key */
function keep(url, key) {
    const all = keys();
    if (key === null) delete all[helperBase(url)];
    else all[helperBase(url)] = key;
    writeLocalJson(STORAGE_KEY, all);
}

/** Why the helper can't be used, in words for the person. */
export class HelperError extends Error {
    /** @param {string} code @param {string} message */
    constructor(code, message) {
        super(message);
        this.name = "HelperError";
        this.code = code;
    }
}

/** @param {string} url */
export const helperUnreachable = (url) =>
    new HelperError("unreachable", `The local helper isn't answering at ${helperBase(url)}. Is it running (pnpm helper in a studio checkout)?`);

/** @param {string} url */
export const helperUnpaired = (url) =>
    new HelperError("unpaired", `This browser isn't paired with the local helper at ${helperBase(url)}: enter the code it printed in Settings → Model or Settings → Calls.`);

/**
 * Whether this browser is paired with the helper at `url`: null when
 * the helper isn't answering, "outdated" for a helper from before
 * pairing (a minter that answers without the route).
 *
 * @param {string} url @param {typeof fetch} [fetchImpl]
 * @returns {Promise<boolean | null | "outdated">}
 */
export async function helperPaired(url, fetchImpl = (u, i) => fetch(u, i)) {
    try {
        const response = await fetchImpl(`${helperBase(url)}/pair`, { headers: helperHeaders(url), credentials: "omit" });
        if (response.status === 404) return "outdated";
        if (!response.ok) return null;
        return (await response.json())?.paired === true;
    } catch {
        return null;
    }
}

/**
 * Pairs this browser with the helper at `url`, with the code it printed.
 *
 * @param {string} url @param {string} code @param {typeof fetch} [fetchImpl]
 */
export async function pairHelper(url, code, fetchImpl = (u, i) => fetch(u, i)) {
    let response;
    try {
        response = await fetchImpl(`${helperBase(url)}/pair`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code }),
            credentials: "omit",
        });
    } catch {
        throw helperUnreachable(url);
    }
    const body = await response.json().catch(() => ({}));
    if (response.status === 403) throw new HelperError("code", "That isn't the code the helper printed. Check its terminal: after a few wrong ones it prints a new code.");
    if (!response.ok || typeof body?.key !== "string") throw new HelperError("pair", `The helper answered ${response.status}${body?.detail ? `: ${body.detail}` : "."}`);
    keep(url, body.key);
}

/** Unpairs this browser: the helper forgets its key, and so does the page.
 *  @param {string} url @param {typeof fetch} [fetchImpl] */
export async function unpairHelper(url, fetchImpl = (u, i) => fetch(u, i)) {
    try {
        await fetchImpl(`${helperBase(url)}/pair/forget`, {
            method: "POST",
            headers: { "content-type": "application/json", ...helperHeaders(url) },
            body: "{}",
            credentials: "omit",
        });
    } catch {
        // gone from the page regardless: the helper's copy is a digest
    }
    keep(url, null);
}
