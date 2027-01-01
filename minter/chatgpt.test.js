import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createSockets } from "./chatgpt-ws.js";
import { planModel, planModels } from "../src/lib/chatgpt-plan.js";
import { ISSUER, RESOURCE, SocketUnavailable, SCOPES, TOOL_NAMESPACE, createChatGPTHandler, planBody } from "./chatgpt.js";
import { ISSUED, GRANTED, KEYS, keyPair, idToken } from "./chatgpt-fixture.mjs";

const BASE = "http://127.0.0.1:8791";
const STUDIO = "https://agex.studio";

/** A store in memory. */
function memoryStore() {
    /** @type {any} */
    let saved = null;
    return {
        store: { read: async () => (saved === null ? null : structuredClone(saved)), write: async (/** @type {any} */ s) => void (saved = structuredClone(s)) },
        get saved() {
            return saved;
        },
    };
}

/**
 * A helper over a fake OpenAI, and the form posts that reached it.
 *
 * @param {{ keys?: () => Response, token?: (form: URLSearchParams) => Response | Promise<Response>, responses?: () => Response, now?: () => number, sockets?: any }} [fake]
 */
function helper(fake = {}) {
    const posts = /** @type {{ url: string, form: URLSearchParams }[]} */ ([]);
    /** What reached OpenAI's API: each request's URL, headers and JSON body. */
    const api = /** @type {{ url: string, headers: Headers, body: any }[]} */ ([]);
    const memory = memoryStore();
    const log = vi.fn();
    let rotation = 0;
    let subject = "user-1";
    const defaultToken = async (/** @type {URLSearchParams} */ form) => {
        const nonce = form.get("grant_type") === "authorization_code" ? lastNonce : undefined;
        rotation += 1;
        return Response.json({
            access_token: `at_${rotation}`,
            refresh_token: `rt_${rotation}`,
            id_token: await idToken({ nonce, sub: subject }),
            token_type: "Bearer",
            expires_in: 3600,
            scope: GRANTED,
        });
    };
    /** @type {string | undefined} */
    let lastNonce;
    const fetch = async (/** @type {string | URL} */ input, /** @type {RequestInit} */ init = {}) => {
        const url = String(input);
        if (url === `${ISSUER}/.well-known/openid-configuration`) {
            return Response.json({
                issuer: ISSUER,
                authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
                token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
                revocation_endpoint: `${ISSUER}/api/accounts/oauth/revoke`,
                jwks_uri: `${ISSUER}/.well-known/jwks.json`,
            });
        }
        if (url === `${ISSUER}/.well-known/jwks.json`) return fake.keys?.() ?? Response.json({ keys: [KEYS.jwk] });
        if (url.startsWith(`${RESOURCE}/`)) {
            api.push({ url, headers: new Headers(init.headers), body: init.body ? JSON.parse(String(init.body)) : undefined });
            if (url.endsWith("/models")) {
                return Response.json({
                    models: [
                        { slug: "gpt-x", display_name: "GPT-X", visibility: "list", context_window: 500000, input_modalities: ["text", "image"] },
                        { slug: "internal", display_name: "Internal", visibility: "hide" },
                    ],
                });
            }
            if (fake.responses) return fake.responses();
            // the plan's stream comes without a Content-Type
            return new Response(new TextEncoder().encode('data: {"type":"response.completed"}\n\n'));
        }
        const form = new URLSearchParams(String(init.body));
        posts.push({ url, form });
        if (url.endsWith("/oauth/token")) return (fake.token ?? defaultToken)(form);
        if (url.endsWith("/oauth/revoke")) return new Response(null, { status: 200 });
        return new Response("not found", { status: 404 });
    };
    const handle = createChatGPTHandler({
        store: memory.store, log,
        callbackHost: "127.0.0.1:8791",
        hosts: ["127.0.0.1:8791", "localhost:8791"],
        fetch: /** @type {typeof globalThis.fetch} */ (fetch),
        ...(fake.now && { now: fake.now }),
        ...(fake.sockets && { sockets: fake.sockets }),
    });
    /** Starts a sign-in; its URL's parameters. */
    async function signIn() {
        const response = await handle(request("/chatgpt/sign-in", { method: "POST", json: {} }));
        const url = new URL((await response.json()).authorize_url);
        lastNonce = url.searchParams.get("nonce") ?? undefined;
        return url.searchParams;
    }
    /** Signs in, as the browser's round trip would. */
    async function signedIn(user = "user-1") {
        subject = user;
        const params = await signIn();
        await handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
    }
    return { handle, posts, api, memory, signIn, signedIn, log };
}

