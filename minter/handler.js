/**
 * The minter: mints Nuance Live session tokens for the studio's pages
 * with the account's API key, which no page may hold. A session token
 * starts one conversation, within 60 seconds of being minted, with the
 * settings it was minted with; the page does the rest of a call itself.
 *
 * A web-standard handler, a `Request` in and a `Response` out, so it
 * runs as written wherever something hands it requests: `serve.mjs`
 * runs it on Node.
 *
 * Routes:
 *   GET  /health   whether it has a key, and its setups' names
 *   GET  /setups   each setup's name, service, description, persona and delegation
 *   POST /token    {"setup": name}: mints a token, as {token, setup, warnings}
 */

/** The service this minter mints for, as the studio names it. */
export const SERVICE = "nuance";

/** The studio's own pages: the site and its dev and preview servers. */
export const DEFAULT_ORIGINS = [
    "https://agex.studio",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
];

export const DEFAULT_API_URL = "https://api.nuancelabs.ai";

/** The persona ids Nuance accepts in `personality.persona_id`, its default
 *  first. It has retired "sam" and "sonia", and refuses a call as either:
 *  https://docs.nuancelabs.ai/configure/personas. */
export const PERSONAS = ["mira"];

const SETUP_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const END_USER_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const INTERFACE_SETUP_KEYS = ["delegation", "video", "runtime_tools"];
const RUNTIME_TOOLS = ["stay_quiet", "end_call", "call_time", "switch_identity"];
const DELEGATIONS = ["client", "responses", "none"];
// Nuance speaks English only and refuses a prompt holding any other
// script; printable ASCII, tabs and newlines can't trip that.
const PLAIN_TEXT = /^[\x20-\x7E\t\n]*$/;

/**
 * A setup: the body the minter sends to `POST /session-tokens`, less
 * the `end_user_id` it adds, and a description for the studio.
 *
 * @typedef {object} Setup
 * @property {string} [description]
 * @property {Record<string, any>} token
 */

/** @param {unknown} value */
function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * What in `setup` Nuance would refuse at mint, or would refuse to run:
 * empty when nothing is.
 *
 * @param {string} name
 * @param {unknown} setup
 * @returns {string[]}
 */
export function setupProblems(name, setup) {
    const problems = [];
    if (!SETUP_NAME.test(name)) problems.push(`the name "${name}" isn't lowercase letters, digits and dashes`);
    if (!isObject(setup)) return [...problems, "a setup is a JSON object"];
    const { description, token, service } = /** @type {Record<string, any>} */ (setup);
    if (description !== undefined && typeof description !== "string") problems.push("description is a string");
    // the service a setup's calls are made on, which the studio lists it under: only Nuance Live's are minted here
    if (service !== undefined && service !== SERVICE) problems.push(`service is "${SERVICE}", the one this minter mints for`);
    if (!isObject(token)) return [...problems, "token is the object sent to POST /session-tokens"];

    if ("end_user_id" in token) problems.push("token.end_user_id is the minter's to set");
    // a Nuance Live session never runs top-level tools: a backend's go in its delegation
    if ("tools" in token) problems.push("token.tools never runs: tools go in interface_setup.delegation");

    const prompt = token.personality?.system_prompt;
    if (typeof prompt !== "string" || prompt.trim() === "") problems.push("token.personality.system_prompt is the persona's prompt");
    else if (!PLAIN_TEXT.test(prompt)) problems.push("token.personality.system_prompt holds characters outside plain ASCII");
    const persona = token.personality?.persona_id;
    if (persona !== undefined && !PERSONAS.includes(persona)) problems.push(`token.personality.persona_id is one of ${PERSONAS.join(", ")}`);

    const { expressiveness } = token;
    if (expressiveness !== undefined && !(typeof expressiveness === "number" && expressiveness >= 0 && expressiveness <= 2)) {
        problems.push("token.expressiveness is a number from 0 to 2");
    }

    const setupKeys = token.interface_setup;
    if (setupKeys !== undefined) {
        if (!isObject(setupKeys)) problems.push("token.interface_setup is an object");
        else {
            for (const key of Object.keys(setupKeys)) {
                if (!INTERFACE_SETUP_KEYS.includes(key)) problems.push(`token.interface_setup.${key} isn't one of ${INTERFACE_SETUP_KEYS.join(", ")}`);
            }
            const type = setupKeys.delegation?.type;
            if (setupKeys.delegation !== undefined && !DELEGATIONS.includes(type)) {
                problems.push(`token.interface_setup.delegation.type is one of ${DELEGATIONS.join(", ")}`);
            }
            const tools = setupKeys.runtime_tools;
            if (tools !== undefined) {
                if (!isObject(tools)) problems.push("token.interface_setup.runtime_tools is an object");
                else {
                    for (const [tool, on] of Object.entries(tools)) {
                        if (!RUNTIME_TOOLS.includes(tool)) problems.push(`runtime tool ${tool} isn't one of ${RUNTIME_TOOLS.join(", ")}`);
                        else if (on !== true && on !== false && on !== null) problems.push(`runtime tool ${tool} is true, false or null`);
                    }
                    // a session minted with an API key never changes the persona's look
                    if (tools.switch_identity === true) problems.push("runtime tool switch_identity can't be on for an API key's session");
                }
            }
        }
    }
    return problems;
}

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
 * The minter's handler.
 *
 * @param {object} options
 * @param {string | undefined} options.apiKey  the Nuance API key (`nk_…`); without one, it mints nothing
 * @param {Record<string, Setup>} options.setups  by name
 * @param {string} options.endUserId  the person's id for Nuance: its policy pauses stop them, not the whole account
 * @param {string[]} options.hosts  the `host:port` values it answers to; any other is a request it wasn't sent
 * @param {string[]} [options.origins]  the pages it answers
 * @param {string} [options.apiUrl]
 * @param {number} [options.perMinute]  the most tokens it mints in any minute
 * @param {number} [options.timeoutMs]  how long a mint may take; a new setup's first mint waits for Nuance's review
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]  milliseconds
 * @param {(line: string) => void} [options.log]
 * @returns {(request: Request) => Promise<Response>}
 */
