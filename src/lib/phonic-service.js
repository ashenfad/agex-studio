/**
 * Phonic as a call service (`calls.js`), known without its channel: the
 * channel (`phonic-channel.js`) loads only as a call on it connects.
 *
 * Phonic's API answers only its own site's pages, so a page can't start
 * a call on a key: the local helper holds the account's key
 * (`PHONIC_API_KEY`) and mints each call a session token
 * (`minter/phonic.js`), and the page opens Phonic's socket with it.
 */

import { deferredChannel, voiceName } from "./calls.js";
import { errorText } from "./errors.js";
import { helperBase, helperHeaders, helperUnpaired, helperUnreachable } from "./helper-client.js";

/** The voice calls use unless the settings name another: Phonic's default. */
export const PHONIC_VOICE = "sabrina";
/** Its standard voices, its default first, for when its own list
 *  (`phonicVoices`) can't be had: https://docs.phonic.ai/docs/build/agents/voices.
 *  A voice it doesn't know refuses the call as it starts. */
export const PHONIC_VOICES = [
    "sabrina", "grant", "sandeep", "landon", "shelby", "mason", "virginia", "eleanor", "gabrielle",
    "paula", "nolan", "roberto", "hikari", "tomoya", "eloise", "jerome", "daniela", "juliana",
    "valeria", "eduardo", "henri", "kourtney", "kaspar", "mei", "stella", "karoline", "amelia",
    "william", "joon", "hana", "mia", "derek", "divya", "alice", "karin", "phillip", "jackson", "gina",
    "michelle",
];

/** Phonic, or the helper, turned a call away, in words for the person. */
export class PhonicError extends Error {
    /** @param {string} message */
    constructor(message) {
        super(message);
        this.name = "PhonicError";
    }
}

/**
 * Why the helper didn't mint, from its answer.
 *
 * @param {string} url
 * @param {number} status
 * @param {any} body
 */
export function phonicRefusal(url, status, body) {
    const error = body?.error;
    if (error === "unpaired") return helperUnpaired(url).message;
    if (error === "no_key") return "The local helper has no Phonic key: set PHONIC_API_KEY where it runs (its .env, or your shell) and restart it.";
    if (error === "too_many") return `Too many calls started in the last minute: try again in ${body.retry_after_seconds ?? 60}s.`;
    if (error === "timeout") return "Phonic didn't answer the helper in time: try again.";
    if (error === "unreachable") return "The helper couldn't reach Phonic.";
    if (error === "refused") {
        const said = body.phonic?.error?.message ?? (typeof body.phonic === "string" ? body.phonic : null);
        return `Phonic refused the helper's key (${body.status})${said ? `: ${said}` : "."}`;
    }
    // a helper from before Phonic: it has no such route
    if (status === 404) return "The local helper doesn't know Phonic: restart it from a studio checkout that does.";
    return `The helper answered ${status}${body?.detail ? `: ${body.detail}` : "."}`;
}

/**
 * What the helper at `url` answers about Phonic.
 *
 * @param {string} url
 * @param {string} path
 * @param {RequestInit} init
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<any>}
 * @throws {PhonicError}
 */
async function askHelper(url, path, init, fetchImpl = (u, i) => fetch(u, i)) {
    let response;
    try {
        response = await fetchImpl(helperBase(url) + path, {
            ...init,
            headers: { ...init.headers, ...helperHeaders(url) },
            credentials: "omit",
        });
    } catch {
        throw new PhonicError(helperUnreachable(url).message);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new PhonicError(phonicRefusal(url, response.status, body));
    return body;
}

/**
 * A session token for one call, from the helper at `url`.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<string>}
 * @throws {PhonicError}
 */
export async function mintPhonicToken(url, fetchImpl) {
    const body = await askHelper(url, "/phonic/token", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, fetchImpl);
    if (typeof body?.token !== "string") throw new PhonicError("The helper answered without a token.");
    return body.token;
}

/**
 * The voices Phonic has for the helper's account, its own among them.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ id: string, name: string, description: string }[]>}
 * @throws {PhonicError}
 */
export async function phonicVoices(url, fetchImpl) {
    const body = await askHelper(url, "/phonic/voices", { method: "GET" }, fetchImpl);
    if (!Array.isArray(body?.voices)) throw new PhonicError("The helper answered without Phonic's voices.");
    return body.voices;
}

/**
 * Whether the helper at `url` can start Phonic calls, in words for the
 * person: it mints a token, which starts nothing and bills nothing.
 *
 * @param {string} url
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ ok: boolean, text: string }>}
 */
export async function checkPhonic(url, fetchImpl) {
    try {
        await mintPhonicToken(url, fetchImpl);
        return { ok: true, text: "The helper answers, and Phonic takes its key." };
    } catch (e) {
        return { ok: false, text: errorText(e) };
    }
}

/**
 * A channel for one call, in the voice the settings name.
 *
 * @param {import("./settings.js").Settings} settings
 * @param {() => Promise<string>} mint  a session token
 */
export function phonicOn(settings, mint) {
    const voice = settings.phonicVoice || PHONIC_VOICE;
    return deferredChannel(
        async () => (await import("./phonic-channel.js")).phonicChannel({ voice, mint }),
        { name: voiceName(voice), hasFace: false },
    );
}

/** Phonic, its tokens from the helper in the settings.
 *  @type {import("./calls.js").CallService} */
export const phonicService = {
    id: "phonic",
    label: "Phonic",
    open: (settings) => phonicOn(settings, () => mintPhonicToken(settings.helperUrl)),
};
