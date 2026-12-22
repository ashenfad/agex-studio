/**
 * Phonic's session tokens, for calls on Phonic (`src/lib/phonic-channel.js`).
 * Phonic's REST API answers only its own site's pages (its CORS allows
 * https://phonic.ai alone), so a page can't mint a token on a key: the
 * helper mints one with the account's key, which no page holds, and the
 * page opens Phonic's conversation socket with it, which takes any page.
 * A token is good for a few minutes; the socket checks it only as it
 * opens, so a call outlasts it.
 *
 * A web-standard handler behind the helper's gate (`helper.js`), which
 * has already checked the host, the origin and the pairing.
 *
 * Routes:
 *   GET  /phonic/health  whether it has a key
 *   POST /phonic/token   mints a token, as {token, expires_at}
 *   GET  /phonic/voices  the account's voices, its own among them, as {voices: [{id, name, description}]}
 */

export const DEFAULT_PHONIC_URL = "https://api.phonic.ai";

/** How long a token lasts: a call opens its socket at once, and opens it
 *  again on the same token when the connection drops and is resumed. */
const TOKEN_SECONDS = 300;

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

/** @param {string} text */
function parsed(text) {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/**
 * @param {object} options
 * @param {string} [options.apiKey]  the Phonic account's key (ph_…)
 * @param {string} [options.apiUrl]
 * @param {number} [options.perMinute]  tokens a minute, at most
 * @param {number} [options.timeoutMs]
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]
 * @param {(line: string) => void} [options.log]
 * @returns {(request: Request) => Promise<Response>}
 */
export function createPhonicHandler(options = {}) {
    const { apiKey, apiUrl = DEFAULT_PHONIC_URL, perMinute = 6, timeoutMs = 15_000, fetch: fetchImpl = globalThis.fetch, now = Date.now, log = () => {} } = options;
    /** When each token of the last minute was asked for, oldest first. */
    let minted = /** @type {number[]} */ ([]);

    /**
     * What Phonic answered on the account's key, or why there's nothing.
     * @param {string} what  for the log
     * @param {string} path
     * @param {RequestInit} init
     * @param {Record<string, string>} cors
     * @returns {Promise<{ answer: any } | { failed: Response }>}
     */
    async function ask(what, path, init, cors) {
        let response, text;
        try {
            response = await fetchImpl(apiUrl + path, {
                ...init,
                headers: { authorization: `Bearer ${apiKey}`, ...init.headers },
                signal: AbortSignal.timeout(timeoutMs),
            });
            text = await response.text();
        } catch (error) {
            const timedOut = error instanceof DOMException && error.name === "TimeoutError";
            log(`phonic ${what}: ${timedOut ? "timed out" : `unreachable (${error})`}`);
            return { failed: timedOut
                ? json(504, { error: "timeout", detail: `Phonic didn't answer in ${timeoutMs / 1000}s` }, cors)
                : json(502, { error: "unreachable", detail: String(error) }, cors) };
        }
        if (!response.ok) {
            log(`phonic ${what}: Phonic answered ${response.status}: ${text}`);
            return { failed: json(502, { error: "refused", status: response.status, phonic: parsed(text) }, cors) };
        }
        return { answer: parsed(text) };
    }

    /** @param {Record<string, string>} cors */
    const noKey = (cors) => json(503, { error: "no_key", detail: "the helper has no Phonic API key" }, cors);

    /** @param {Record<string, string>} cors */
    async function voices(cors) {
        if (!apiKey) return noKey(cors);
        const asked = await ask("voices", "/v1/voices", {}, cors);
        if ("failed" in asked) return asked.failed;
        const listed = asked.answer?.voices;
        if (!Array.isArray(listed)) return json(502, { error: "no_voices" }, cors);
        // without the links to samples, which are signed for this account
        const plain = listed.flatMap((voice) => (typeof voice?.id === "string" && voice.id !== ""
            ? [{ id: voice.id, name: typeof voice.name === "string" && voice.name ? voice.name : voice.id, description: typeof voice.description === "string" ? voice.description : "" }]
            : []));
        return json(200, { voices: plain }, cors);
    }

    /** @param {Record<string, string>} cors */
    async function mint(cors) {
        if (!apiKey) return noKey(cors);
        const at = now();
        minted = minted.filter((time) => at - time < 60_000);
        if (minted.length >= perMinute) {
            const wait = Math.ceil((minted[0] + 60_000 - at) / 1000);
            return json(429, { error: "too_many", detail: `at most ${perMinute} tokens a minute`, retry_after_seconds: wait }, { ...cors, "retry-after": String(wait) });
        }
        minted.push(at);
        const asked = await ask("mint", "/v1/auth/session_token", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ttl_seconds: TOKEN_SECONDS }),
        }, cors);
        if ("failed" in asked) return asked.failed;
        const { answer } = asked;
        if (typeof answer?.session_token !== "string") {
            log("phonic mint: no token in Phonic's answer");
            return json(502, { error: "no_token" }, cors);
        }
        log("minted a Phonic session token");
        return json(200, { token: answer.session_token, expires_at: answer.expires_at ?? null }, cors);
    }

    return async function handle(request) {
        const url = new URL(request.url);
        const origin = request.headers.get("origin");
        /** @type {Record<string, string>} */
        const cors = origin === null ? {} : { "access-control-allow-origin": origin, vary: "origin" };
        const route = `${request.method} ${url.pathname}`;
        if (route === "GET /phonic/health") return json(200, { ok: true, key: Boolean(apiKey) }, cors);
        if (route === "POST /phonic/token") return mint(cors);
        if (route === "GET /phonic/voices") return voices(cors);
        if (["/phonic/health", "/phonic/token", "/phonic/voices"].includes(url.pathname)) return json(405, { error: "method" }, cors);
        return json(404, { error: "route" }, cors);
    };
}
