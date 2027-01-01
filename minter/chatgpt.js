/**
 * The ChatGPT helper: signs the person in with ChatGPT (OpenAI's Sign in
 * with ChatGPT, with the scopes that let a ChatGPT Plus or Pro plan pay
 * for Responses API requests), keeps the credentials on disk, refreshes
 * them, and carries the studio's model requests to OpenAI with them. No
 * token ever reaches a page.
 *
 * Both halves have to be here. Sign-in: OpenAI redirects only to an
 * HTTP loopback callback on 127.0.0.1 (`/auth/callback`, any port), so
 * a page on agex.studio can't receive it. Requests: OpenAI answers a
 * plan's token without `Access-Control-Allow-Origin`, so a page can't
 * read the answer; the helper forwards the two routes plan usage takes
 * and adds the CORS headers for the studio's pages.
 *
 * A web-standard handler, a `Request` in and a `Response` out, as the
 * minter's is: `serve.mjs` runs it on Node, behind the helper's gate (`helper.js`).
 *
 * Routes:
 *   GET  /chatgpt/status    whether someone is signed in and the plan scope granted; no tokens
 *   POST /chatgpt/sign-in   starts a sign-in: {authorize_url}, opened in the system browser on {"open": true}
 *   GET  /auth/callback     where OpenAI sends the browser back; exchanges the code
 *   POST /chatgpt/sign-out  revokes the refresh token and forgets the account, so another may sign in
 *   GET  /v1/models         the plan's model list, from OpenAI
 *   POST /v1/responses      a Responses request, reshaped as plan usage takes it (`planBody`), streamed back
 *   POST /chatgpt/token     a current access token, for a local program only (no Origin): never a page
 */

import { DEFAULT_ORIGINS } from "./handler.js";

/** Only a connection failure before submission permits HTTP fallback. */
export class SocketUnavailable extends Error {
    name = "SocketUnavailable";
}

export const ISSUER = "https://auth.openai.com";
/** The audience every access token is for: the public API. */
export const RESOURCE = "https://api.openai.com/v1";
/** Identity, a refresh token, and plan usage for the Responses API. */
export const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/** The scope without which a token can't spend the plan. */
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
export const CALLBACK_PATH = "/auth/callback";
/** First-time registration's client id; never one to save. */
export const DYNAMIC_CLIENT = "dynamic_agent_client";
export const USAGE_URL = "https://chatgpt.com/settings/usage";
/** Plan usage's refusals, in words for the person, by their code. */
const PLAN_ERRORS = {
    subscription_sharing_usage_limit_exceeded: `You've reached your ChatGPT plan's usage limit, or the limit you set for agex studio. See and manage it at ${USAGE_URL}.`,
    subscription_sharing_usage_unavailable: "ChatGPT couldn't check your plan's usage just now. Try again in a little while.",
    subscription_sharing_user_not_eligible: "This ChatGPT account or workspace can't use its plan in other apps.",
    subscription_sharing_unsupported_capability: "Your ChatGPT plan doesn't take part of this request",
    subscription_sharing_route_not_supported: "Your ChatGPT plan doesn't take this kind of request.",
    subscription_sharing_invalid_user: "ChatGPT couldn't validate your account. Sign in with ChatGPT again (Settings → Model).",
    subscription_sharing_user_unavailable: "ChatGPT couldn't look up your account just now. Try again in a little while.",
    chatpass_v2_scope_not_authorized: "Your ChatGPT sign-in doesn't allow this request. Sign in with ChatGPT again (Settings → Model).",
    chatpass_v2_invalid_authorization_context: "Your ChatGPT sign-in doesn't allow this request. Sign in with ChatGPT again (Settings → Model).",
};

/**
 * An error from plan usage as the AI SDK reads one (`{error: {message,
 * type, code, param}}`), its message in words: a known code's meaning,
 * or an admission refusal's bare `{"detail"}` explained. A usage limit
 * goes back as 403, not 429: retrying doesn't get past it.
 *
 * @param {number} status @param {unknown} body
 * @returns {{ status: number, body: { error: { message: string, type: string, code: string | null, param: string | null } } }}
 */
export function planError(status, body) {
    const outer = /** @type {Record<string, any>} */ (isObject(body) ? body : {});
    const inner = isObject(outer.error) ? outer.error : null;
    const code = typeof inner?.code === "string" ? inner.code : null;
    const param = typeof inner?.param === "string" ? inner.param : null;
    const known = code !== null && Object.hasOwn(PLAN_ERRORS, code) ? PLAN_ERRORS[/** @type {keyof typeof PLAN_ERRORS} */ (code)] : null;
    const detail = typeof outer.detail === "string" ? outer.detail : null;
    let message;
    if (known !== null) message = code === "subscription_sharing_unsupported_capability" ? `${known}${param ? `: ${param}` : ""}.` : known;
    else if (typeof inner?.message === "string" && inner.message !== "") message = inner.message;
    else if (detail !== null) {
        message =
            status === 401 ? `ChatGPT didn't accept this sign-in for plan usage (${detail}). Sign in with ChatGPT again (Settings → Model).`
            : status === 403 ? `ChatGPT refused the request: ${detail}.`
            : status === 503 ? `ChatGPT plan usage isn't available right now (${detail}). Try again in a little while.`
            : `ChatGPT refused the request: ${detail}.`;
    } else message = typeof body === "string" && body !== "" ? body.slice(0, 300) : `ChatGPT answered ${status}.`;
    const out = code === "subscription_sharing_usage_limit_exceeded" && status === 429 ? 403 : status;
    const type = typeof inner?.type === "string" ? inner.type : out >= 500 ? "server_error" : "invalid_request_error";
    return { status: out, body: { error: { message, type, code: code ?? (detail !== null ? "plan_refused" : null), param } } };
}