export function createHandler(options) {
    const {
        apiKey,
        setups,
        endUserId,
        hosts,
        origins = DEFAULT_ORIGINS,
        apiUrl = DEFAULT_API_URL,
        perMinute = 6,
        timeoutMs = 30_000,
        fetch: fetchImpl = globalThis.fetch,
        now = Date.now,
        log = () => {},
    } = options;

    for (const [name, setup] of Object.entries(setups)) {
        const problems = setupProblems(name, setup);
        if (problems.length > 0) throw new Error(`setup ${name}: ${problems.join("; ")}`);
    }
    if (!END_USER_ID.test(endUserId)) throw new Error("endUserId is letters, digits and _ . : - only, at most 128");

    /** When each token of the last minute was asked for, oldest first. */
    let minted = /** @type {number[]} */ ([]);

    /**
     * @param {Request} request
     * @param {Record<string, string>} cors
     */
    async function mint(request, cors) {
        if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
            // a page elsewhere could post a form without asking first; JSON it can't
            return json(415, { error: "content_type", detail: "POST /token takes a JSON body" }, cors);
        }
        const body = parsed(await request.text());
        const name = isObject(body) ? body.setup : undefined;
        if (typeof name !== "string") return json(400, { error: "body", detail: 'the body is {"setup": name}' }, cors);
        if (!Object.hasOwn(setups, name)) return json(404, { error: "setup", detail: `no setup ${name}`, setups: Object.keys(setups) }, cors);
        if (!apiKey) return json(503, { error: "no_key", detail: "the minter has no Nuance API key" }, cors);

        const at = now();
        minted = minted.filter((time) => at - time < 60_000);
        if (minted.length >= perMinute) {
            const wait = Math.ceil((minted[0] + 60_000 - at) / 1000);
            return json(429, { error: "too_many", detail: `at most ${perMinute} tokens a minute`, retry_after_seconds: wait }, { ...cors, "retry-after": String(wait) });
        }
        minted.push(at);

        let response;
        try {
            response = await fetchImpl(`${apiUrl}/session-tokens`, {
                method: "POST",
                headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
                body: JSON.stringify({ ...setups[name].token, end_user_id: endUserId }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (error) {
            const timedOut = error instanceof DOMException && error.name === "TimeoutError";
            log(`mint ${name}: ${timedOut ? "timed out" : `unreachable (${error})`}`);
            return timedOut
                ? json(504, { error: "timeout", detail: `Nuance didn't answer in ${timeoutMs / 1000}s` }, cors)
                : json(502, { error: "unreachable", detail: String(error) }, cors);
        }
        const text = await response.text();
        if (!response.ok) {
            log(`mint ${name}: Nuance answered ${response.status}: ${text}`);
            return json(502, { error: "refused", status: response.status, nuance: parsed(text) }, cors);
        }
        const answer = parsed(text);
        if (!isObject(answer) || typeof answer.token !== "string") {
            log(`mint ${name}: no token in Nuance's answer`);
            return json(502, { error: "no_token" }, cors);
        }
        const warnings = answer.warnings ?? [];
        log(`minted ${name}${Array.isArray(warnings) && warnings.length > 0 ? `, warnings: ${JSON.stringify(warnings)}` : ""}`);
        return json(200, { token: answer.token, setup: name, warnings }, cors);
    }

    return async function handle(request) {
        const url = new URL(request.url);
        // a page that rebinds its own name to this machine sends its name as the host
        if (!hosts.includes(url.host)) return json(421, { error: "host", detail: `this server answers as ${hosts.join(" or ")}` });

        // every browser request but a plain navigation carries an Origin,
        // and a POST always does; a request without one is a local program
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
                "access-control-allow-headers": "content-type",
                "access-control-max-age": "600",
            };
            // Chrome asks before a public page reaches a private address
            if (request.headers.get("access-control-request-private-network") === "true") {
                headers["access-control-allow-private-network"] = "true";
            }
            return new Response(null, { status: 204, headers });
        }

        const route = `${request.method} ${url.pathname}`;
        if (route === "GET /health") return json(200, { ok: true, key: Boolean(apiKey), setups: Object.keys(setups) }, cors);
        if (route === "GET /setups") {
            return json(200, Object.entries(setups).map(([name, { description, token }]) => ({
                name,
                service: SERVICE,
                description: description ?? "",
                persona: token.personality?.persona_id ?? PERSONAS[0],
                delegation: token.interface_setup?.delegation?.type ?? "client",
            })), cors);
        }
        if (route === "POST /token") return mint(request, cors);
        if (["/health", "/setups", "/token"].includes(url.pathname)) return json(405, { error: "method" }, cors);
        return json(404, { error: "route" }, cors);
    };
}