/**
 * @param {string} path
 * @param {{ method?: string, origin?: string | null, json?: unknown, host?: string }} [init]
 */
function request(path, { method = "GET", origin = STUDIO, json, host = "127.0.0.1:8791" } = {}) {
    /** @type {Record<string, string>} */
    const headers = {};
    if (origin !== null) headers.origin = origin;
    if (json !== undefined) headers["content-type"] = "application/json";
    return new Request(`http://${host}${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
}

/** The callback OpenAI sends the browser to. @param {Record<string, string>} params */
const callback = (params) => request(`/auth/callback?${new URLSearchParams(params)}`, { origin: null });

/** A session call with a real socket pool and controlled handshakes. */
function pendingCalls(now = Date.now) {
    const pending = [];
    const sent = [];
    class Socket extends EventTarget {
        constructor() {
            super();
            pending.push(this);
        }
        send(text) { sent.push(text); }
        close() { this.dispatchEvent(new Event("close")); }
    }
    const sockets = createSockets({ url: "wss://fake.invalid", WebSocket: Socket });
    const client = helper({ sockets, now });
    const submit = (signal) => client.handle(new Request(`${BASE}/v1/responses`, {
        method: "POST", signal,
        headers: { origin: STUDIO, "content-type": "application/json", "x-agex-session": "s1" },
        body: JSON.stringify({ model: "gpt-x", input: "private prompt", stream: true }),
    }));
    return { ...client, sockets, pending, sent, submit };
}

describe("the ChatGPT helper", () => {
    it("never forwards a waiting prompt under a replacement account", async () => {
        const { handle, signedIn, pending, submit, api, sent, memory } = pendingCalls();
        await signedIn();
        const response = submit();
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        await handle(request("/chatgpt/sign-out", { method: "POST", json: {} }));
        await signedIn("user-2");
        expect(memory.saved.subject).toBe("user-2");
        pending[0].dispatchEvent(new Event("open"));
        const answer = await response;
        expect(sent).toHaveLength(0);
        expect(api.map(call => call.headers.get("authorization"))).toEqual([]);
        expect(answer.status).toBe(400);
        expect((await answer.json()).error.code).toBe("sign_in_changed");
    });

    it("ends handshakes and queued calls on sign-out, even before the handshakes finish", async () => {
        const { handle, signedIn, sockets, pending, submit, api, sent } = pendingCalls();
        await signedIn();
        const run = vi.spyOn(sockets, "run");
        const answers = Array.from({ length: 5 }, () => submit());
        await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(5));
        expect(pending).toHaveLength(4);
        await handle(request("/chatgpt/sign-out", { method: "POST", json: {} }));
        for (const answer of await Promise.all(answers)) {
            expect(answer.status).toBe(400);
            expect((await answer.json()).error.code).toBe("sign_in_changed");
        }
        for (const socket of pending) socket.dispatchEvent(new Event("open"));
        expect(api).toHaveLength(0);
        expect(sent).toHaveLength(0);
    });

    it("doesn't fall back when cancelled during a handshake", async () => {
        const { signedIn, pending, submit, api, sent } = pendingCalls();
        await signedIn();
        const caller = new AbortController();
        const answer = submit(caller.signal);
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        caller.abort();
        pending[0].dispatchEvent(new Event("error"));
        expect((await answer).status).toBe(499);
        expect(api).toHaveLength(0);
        expect(sent).toHaveLength(0);
    });

    it("can fall back under the same sign-in after a token rotation", async () => {
        let clock = Date.now();
        const { signedIn, pending, submit, api } = pendingCalls(() => clock);
        await signedIn();
        const answer = submit();
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        clock += 58 * 60_000;
        pending[0].dispatchEvent(new Event("error"));
        expect((await answer).status).toBe(200);
        expect(api.map(call => call.headers.get("authorization"))).toEqual(["Bearer at_2"]);
    });

    it("stops after a submitted request loses the socket before its first event", async () => {
        const { signedIn, pending, submit, api, sent } = pendingCalls();
        await signedIn();
        const answer = submit();
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        pending[0].dispatchEvent(new Event("open"));
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        pending[0].close();
        const result = await answer;
        expect(result.status).toBe(400);
        expect((await result.json()).error.code).toBe("stream_interrupted");
        expect(api).toHaveLength(0);
    });

    it("doesn't try HTTP or keep a socket when submission throws", async () => {
        const { signedIn, pending, submit, api, sockets } = pendingCalls();
        await signedIn();
        const answer = submit();
        await vi.waitFor(() => expect(pending).toHaveLength(1));
        pending[0].send = () => { throw new Error("private details"); };
        pending[0].dispatchEvent(new Event("open"));
        const result = await answer;
        expect(result.status).toBe(400);
        expect(await result.text()).not.toContain("private details");
        expect(api).toHaveLength(0);
        expect(sockets.size).toBe(0);
    });

    it("answers only its own host and the studio's pages", async () => {
        const { handle } = helper();
        expect((await handle(request("/chatgpt/status", { host: "evil.example:8791" }))).status).toBe(421);
        expect((await handle(request("/chatgpt/status", { origin: "https://evil.example" }))).status).toBe(403);
        expect((await handle(request("/chatgpt/status"))).status).toBe(200);
        expect((await handle(request("/chatgpt/token", { method: "POST" }))).status).toBe(415);
    });

    it("starts a first sign-in as a new registration of this host", async () => {
        const { signIn, memory } = helper();
        const params = await signIn();
        expect(params.get("client_id")).toBe("dynamic_agent_client");
        expect(params.get("agent_name_hint")).toBe("agex studio");
        expect(params.get("ext_agent_host_id")).toBe(memory.saved.hostId);
        expect(memory.saved.hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
        expect(params.get("redirect_uri")).toBe(`${BASE}/auth/callback`);
        expect(params.get("scope")).toBe(SCOPES);
        expect(params.get("resource")).toBe(RESOURCE);
        expect(params.get("code_challenge_method")).toBe("S256");
        expect(params.get("id_token_hint")).toBeNull();
    });

    it("exchanges the code, keeps the tokens, and hands out only the access token", async () => {
        const { handle, signIn, posts, memory } = helper();
        const params = await signIn();
        const page = await handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED, scope: GRANTED }));
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("ChatGPT connected");

        const exchange = posts.find((p) => p.form.get("grant_type") === "authorization_code");
        expect(exchange?.form.get("client_id")).toBe(ISSUED);
        expect(exchange?.form.get("redirect_uri")).toBe(`${BASE}/auth/callback`);
        expect(exchange?.form.get("resource")).toBe(RESOURCE);
        const verifier = /** @type {string} */ (exchange?.form.get("code_verifier"));
        expect(createHash("sha256").update(verifier).digest("base64url")).toBe(params.get("code_challenge"));

        expect(memory.saved).toMatchObject({ clientId: ISSUED, subject: "user-1", email: "a@example.com", accessToken: "at_1", refreshToken: "rt_1" });
        const status = await (await handle(request("/chatgpt/status"))).json();
        expect(status).toMatchObject({ signed_in: true, plan: true, email: "a@example.com" });
        expect(JSON.stringify(status)).not.toMatch(/at_1|rt_1/);
        // a local program may have the access token; a page never
        const token = await handle(request("/chatgpt/token", { method: "POST", json: {}, origin: null }));
        const body = await token.json();
        expect(body.access_token).toBe("at_1");
        expect(JSON.stringify(body)).not.toContain("rt_1");
        expect((await handle(request("/chatgpt/token", { method: "POST", json: {} }))).status).toBe(403);
    });

    it("leaves the sign-in under way to a callback of another state, or on another host", async () => {
        const { handle, signIn, posts } = helper();
        const params = await signIn();
        await handle(callback({ code: "c1", state: "forged", client_id: ISSUED }));
        const local = await handle(new Request(`http://localhost:8791/auth/callback?${new URLSearchParams({ code: "c1", state: /** @type {string} */ (params.get("state")) })}`));
        expect(local.status).toBe(421);
        expect(posts).toHaveLength(0);
        await handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        expect(posts).toHaveLength(1);
    });

    it("keeps the issued client but no tokens when the ID token doesn't verify", async () => {
        const other = await keyPair();
        const { handle, signIn, memory } = helper({
            token: async () => Response.json({ access_token: "at", refresh_token: "rt", id_token: await idToken({}, other.privateKey), token_type: "Bearer", expires_in: 3600, scope: GRANTED }),
        });
        const params = await signIn();
        await handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        expect(memory.saved.clientId).toBe(ISSUED);
        expect(memory.saved.accessToken).toBeUndefined();
        const again = await signIn();
        expect(again.get("client_id")).toBe(ISSUED);
        expect(again.get("agent_name_hint")).toBeNull();
    });

    it("signs in again with the saved client, the email as a hint", async () => {
        const { handle, signIn } = helper();
        const first = await signIn();
        await handle(callback({ code: "c1", state: /** @type {string} */ (first.get("state")), client_id: ISSUED }));
        const second = await signIn();
        expect(second.get("client_id")).toBe(ISSUED);
        expect(second.get("agent_name_hint")).toBeNull();
        expect(second.get("login_hint")).toBe("a@example.com");
        expect(second.get("ext_agent_host_id")).toBe(first.get("ext_agent_host_id"));
    });

    it("keeps the refresh token when a refresh doesn't rotate it", async () => {
        let clock = Date.now();
        let refreshed = 0;
        const fake = helper({
            now: () => clock,
            token: async (form) => {
                if (form.get("grant_type") === "refresh_token") {
                    refreshed += 1;
                    return Response.json({ access_token: "at_new", token_type: "Bearer", expires_in: 3600 });
                }
                return Response.json({ access_token: "at", refresh_token: "rt_kept", id_token: await idToken({ nonce: nonceOf }), token_type: "Bearer", expires_in: 3600, scope: GRANTED });
            },
        });
        const params = await fake.signIn();
        const nonceOf = params.get("nonce");
        await fake.handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        clock += 58 * 60_000;
        const answer = await (await fake.handle(request("/chatgpt/token", { method: "POST", json: {}, origin: null }))).json();
        expect(refreshed).toBe(1);
        expect(answer.access_token).toBe("at_new");
        expect(fake.memory.saved.refreshToken).toBe("rt_kept");
    });

    it("refreshes a token close to expiry once for requests at once, keeping the rotated refresh token", async () => {
        let clock = Date.now();
        const { handle, signIn, posts, memory } = helper({ now: () => clock });
        const params = await signIn();
        await handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        clock += 58 * 60_000;
        const answers = await Promise.all([1, 2, 3].map(() => handle(request("/chatgpt/token", { method: "POST", json: {}, origin: null })).then((r) => r.json())));
        expect(answers.map((a) => a.access_token)).toEqual(["at_2", "at_2", "at_2"]);
        const refreshes = posts.filter((p) => p.form.get("grant_type") === "refresh_token");
        expect(refreshes).toHaveLength(1);
        expect(refreshes[0].form.get("refresh_token")).toBe("rt_1");
        expect(refreshes[0].form.get("client_id")).toBe(ISSUED);
        expect(refreshes[0].form.get("scope")).toBeNull();
        expect(memory.saved.refreshToken).toBe("rt_2");
    });

    it("holds a rotated access token until the refreshed identity is verified, even on a later request", async () => {
        let clock = Date.now(), offline = false;
        const fake = helper({ now: () => clock, keys: () => {
            if (offline) throw new Error("private network failure");
            return Response.json({ keys: [KEYS.jwk] });
        } });
        await fake.signedIn();
        clock += 56 * 60_000;
        offline = true;
        for (let i = 0; i < 2; i++) {
            const answer = await fake.handle(request("/v1/models"));
            expect(answer.status).toBe(200);
            expect(fake.api.at(-1).headers.get("authorization")).toBe("Bearer at_1");
            expect(fake.memory.saved.refreshToken).toBe("rt_2");
        }
        offline = false;
        expect((await fake.handle(request("/v1/models"))).status).toBe(200);
        expect(fake.api.at(-1).headers.get("authorization")).toBe("Bearer at_2");
        expect(fake.posts.filter(p => p.form.get("grant_type") === "refresh_token")).toHaveLength(1);
    });

    it.each(["expired", "changed"])("never activates a pending refresh with an %s identity", async fault => {
        let clock = Date.now(), nonce;
        const fake = helper({
            now: () => clock,
            token: async form => {
                const fresh = form.get("grant_type") === "authorization_code";
                const claims = fresh ? { nonce } : fault === "expired" ? { exp: 1 } : { sub: "another" };
                return Response.json({
                    token_type: "Bearer", scope: GRANTED, expires_in: 3600,
                    access_token: fresh ? "old" : "unverified", refresh_token: "private",
                    id_token: await idToken(claims),
                });
            },
        });
        const params = await fake.signIn();
        nonce = params.get("nonce");
        await fake.handle(callback({ code: "c1", state: params.get("state"), client_id: ISSUED }));
        expect(fake.memory.saved.accessToken).toBe("old");
        clock += 56 * 60_000;
        for (let i = 0; i < 2; i++) {
            const answer = await fake.handle(request("/v1/models"));
            expect(answer.status).toBe(401);
            expect((await answer.json()).error).toBe("sign_in_required");
        }
        expect(fake.api).toEqual([]);
        expect(JSON.stringify(fake.memory.saved)).not.toMatch(/unverified|private|pendingRefresh/);
    });

    it("asks for a new sign-in when the refresh token is spent", async () => {
        let clock = Date.now();
        let refreshFails = false;
        const fake = helper({
            now: () => clock,
            token: async (form) => {
                if (refreshFails && form.get("grant_type") === "refresh_token") return Response.json({ error: "invalid_grant" }, { status: 400 });
                return Response.json({ access_token: "at", refresh_token: "rt", id_token: await idToken({ nonce: form.get("grant_type") === "authorization_code" ? nonceOf : undefined }), token_type: "Bearer", expires_in: 3600, scope: GRANTED });
            },
        });
        const params = await fake.signIn();
        const nonceOf = params.get("nonce");
        await fake.handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        expect(fake.memory.saved.accessToken).toBe("at");
        refreshFails = true;
        clock += 61 * 60_000;
        const answer = await fake.handle(request("/v1/models"));
        expect(answer.status).toBe(401);
        expect((await answer.json()).error).toBe("sign_in_required");
        expect(fake.memory.saved).toMatchObject({ clientId: ISSUED, subject: "user-1" });
        expect(fake.memory.saved.refreshToken).toBeUndefined();
    });

    it("refuses a token the plan scope wasn't granted for", async () => {
        const fake = helper({
            token: async () => Response.json({ access_token: "at", refresh_token: "rt", id_token: await idToken({ nonce: nonceOf }), token_type: "Bearer", expires_in: 3600, scope: "openid profile email offline_access" }),
        });
        const params = await fake.signIn();
        const nonceOf = params.get("nonce");
        await fake.handle(callback({ code: "c1", state: /** @type {string} */ (params.get("state")), client_id: ISSUED }));
        const answer = await fake.handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "hi" } }));
        expect(answer.status).toBe(403);
        expect((await answer.json()).error).toBe("plan_not_enabled");
    });

    it("revokes the refresh token on sign-out and forgets the account, so another may sign in", async () => {
        let subject = "user-1";
        /** @type {string | undefined} */
        let nonceNow;
        const { handle, signIn, posts, memory } = helper({
            token: async (form) =>
                Response.json({
                    access_token: `at-${subject}`,
                    refresh_token: `rt-${subject}`,
                    id_token: await idToken({ sub: subject, aud: form.get("client_id"), ...(nonceNow && { nonce: nonceNow }) }),
                    token_type: "Bearer",
                    expires_in: 3600,
                    scope: GRANTED,
                }),
        });
        const first = await signIn();
        nonceNow = first.get("nonce") ?? undefined;
        await handle(callback({ code: "c1", state: /** @type {string} */ (first.get("state")), client_id: ISSUED }));
        const hostId = memory.saved.hostId;
        const out = await (await handle(request("/chatgpt/sign-out", { method: "POST", json: {} }))).json();
        expect(out.revoked).toBe(true);
        const revoke = posts.find((p) => p.url.endsWith("/oauth/revoke"));
        expect(revoke?.form.get("token")).toBe("rt-user-1");
        expect(revoke?.form.get("token_type_hint")).toBe("refresh_token");
        expect(revoke?.form.get("client_id")).toBe(ISSUED);
        // the host stays; the account and its registration go
        expect(memory.saved).toEqual({ version: 1, hostId, savedAt: expect.any(String) });

        // another account signs in next, as a new registration
        subject = "user-2";
        const second = await signIn();
        expect(second.get("client_id")).toBe("dynamic_agent_client");
        expect(second.get("agent_name_hint")).toBe("agex studio");
        expect(second.get("ext_agent_host_id")).toBe(hostId);
        nonceNow = second.get("nonce") ?? undefined;
        const page = await handle(callback({ code: "c2", state: /** @type {string} */ (second.get("state")), client_id: "oaiapp_other" }));
        expect(await page.text()).toContain("ChatGPT connected");
        expect(memory.saved).toMatchObject({ subject: "user-2", clientId: "oaiapp_other", accessToken: "at-user-2" });
    });

    it("forwards the model list with the plan's token, answering the page's origin", async () => {
        const { handle, signedIn, api } = helper();
        expect((await handle(request("/v1/models"))).status).toBe(401);
        await signedIn();
        const answer = await handle(request("/v1/models"));
        expect(answer.status).toBe(200);
        expect(answer.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect((await answer.json()).models).toHaveLength(2);
        expect(api.at(-1)?.url).toBe(`${RESOURCE}/models`);
        expect(api.at(-1)?.headers.get("authorization")).toBe("Bearer at_1");
    });

    it.each(["post", "collect"])("does not invite replay after a failed HTTP %s", async phase => {
        const { handle, signedIn, api } = helper({ responses: () => {
            if (phase === "post") throw new Error("private details");
            return new Response(new ReadableStream({ start(c) { c.error(new Error("private details")); } }));
        } });
        await signedIn();
        const answer = await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "hi", stream: phase === "post" } }));
        expect(answer.status).toBe(400);
        const body = await answer.json();
        expect(body.error.code).toBe("stream_interrupted");
        expect(JSON.stringify(body)).not.toContain("private");
        expect(api).toHaveLength(1);
    });

    it("forwards a Responses request reshaped, its stream typed", async () => {
        const { handle, signedIn, api } = helper();
        await signedIn();
        const answer = await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "hi", stream: true, store: true, temperature: 0.2, max_output_tokens: 10 } }));
        expect(answer.status).toBe(200);
        expect(answer.headers.get("content-type")).toBe("text/event-stream");
        expect(answer.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(await answer.text()).toContain("response.completed");
        const sent = api.at(-1);
        expect(sent?.url).toBe(`${RESOURCE}/responses`);
        expect(sent?.body).toEqual({ model: "gpt-x", input: [{ role: "user", content: "hi" }], store: false, stream: true });
        expect((await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x" }, origin: "https://evil.example" }))).status).toBe(403);
        expect((await handle(new Request(`${BASE}/v1/responses`, { method: "POST", headers: { origin: STUDIO, "content-type": "text/plain" }, body: "{}" }))).status).toBe(415);
    });

    it("puts OpenAI's bare refusal into words", async () => {
        const { handle, signedIn, log } = helper({ responses: () => Response.json({ detail: "Unsupported parameter: x" }, { status: 400 }) });
        await signedIn();
        const answer = await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "hi" } }));
        expect(answer.status).toBe(400);
        expect(answer.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(JSON.stringify(log.mock.calls)).not.toContain("Unsupported parameter");
        expect(await answer.json()).toEqual({ error: { message: "ChatGPT refused the request: Unsupported parameter: x.", type: "invalid_request_error", code: "plan_refused", param: null } });
    });

    it("answers a usage limit with Manage usage, as a refusal not to retry", async () => {
        const { handle, signedIn } = helper({
            responses: () => Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit", type: "rate_limit_error" } }, { status: 429 }),
        });
        await signedIn();
        const answer = await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "hi" } }));
        expect(answer.status).toBe(403);
        const { error } = await answer.json();
        expect(error.code).toBe("subscription_sharing_usage_limit_exceeded");
        expect(error.message).toContain("https://chatgpt.com/settings/usage");
    });

    it("carries the page's AI SDK model to OpenAI as plan usage takes it", async () => {
        const { handle, signedIn, api } = helper({ responses: () => Response.json({ error: { message: "stop here", type: "invalid_request_error" } }, { status: 400 }) });
        await signedIn();
        // the page's fetch, as a browser sends it: from the studio's origin
        const pageFetch = /** @type {typeof fetch} */ (async (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set("origin", STUDIO);
            return handle(new Request(String(url), { ...init, headers }));
        });
        expect(await planModels(BASE, pageFetch)).toEqual([{ slug: "gpt-x", name: "GPT-X", context: 500000, images: true }]);

        const model = planModel("gpt-6.1-sol", { url: BASE, fetch: pageFetch });
        await expect(
            model.doStream({
                prompt: [
                    { role: "system", content: "You are the studio's agent." },
                    { role: "user", content: [{ type: "text", text: "list the files" }] },
                    {
                        role: "assistant",
                        content: [
                            { type: "reasoning", text: "", providerOptions: { openai: { itemId: "rs_1", reasoningEncryptedContent: "ENC" } } },
                            { type: "tool-call", toolCallId: "call_1", toolName: "bash", input: { cmd: "ls" } },
                        ],
                    },
                    { role: "tool", content: [{ type: "tool-result", toolCallId: "call_1", toolName: "bash", output: { type: "text", value: "a.txt" } }] },
                ],
                tools: [{ type: "function", name: "bash", description: "run a command", inputSchema: { type: "object", properties: { cmd: { type: "string" } }, required: ["cmd"] } }],
                maxOutputTokens: 16000,
                temperature: 0.3,
                reasoning: "medium",
            }),
        ).rejects.toThrow();
        const sent = api.at(-1);
        expect(sent?.headers.get("authorization")).toBe("Bearer at_1");
        const body = sent?.body;
        expect(body).toMatchObject({ model: "gpt-6.1-sol", store: false, stream: true, include: ["reasoning.encrypted_content"] });
        expect(body).not.toHaveProperty("instructions");
        for (const field of ["temperature", "max_output_tokens", "previous_response_id"]) expect(body).not.toHaveProperty(field);
        expect(body.tools).toEqual([expect.objectContaining({ type: "namespace", name: TOOL_NAMESPACE, tools: [expect.objectContaining({ type: "function", name: "bash" })] })]);
        expect(body.input.map((/** @type {any} */ i) => i.type ?? i.role)).toEqual(["developer", "user", "reasoning", "function_call", "function_call_output"]);
        expect(body.input[0]).toEqual({ role: "developer", content: "You are the studio's agent." });
        expect(body.input[2]).toMatchObject({ id: "rs_1", encrypted_content: "ENC" });
        expect(body.input[3]).toMatchObject({ name: "bash", namespace: TOOL_NAMESPACE });
    });

    it("carries a session's requests on its socket, and others over HTTP", async () => {
        /** @type {any[]} */
        const runs = [];
        const sockets = {
            run: async (/** @type {string} */ key, /** @type {string} */ token, /** @type {any} */ body) => {
                runs.push({ key, token, body });
                return { status: 200, stream: new Response('data: {"type":"response.completed"}\n\n').body };
            },
        };
        const { handle, signedIn, api } = helper({ sockets });
        await signedIn();
        const json = { model: "gpt-x", input: "hi", stream: true, temperature: 1 };
        const named = await handle(new Request(`${BASE}/v1/responses`, { method: "POST", headers: { origin: STUDIO, "content-type": "application/json", "x-agex-session": "my-session" }, body: JSON.stringify(json) }));
        expect(named.status).toBe(200);
        expect(named.headers.get("content-type")).toBe("text/event-stream");
        expect(named.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(runs).toEqual([{ key: "my-session", token: "at_1", body: { model: "gpt-x", input: [{ role: "user", content: "hi" }], store: false, stream: true } }]);
        expect(api).toHaveLength(0);
        await handle(request("/v1/responses", { method: "POST", json }));
        expect(runs).toHaveLength(1);
        expect(api.at(-1)?.url).toBe(`${RESOURCE}/responses`);
    });

    it("closes every session's socket when an account signs in or out", async () => {
        let closed = 0;
        const sockets = { run: async () => ({ status: 200, stream: new Response("").body }), close: () => void (closed += 1) };
        const { handle, signedIn } = helper({ sockets });
        await signedIn();
        // a connection opened as another sign-in mustn't carry this one's requests
        expect(closed).toBe(1);
        await handle(request("/chatgpt/sign-out", { method: "POST", json: {} }));
        expect(closed).toBe(2);
    });

    it("answers a request that didn't ask to stream with the stream's end, whole", async () => {
        const done = { id: "resp_1", object: "response", status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "A title" }] }] };
        const sse = (/** @type {any[]} */ events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
        const sockets = {
            run: async () => ({ status: 200, stream: new Response(sse([{ type: "response.created" }, { type: "response.completed", response: done }])).body }),
            close: () => {},
        };
        const { handle, signedIn, api } = helper({
            sockets,
            responses: () => new Response(new TextEncoder().encode(sse([{ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } } }]))),
        });
        await signedIn();
        // on a session's socket: the completed response, as JSON
        const named = await handle(new Request(`${BASE}/v1/responses`, { method: "POST", headers: { origin: STUDIO, "content-type": "application/json", "x-agex-session": "s1" }, body: JSON.stringify({ model: "gpt-x", input: "title this" }) }));
        expect(named.status).toBe(200);
        expect(named.headers.get("content-type")).toBe("application/json");
        expect(await named.json()).toEqual(done);
        // over HTTP, upstream still streamed: a failure, in words
        const plain = await handle(request("/v1/responses", { method: "POST", json: { model: "gpt-x", input: "title this" } }));
        expect(api.at(-1)?.body.stream).toBe(true);
        expect(plain.status).toBe(400);
        expect((await plain.json()).error.message).toContain("https://chatgpt.com/settings/usage");
    });

    it("goes over HTTP when a session's socket can't be opened", async () => {
        const sockets = { close() {}, run: async () => Promise.reject(new SocketUnavailable("the WebSocket to OpenAI didn't open")) };
        const { handle, signedIn, api } = helper({ sockets });
        await signedIn();
        const answer = await handle(new Request(`${BASE}/v1/responses`, { method: "POST", headers: { origin: STUDIO, "content-type": "application/json", "x-agex-session": "s1" }, body: JSON.stringify({ model: "gpt-x", input: "hi" }) }));
        expect(answer.status).toBe(200);
        expect(api.at(-1)?.url).toBe(`${RESOURCE}/responses`);
    });

    it("lets the page name its session in a preflight", async () => {
        const { handle } = helper();
        const answer = await handle(new Request(`${BASE}/v1/responses`, { method: "OPTIONS", headers: { origin: STUDIO, "access-control-request-method": "POST", "access-control-request-headers": "content-type,x-agex-session" } }));
        expect(answer.status).toBe(204);
        expect(answer.headers.get("access-control-allow-headers")).toContain("x-agex-session");
    });

    it("names the page's session on its plan model's requests", async () => {
        /** @type {string[]} */
        const keys = [];
        const sockets = {
            run: async (/** @type {string} */ key) => {
                keys.push(key);
                return { status: 400, error: { error: { message: "stop here", type: "invalid_request_error" } } };
            },
        };
        const { handle, signedIn } = helper({ sockets });
        await signedIn();
        const pageFetch = /** @type {typeof fetch} */ (async (url, init) => {
            const headers = new Headers(init?.headers);
            headers.set("origin", STUDIO);
            return handle(new Request(String(url), { ...init, headers }));
        });
        const model = planModel("gpt-6.1-sol", { url: BASE, fetch: pageFetch, session: "studio-session-1" });
        await expect(model.doStream({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] })).rejects.toThrow();
        expect(keys).toEqual(["studio-session-1"]);
    });
});