/** `message`, a Responses stream event, with a plan error in it in words.
 *  @param {any} message */
export function planEvent(message) {
    if (message?.type === "response.failed" && isObject(message.response?.error)) {
        return { ...message, response: { ...message.response, error: planError(400, { error: message.response.error }).body.error } };
    }
    if (message?.type === "error" && isObject(message.error)) {
        return { ...message, error: planError(typeof message.status === "number" ? message.status : 400, { error: message.error }).body.error };
    }
    return message;
}

/** A studio session's name, as a request names it to share its session's connection. */
const SESSION_KEY = /^[A-Za-z0-9_.:@+-]{1,200}$/;

/** The namespace function tools go in: plan usage takes them only grouped. */
export const TOOL_NAMESPACE = "tools";

/** Fields plan usage refuses in a Responses request. */
export const REFUSED_FIELDS = [
    "background",
    "conversation",
    "max_output_tokens",
    "max_tool_calls",
    "metadata",
    "moderation",
    "multi_agent",
    "previous_response_id",
    "prompt",
    "prompt_cache_retention",
    "safety_identifier",
    "service_tier",
    "temperature",
    "top_logprobs",
    "top_p",
    "truncation",
    "user",
];

/**
 * A Responses request body as plan usage takes it:
 *
 * - streamed and unstored, without the fields it refuses;
 * - system items as developer ones, where they stand: the opening
 *   developer message is part of the prefix the prompt cache keeps,
 *   while top-level `instructions` come after the input on GPT-6.2 and
 *   later and are never cached;
 * - top-level function tools grouped in one namespace, and a past call
 *   to one of them (or a forced choice of one) naming it.
 *
 * @param {Record<string, any>} body
 * @returns {Record<string, any>}
 */
export function planBody(body) {
    const out = { ...body };
    for (const field of REFUSED_FIELDS) delete out[field];
    out.store = false;
    out.stream = true;

    const input = Array.isArray(out.input) ? out.input : typeof out.input === "string" ? [{ role: "user", content: out.input }] : [];

    /** @type {Set<string>} */
    const grouped = new Set();
    if (Array.isArray(out.tools)) {
        const functions = out.tools.filter((/** @type {any} */ t) => t?.type === "function");
        if (functions.length > 0) {
            for (const f of functions) grouped.add(f.name);
            out.tools = [
                ...out.tools.filter((/** @type {any} */ t) => t?.type !== "function"),
                { type: "namespace", name: TOOL_NAMESPACE, description: "The tools this session's agent runs.", tools: functions },
            ];
        }
    }
    out.input = input.map((/** @type {any} */ item) => {
        if (item?.role === "system") return { ...item, role: "developer" };
        if (item?.type === "function_call" && item.namespace == null && grouped.has(item.name)) return { ...item, namespace: TOOL_NAMESPACE };
        return item;
    });
    if (out.tool_choice?.type === "function" && grouped.has(out.tool_choice.name)) out.tool_choice = { ...out.tool_choice, namespace: TOOL_NAMESPACE };
    return out;
}

/** How long a sign-in may take, from the authorize URL to the callback. */
export const ATTEMPT_MS = 10 * 60_000;
/** A token this close to expiry is refreshed before it's handed out. */
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Refresh-token errors that mean signing in again. */
const REAUTH_CODES = new Set([
    "invalid_grant",
    "invalid_refresh_token",
    "invalid_refreshed_identity",
    "token_expired",
    "refresh_token_expired",
    "refresh_token_invalidated",
    "refresh_token_reused",
]);

/**
 * What the helper keeps on disk: this machine's host id, and the one
 * signed-in ChatGPT account's registration and tokens.
 *
 * @typedef {object} Saved
 * @property {1} version
 * @property {string} hostId  `urn:uuid:…`, this install's `ext_agent_host_id`, made once
 * @property {string} [clientId]  the client id OpenAI issued at registration (`oaiapp_…`)
 * @property {string} [subject]  the verified ID token's `sub`
 * @property {string} [email]
 * @property {string} [name]
 * @property {string} [idToken]  kept for a later sign-in's identity check; never sent anywhere
 * @property {{accessToken: string, idToken: string, expiresAt: number, earliestRefreshAt?: number, scopes: string[]}} [pendingRefresh]  quarantined until identity verification succeeds
 * @property {string} [accessToken]
 * @property {string} [refreshToken]
 * @property {number} [expiresAt]  the access token's expiry, ms
 * @property {number} [earliestRefreshAt]  ms; before it, a refresh is refused
 * @property {string[]} [scopes]
 * @property {string} [savedAt]
 */

/**
 * Where `Saved` lives.
 *
 * @typedef {{ read(): Promise<Saved | null>, write(saved: Saved): Promise<void> }} Store
 */

/** @param {unknown} value */
function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** @param {Uint8Array} bytes */
function base64(bytes) {
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
}

/** @param {Uint8Array} bytes */
const base64url = (bytes) => base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** @param {string} text */
function fromBase64url(text) {
    const padded = text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "=");
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

/** @param {string} text */
async function sha256(text) {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

const random = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

/** @param {string} a @param {string} b */
function sameSecret(a, b) {
    if (a.length !== b.length) return false;
    let differ = 0;
    for (let i = 0; i < a.length; i++) differ |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return differ === 0;
}

/** `earliest_refresh_at` as ms: unix seconds or an ISO time; 0 when absent.
 *  @param {unknown} value */
function earliestOf(value) {
    if (typeof value === "number" && Number.isFinite(value)) return value * 1000;
    if (typeof value === "string") {
        const at = Date.parse(value);
        return Number.isFinite(at) ? at : 0;
    }
    return 0;
}

/** An error from OpenAI's token or revocation endpoint, kept as it came.  */
export class AuthError extends Error {
    /** @param {string} code @param {number | null} status @param {string} [detail] */
    constructor(code, status, detail) {
        super(detail ? `${code}: ${detail}` : code);
        this.code = code;
        this.status = status;
    }
}

/**
 * The sign-in callback's page. The script drops the code from the
 * address bar; the CSP lets that one script run and nothing else.
 *
 * @param {string} title @param {string} text
 */
async function callbackPage(title, text) {
    const script = 'history.replaceState(null, "", "/auth/done");';
    const hash = base64(await sha256(script));
    const escape = (/** @type {string} */ s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    return new Response(
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(title)}</title>` +
            "<style>body{font:16px system-ui;max-width:32rem;margin:18vh auto;padding:24px}</style>" +
            `<h1>${escape(title)}</h1><p>${escape(text)}</p><script>${script}</script></html>`,
        {
            headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "referrer-policy": "no-referrer",
                "content-security-policy": `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`,
            },
        },
    );
}

/**
 * The helper's handler.
 *
 * @param {object} options
 * @param {Store} options.store
 * @param {string} options.callbackHost  `127.0.0.1:<port>`: the redirect URI's host, the only one the callback answers on
 * @param {string[]} options.hosts  the `host:port` values the API routes answer to
 * @param {string[]} [options.origins]  the pages it answers
 * @param {string} [options.appName]  `agent_name_hint` at first registration
 * @param {typeof fetch} [options.fetch]
 * @param {() => number} [options.now]
 * @param {(url: string) => Promise<void>} [options.openBrowser]
 * @param {(line: string) => void} [options.log]
 * @param {string} [options.apiUrl]  where requests go: OpenAI's API root
 * @param {ReturnType<typeof import("./chatgpt-ws.js").createSockets>} [options.sockets]  WebSocket
 *   connections to OpenAI, one per studio session: a request naming its session
 *   (`x-agex-session`) goes on its session's, and shares its prompt cache
 * @returns {(request: Request) => Promise<Response>}
 */
export function createChatGPTHandler(options) {
    const {
        store,
        callbackHost,
        hosts,
        origins = DEFAULT_ORIGINS,
        appName = "agex studio",
        fetch: fetchImpl = globalThis.fetch,
        now = Date.now,
        openBrowser,
        log = () => {},
        apiUrl = RESOURCE,
        sockets,
    } = options;
    const redirectUri = `http://${callbackHost}${CALLBACK_PATH}`;

    // Bind requests to a sign-in before reading their bodies or waiting
    // for credentials. A token refresh keeps this identity. A new sign-in
    // ends the old queue even when both accounts have the same subject.
    let signIn = new AbortController();
    const changed = new DOMException("The ChatGPT sign-in changed.", "AbortError");

    function resetSignIn() {
        signIn.abort(changed);
        signIn = new AbortController();
        sockets?.close();
    }

    /** @param {AbortSignal} signal @param {Record<string, string>} cors */
    function cancelled(signal, cors) {
        return signal.reason === changed
            ? json(400, { error: { code: "sign_in_changed", type: "invalid_request_error", param: null,
                message: "The ChatGPT sign-in changed. Check the account before sending again." } }, cors)
            : json(499, { error: "cancelled" }, cors);
    }

    /** @type {Promise<unknown>} */
    let queue = Promise.resolve();
    /**
     * Runs `task` after every earlier one: a refresh rotates the refresh
     * token, so two at once would spend the same one twice.
     * @template T @param {() => Promise<T>} task @returns {Promise<T>}
     */
    function serial(task) {
        const run = queue.then(task, task);
        queue = run.catch(() => {});
        return run;
    }

    /** The saved state, a host id made (and kept) the first time. */
    async function load() {
        const saved = await store.read();
        if (saved !== null && typeof saved.hostId === "string") return saved;
        /** @type {Saved} */
        const fresh = { version: 1, hostId: `urn:uuid:${crypto.randomUUID()}` };
        await store.write(fresh);
        return fresh;
    }

    /** @type {Promise<Record<string, string>> | null} */
    let discovered = null;
    /** OpenAI's endpoints, from its OpenID configuration, every one on its own origin. */
    function discovery() {
        discovered ??= (async () => {
            const response = await fetchImpl(`${ISSUER}/.well-known/openid-configuration`);
            const config = await response.json();
            if (!response.ok || !isObject(config) || config.issuer !== ISSUER) throw new Error("OpenAI's sign-in configuration didn't check out");
            for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
                if (typeof config[key] !== "string" || new URL(config[key]).origin !== ISSUER) throw new Error(`OpenAI's ${key} isn't on ${ISSUER}`);
            }
            return /** @type {Record<string, string>} */ (config);
        })().catch((error) => {
            discovered = null;
            throw error;
        });
        return discovered;
    }

    /**
     * The ID token's claims, once its signature (against OpenAI's keys),
     * issuer, audience, expiry and nonce check out.
     *
     * @param {string} idToken @param {string} clientId @param {string} [nonce]
     */
    async function verifyIdToken(idToken, clientId, nonce) {
        const parts = idToken.split(".");
        if (parts.length !== 3) throw new Error("the ID token isn't a JWT");
        const [head, body, signature] = parts;
        const decoder = new TextDecoder();
        const header = JSON.parse(decoder.decode(fromBase64url(head)));
        const claims = JSON.parse(decoder.decode(fromBase64url(body)));
        if (header.alg !== "RS256") throw new Error(`the ID token is signed ${header.alg}, not RS256`);
        const config = await discovery();
        let keys;
        try {
            const response = await fetchImpl(config.jwks_uri);
            if (!response.ok) throw new Error();
            keys = await response.json();
        } catch {
            throw new AuthError("keys_unavailable", null, "the sign-in keys are temporarily unavailable");
        }
        const jwk = Array.isArray(keys?.keys) ? keys.keys.find((k) => k.kid === header.kid && k.kty === "RSA") : undefined;
        if (!jwk) throw new Error(`no OpenAI key ${header.kid}`);
        const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
        const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromBase64url(signature), new TextEncoder().encode(`${head}.${body}`));
        if (!ok) throw new Error("the ID token's signature doesn't check out");
        const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        const at = now() / 1000;
        if (claims.iss !== ISSUER) throw new Error("the ID token's issuer isn't OpenAI");
        if (!audiences.includes(clientId)) throw new Error("the ID token is for another client");
        if (audiences.length > 1 && claims.azp !== clientId) throw new Error("the ID token's azp isn't this client");
        if (typeof claims.exp !== "number" || claims.exp < at - 5) throw new Error("the ID token has expired");
        if (nonce !== undefined && claims.nonce !== nonce) throw new Error("the ID token's nonce isn't this sign-in's");
        if (typeof claims.sub !== "string" || claims.sub === "") throw new Error("the ID token names no subject");
        return claims;
    }

    /**
     * A form POST to OpenAI's token endpoint: its JSON on 200, an
     * `AuthError` with OpenAI's code otherwise.
     *
     * @param {Record<string, string>} form
     */
    async function tokenRequest(form) {
        const config = await discovery();
        const response = await fetchImpl(config.token_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
            body: new URLSearchParams(form),
            signal: AbortSignal.timeout(30_000),
        });
        const text = await response.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            data = text;
        }
        if (!response.ok) {
            const code = isObject(data) ? String(data.error?.code ?? data.error ?? data.code ?? "token_error") : "token_error";
            const detail = isObject(data) ? String(data.error_description ?? data.error?.message ?? data.detail ?? "") : String(data).slice(0, 200);
            throw new AuthError(code, response.status, detail);
        }
        if (!isObject(data)) throw new AuthError("invalid_token_response", response.status);
        return data;
    }

    /**
     * The token fields of a token response, checked.
     *
     * @param {Record<string, any>} data @param {string[]} [previousScopes]
     */
    function tokensOf(data, previousScopes, { refreshing = false } = {}) {
        const scopes = typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : previousScopes;
        if (!scopes) throw new AuthError("invalid_token_response", null, "no granted scopes");
        if (typeof data.access_token !== "string" || data.access_token === "") throw new AuthError("invalid_token_response", null, "no access token");
        if (String(data.token_type).toLowerCase() !== "bearer") throw new AuthError("invalid_token_response", null, `token type ${data.token_type}`);
        if (typeof data.expires_in !== "number" || data.expires_in <= 0) throw new AuthError("invalid_token_response", null, "no expiry");
        // a refresh may leave the refresh token as it was: the saved one stays
        if (!refreshing && scopes.includes("offline_access") && (typeof data.refresh_token !== "string" || data.refresh_token === "")) {
            throw new AuthError("invalid_token_response", null, "no refresh token");
        }
        return {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: now() + data.expires_in * 1000,
            earliestRefreshAt: earliestOf(data.earliest_refresh_at),
            scopes,
        };
    }

    /**
     * The sign-in under way: its secrets, which never leave the helper,
     * and the client id it was started with.
     *
     * @type {{ state: string, nonce: string, verifier: string, clientId: string | null, startedAt: number } | null}
     */
    let attempt = null;
    /** How the last sign-in ended, when it didn't: shown by /chatgpt/status. */
    let lastError = /** @type {string | null} */ (null);

    async function startSignIn() {
        const saved = await load();
        const state = random();
        const nonce = random();
        const verifier = random();
        attempt = { state, nonce, verifier, clientId: saved.clientId ?? null, startedAt: now() };
        lastError = null;
        const config = await discovery();
        const url = new URL(config.authorization_endpoint);
        url.search = new URLSearchParams({
            client_id: saved.clientId ?? DYNAMIC_CLIENT,
            response_type: "code",
            redirect_uri: redirectUri,
            scope: SCOPES,
            resource: RESOURCE,
            state,
            nonce,
            code_challenge_method: "S256",
            code_challenge: base64url(await sha256(verifier)),
            ext_agent_host_id: saved.hostId,
        }).toString();
        // the name only at registration; later sign-ins reuse the issued client
        if (!saved.clientId) url.searchParams.set("agent_name_hint", appName);
        // an email to pre-select the account; the ID token stays out of URLs
        if (saved.email) url.searchParams.set("login_hint", saved.email);
        return url.toString();
    }

    /** @param {URL} url */
    async function callback(url) {
        const returned = url.searchParams.get("state");
        if (attempt === null || returned === null || url.searchParams.getAll("state").length !== 1 || !sameSecret(returned, attempt.state)) {
            // an unrelated request mustn't end the sign-in under way
            return callbackPage("Not this sign-in", "This sign-in isn't the one the studio started. Start it again from the studio.");
        }
        const pending = attempt;
        attempt = null;
        if (now() - pending.startedAt > ATTEMPT_MS) {
            lastError = "expired";
            return callbackPage("Sign-in took too long", "Start it again from the studio.");
        }
        const error = url.searchParams.get("error");
        if (error !== null) {
            lastError = error;
            log("sign-in: authorization was not granted");
            return callbackPage("ChatGPT wasn't connected", error === "access_denied" ? "You declined. The studio won't use your ChatGPT plan." : `OpenAI said: ${error}`);
        }
        const code = url.searchParams.get("code");
        const issued = url.searchParams.get("client_id");
        const clientId = issued ?? pending.clientId;
        if (!code || !clientId || clientId === DYNAMIC_CLIENT || !/^[A-Za-z0-9_-]{1,200}$/.test(clientId) || (pending.clientId !== null && issued !== null && issued !== pending.clientId)) {
            lastError = "registration_incomplete";
            return callbackPage("ChatGPT wasn't connected", "OpenAI didn't finish registering the studio. Start it again from the studio.");
        }
        return serial(async () => {
            let saved = await load();
            if (saved.clientId !== clientId) {
                // kept before the exchange: a code that fails mustn't cost a second registration
                saved = { ...saved, clientId };
                await store.write(saved);
            }
            try {
                const data = await tokenRequest({
                    grant_type: "authorization_code",
                    client_id: clientId,
                    code,
                    code_verifier: pending.verifier,
                    redirect_uri: redirectUri,
                    resource: RESOURCE,
                });
                if (typeof data.id_token !== "string") throw new AuthError("invalid_id_token", null, "no ID token");
                const claims = await verifyIdToken(data.id_token, clientId, pending.nonce);
                if (saved.subject && claims.sub !== saved.subject) throw new AuthError("account_mismatch", null, "a different ChatGPT account than the one saved");
                const tokens = tokensOf(data);
                await store.write({
                    ...saved,
                    pendingRefresh: undefined,
                    subject: claims.sub,
                    ...(typeof claims.email === "string" && { email: claims.email }),
                    ...(typeof claims.name === "string" && { name: claims.name }),
                    idToken: data.id_token,
                    ...tokens,
                    savedAt: new Date(now()).toISOString(),
                });
                const plan = tokens.scopes.includes(PLAN_SCOPE);
                // connections opened with another sign-in's token carry no request of this one's
                resetSignIn();
                log(`sign-in: plan usage ${plan ? "granted" : "NOT granted"}`);
                return callbackPage(
                    plan ? "ChatGPT connected" : "Signed in, without plan usage",
                    plan ? "The studio can use your ChatGPT plan now. You can close this tab." : "You signed in but didn't allow the studio to use your ChatGPT plan.",
                );
            } catch (e) {
                lastError = e instanceof AuthError ? e.code : "sign_in_failed";
                log("sign-in: failed");
                return callbackPage("ChatGPT wasn't connected", "The sign-in didn't complete. Start it again from the studio.");
            }
        });
    }

    /** The saved state with a current access token, refreshed first if needed. */
    function current() {
        return serial(async () => {
            const saved = await load();
            if (!saved.accessToken || !saved.clientId) return saved;
            const at = now();
            const due = (saved.expiresAt ?? 0) - at < REFRESH_MARGIN_MS;
            const allowed = (saved.earliestRefreshAt ?? 0) <= at || (saved.expiresAt ?? 0) <= at;
            if (!saved.pendingRefresh && (!due || !allowed || !saved.refreshToken)) return saved;
            try {
                let pending = saved.pendingRefresh;
                let refreshToken = saved.refreshToken;
                if (!pending) {
                    const data = await tokenRequest({
                        grant_type: "refresh_token",
                        client_id: saved.clientId,
                        refresh_token: refreshToken,
                        resource: RESOURCE,
                    });
                    const { refreshToken: rotated, ...tokens } = tokensOf(data, saved.scopes, { refreshing: true });
                    refreshToken = rotated ?? refreshToken;
                    if (data.id_token == null) {
                        const renewed = { ...saved, ...tokens, refreshToken, savedAt: new Date(now()).toISOString() };
                        await store.write(renewed);
                        return renewed;
                    }
                    if (typeof data.id_token !== "string") throw new AuthError("invalid_refreshed_identity", null);
                    // Save the replacement refresh token immediately, but keep
                    // the last verified access token active until this check
                    // succeeds. A restart retries verification, not rotation.
                    pending = { ...tokens, idToken: data.id_token };
                    await store.write({ ...saved, refreshToken, pendingRefresh: pending });
                }
                await discovery();
                let claims;
                try {
                    claims = await verifyIdToken(pending.idToken, saved.clientId);
                } catch (error) {
                    if (error instanceof AuthError && error.code === "keys_unavailable") throw error;
                    throw new AuthError("invalid_refreshed_identity", null);
                }
                if (claims.sub !== saved.subject) throw new AuthError("account_mismatch", null, "the refreshed identity isn't the saved account");
                if (pending.expiresAt <= now()) throw new AuthError("token_expired", null);
                const next = { ...saved, ...pending, refreshToken, pendingRefresh: undefined, savedAt: new Date(now()).toISOString() };
                await store.write(next);
                log(`refreshed: expires ${new Date(next.expiresAt ?? 0).toISOString()}`);
                return next;
            } catch (e) {
                if (e instanceof AuthError && (REAUTH_CODES.has(e.code) || e.code === "account_mismatch")) {
                    log("refresh: signing in again is needed");
                    await store.write(forget(saved));
                    resetSignIn();
                    throw e;
                }
                log("refresh: temporarily unavailable");
                // a network or server failure keeps the credentials; a later request tries again
                if ((saved.expiresAt ?? 0) > now()) return saved;
                throw e;
            }
        });
    }

    /** `saved` without its tokens: the registration, account and host id stay.
     *  @param {Saved} saved @returns {Saved} */
    function forget(saved) {
        const { pendingRefresh: _p, idToken: _i, accessToken: _a, refreshToken: _r, expiresAt: _e, earliestRefreshAt: _ea, scopes: _s, ...rest } = saved;
        return { ...rest, savedAt: new Date(now()).toISOString() };
    }

    /** @param {Saved} saved */
    function statusOf(saved) {
        return {
            signed_in: Boolean(saved.accessToken),
            plan: Boolean(saved.accessToken) && (saved.scopes ?? []).includes(PLAN_SCOPE),
            email: saved.email ?? null,
            name: saved.name ?? null,
            registered: Boolean(saved.clientId),
            signing_in: attempt !== null && now() - attempt.startedAt <= ATTEMPT_MS,
            last_error: lastError,
            usage_url: USAGE_URL,
        };
    }

    /**
     * A current access token with the plan scope, or the refusal to send
     * instead: no one signed in, the scope not granted, a refresh failed.
     *
     * @param {Record<string, string>} cors
     * @returns {Promise<{ saved: Saved, refusal: null } | { saved: null, refusal: Response }>}
     */
    async function usable(cors) {
        let saved;
        try {
            saved = await current();
        } catch (e) {
            if (e instanceof AuthError && (REAUTH_CODES.has(e.code) || e.code === "account_mismatch")) {
                return { saved: null, refusal: json(401, { error: "sign_in_required", detail: "the ChatGPT sign-in expired; sign in again" }, cors) };
            }
            return { saved: null, refusal: json(503, { error: "refresh_unavailable", detail: "the ChatGPT sign-in could not be renewed" }, cors) };
        }
        if (!saved.accessToken) return { saved: null, refusal: json(401, { error: "sign_in_required", detail: "no one is signed in with ChatGPT" }, cors) };
        if (!(saved.scopes ?? []).includes(PLAN_SCOPE)) {
            return { saved: null, refusal: json(403, { error: "plan_not_enabled", detail: "the sign-in didn't grant ChatGPT plan usage" }, cors) };
        }
        return { saved, refusal: null };
    }

    /** @param {Record<string, string>} cors */
    function interrupted(cors) {
        return json(400, { error: { code: "stream_interrupted", type: "invalid_request_error", param: null,
            message: "The ChatGPT connection failed. Check the conversation before sending again." } }, cors);
    }

    /**
     * A request to OpenAI with the plan's token, its answer passed back
     * as it comes (a stream stays a stream), with the CORS headers the
     * page needs and OpenAI's own answer leaves out.
     *
     * @param {"/models" | "/responses"} path
     * @param {RequestInit} init
     * @param {Record<string, string>} cors
     * @param {AbortSignal} signal  the page's request: when it goes, the upstream one does too
     */
    async function forward(path, init, cors, signal) {
        const { saved, refusal } = await usable(cors);
        if (refusal) return refusal;
        if (signal.aborted) return cancelled(signal, cors);
        let upstream;
        try {
            upstream = await fetchImpl(`${apiUrl}${path}`, {
                ...init,
                headers: { ...init.headers, authorization: `Bearer ${saved.accessToken}` },
                // a redirect could carry the conversation somewhere else
                redirect: "error",
                signal,
            });
        } catch (e) {
            if (signal.aborted) return cancelled(signal, cors);
            log(`${path}: unreachable`);
            // The POST may already have reached the service.
            if (path === "/responses") return interrupted(cors);
            return json(502, { error: "unreachable" }, cors);
        }
        /** @type {Record<string, string>} */
        const headers = { ...cors, "cache-control": "no-store" };
        // the plan's stream comes without a Content-Type
        const type = upstream.headers.get("content-type") ?? (path === "/responses" && upstream.ok ? "text/event-stream" : null);
        if (type) headers["content-type"] = type;
        const requestId = upstream.headers.get("x-request-id");
        if (requestId) headers["x-request-id"] = requestId;
        if (cors["access-control-allow-origin"]) headers["access-control-expose-headers"] = "x-request-id";
        if (!upstream.ok) {
            const text = await upstream.text();
            log(`${path}: OpenAI answered ${upstream.status}`);
            let parsed;
            try {
                parsed = JSON.parse(text);
            } catch {
                parsed = text;
            }
            const { status, body } = planError(upstream.status, parsed);
            return new Response(JSON.stringify(body), { status, headers: { ...headers, "content-type": "application/json" } });
        }
        return new Response(upstream.body, { status: upstream.status, headers });
    }

    /** @param {Request} request @param {Record<string, string>} cors */
    async function responses(request, cors) {
        const signal = AbortSignal.any([request.signal, signIn.signal]);
        if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
            return json(415, { error: "content_type", detail: "a Responses request is JSON" }, cors);
        }
        let body;
        try {
            body = JSON.parse(await request.text());
        } catch {
            return json(400, { error: "body", detail: "the body is JSON" }, cors);
        }
        if (!isObject(body) || typeof body.model !== "string") return json(400, { error: "body", detail: "a Responses request names its model" }, cors);
        // plan usage only streams; a request that didn't ask to gets the stream's end, whole
        const whole = body.stream !== true;
        const shaped = planBody(body);
        /** @type {Record<string, number>} */
        const kinds = {};
        for (const item of shaped.input) {
            const kind = item?.type ?? item?.role ?? "?";
            kinds[kind] = (kinds[kind] ?? 0) + 1;
        }
        const tools = (shaped.tools ?? []).reduce((/** @type {number} */ n, /** @type {any} */ t) => n + (t?.type === "namespace" ? t.tools.length : 1), 0);
        const session = request.headers.get("x-agex-session");
        const key = session !== null && SESSION_KEY.test(session) ? session : null;
        log(`responses: ${shaped.model}${key ? ` for ${key}` : ""}, effort ${shaped.reasoning?.effort ?? "-"}, ${tools} tools, input ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(", ")}`);
        if (sockets && key !== null) {
            const { saved, refusal } = await usable(cors);
            if (refusal) return refusal;
            if (signal.aborted) return cancelled(signal, cors);
            try {
                const started = await sockets.run(key, /** @type {string} */ (saved.accessToken), shaped, signal);
                if (signal.aborted) return cancelled(signal, cors);
                if ("stream" in started) {
                    const streamed = new Response(started.stream, { headers: { ...cors, "content-type": "text/event-stream", "cache-control": "no-store" } });
                    return whole ? collected(streamed, cors, signal) : streamed;
                }
                return json(started.status, started.error, cors);
            } catch (e) {
                if (signal.aborted) return cancelled(signal, cors);
                if (!(e instanceof SocketUnavailable)) return interrupted(cors);
                // No connection to be had. Try HTTP under the original sign-in.
                log(`responses: no socket for ${key} (${e.message}); going over HTTP`);
            }
        }
        const forwarded = await forward("/responses", {
            method: "POST",
            headers: { "content-type": "application/json", accept: "text/event-stream" },
            body: JSON.stringify(shaped),
        }, cors, signal);
        return whole && forwarded.ok ? collected(forwarded, cors, signal) : forwarded;
    }

    /**
     * A streamed Responses answer as a non-streaming one: the response
     * its last event carries, as JSON, which is what the AI SDK's
     * `doGenerate` (a session's title, a call's recap) reads. A failure
     * comes back as an error, in words.
     *
     * @param {Response} streamed @param {Record<string, string>} cors
     * @param {AbortSignal} signal
     */
    async function collected(streamed, cors, signal) {
        let text;
        try {
            text = await streamed.text();
        } catch {
            return signal.aborted ? cancelled(signal, cors) : interrupted(cors);
        }
        let last = null;
        for (const line of text.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            let event;
            try {
                event = JSON.parse(line.slice(6));
            } catch {
                continue;
            }
            if (["response.completed", "response.incomplete", "response.failed", "error"].includes(event?.type)) last = event;
        }
        if (last?.type === "response.completed" || last?.type === "response.incomplete") return json(200, last.response, cors);
        if (last?.type === "response.failed") {
            const { status, body } = planError(400, { error: last.response?.error ?? {} });
            return json(status, body, cors);
        }
        if (last?.type === "error") {
            const { status, body } = planError(typeof last.status === "number" ? last.status : 400, { error: last.error ?? {} });
            return json(status, body, cors);
        }
        return json(400, { error: { message: "OpenAI's stream ended without a response.", type: "invalid_request_error", code: "stream_incomplete", param: null } }, cors);
    }

    /**
     * The access token itself, for a local program (curl, a script): a
     * request with no Origin, as trusted as anything that can read the
     * credentials file. Never a page.
     */
    async function token() {
        const { saved, refusal } = await usable({});
        if (refusal) return refusal;
        return json(200, { access_token: saved.accessToken, expires_at: saved.expiresAt, email: saved.email ?? null });
    }

    /** @param {Record<string, string>} cors */
    async function signOut(cors) {
        return serial(async () => {
            const saved = await load();
            let revoked = true;
            if (saved.refreshToken && saved.clientId) {
                revoked = false;
                try {
                    const config = await discovery();
                    if (typeof config.revocation_endpoint === "string" && new URL(config.revocation_endpoint).origin === ISSUER) {
                        const response = await fetchImpl(config.revocation_endpoint, {
                            method: "POST",
                            headers: { "content-type": "application/x-www-form-urlencoded" },
                            body: new URLSearchParams({ token: saved.refreshToken, token_type_hint: "refresh_token", client_id: saved.clientId }),
                            signal: AbortSignal.timeout(15_000),
                        });
                        revoked = response.status === 200;
                    }
                } catch {
                    log("sign-out: revocation failed");
                }
            }
            // the account and its registration go too: OpenAI binds an issued
            // client to its account, so the next sign-in may be anyone's
            await store.write({ version: 1, hostId: saved.hostId, savedAt: new Date(now()).toISOString() });
            // the sessions' connections were opened as that account: none outlives it
            resetSignIn();
            log(`signed out${revoked ? "" : " (remote revocation unconfirmed)"}`);
            return json(200, { revoked, usage_url: USAGE_URL }, cors);
        });
    }

    return async function handle(request) {
        const url = new URL(request.url);

        if (url.pathname === CALLBACK_PATH) {
            // the redirect URI's own host: a rebinding page's name never matches
            if (url.host !== callbackHost) return json(421, { error: "host", detail: `the callback answers as ${callbackHost}` });
            if (request.method !== "GET") return json(405, { error: "method" });
            return callback(url);
        }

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
                "access-control-allow-headers": "content-type, x-agex-session",
                "access-control-max-age": "600",
            };
            if (request.headers.get("access-control-request-private-network") === "true") {
                headers["access-control-allow-private-network"] = "true";
            }
            return new Response(null, { status: 204, headers });
        }

        const route = `${request.method} ${url.pathname}`;
        if (route === "GET /chatgpt/status") return json(200, statusOf(await load()), cors);
        if (route === "GET /v1/models") return forward("/models", { headers: { accept: "application/json" } }, cors, request.signal);
        if (route === "POST /v1/responses") return responses(request, cors);
        if (request.method === "POST" && url.pathname.startsWith("/chatgpt/")) {
            // a page elsewhere could post a form without asking first; JSON it can't
            if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) {
                return json(415, { error: "content_type", detail: "the helper takes JSON bodies" }, cors);
            }
            let body;
            try {
                body = JSON.parse((await request.text()) || "{}");
            } catch {
                return json(400, { error: "body", detail: "the body is JSON" }, cors);
            }
            if (url.pathname === "/chatgpt/sign-in") {
                let authorizeUrl;
                try {
                    authorizeUrl = await startSignIn();
                } catch (e) {
                    return json(502, { error: "discovery", detail: e instanceof Error ? e.message : String(e) }, cors);
                }
                if (isObject(body) && body.open === true && openBrowser) {
                    await openBrowser(authorizeUrl).catch(() => log("sign-in: couldn't open the browser"));
                }
                log("sign-in: started");
                return json(200, { authorize_url: authorizeUrl }, cors);
            }
            if (url.pathname === "/chatgpt/token") {
                if (origin !== null) return json(403, { error: "origin", detail: "the token goes to local programs only; a page's requests go through /v1" }, cors);
                return token();
            }
            if (url.pathname === "/chatgpt/sign-out") return signOut(cors);
        }
        if (["/chatgpt/status", "/chatgpt/sign-in", "/chatgpt/token", "/chatgpt/sign-out", "/v1/models", "/v1/responses"].includes(url.pathname)) return json(405, { error: "method" }, cors);
        return json(404, { error: "route" }, cors);
    };
}