describe("planBody", () => {
    it("makes system items developer ones and namespaces a forced function", () => {
        const body = planBody({
            model: "m",
            input: [{ role: "user", content: "a" }, { role: "system", content: "b" }],
            tools: [{ type: "function", name: "f" }, { type: "web_search" }],
            tool_choice: { type: "function", name: "f" },
        });
        expect(body.instructions).toBeUndefined();
        expect(body.input[1]).toEqual({ role: "developer", content: "b" });
        expect(body.tools).toEqual([{ type: "web_search" }, { type: "namespace", name: TOOL_NAMESPACE, description: expect.any(String), tools: [{ type: "function", name: "f" }] }]);
        expect(body.tool_choice).toEqual({ type: "function", name: "f", namespace: TOOL_NAMESPACE });
    });

    it("keeps the opening system text in the input, as a developer message", () => {
        const body = planBody({
            model: "m",
            instructions: "first",
            input: [{ role: "system", content: [{ type: "input_text", text: "second" }] }, { role: "developer", content: "third" }, { role: "user", content: "go" }],
        });
        expect(body.instructions).toBe("first");
        expect(body.input).toEqual([{ role: "developer", content: [{ type: "input_text", text: "second" }] }, { role: "developer", content: "third" }, { role: "user", content: "go" }]);
    });
});
