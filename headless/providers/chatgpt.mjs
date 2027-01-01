import { once } from "node:events";
import { createServer } from "node:http";
import { ATTEMPT_MS, CALLBACK_PATH, PLAN_SCOPE, createChatGPTHandler } from "../../minter/chatgpt.js";
import { createSockets } from "../../minter/chatgpt-ws.js";
import { jsonFile } from "../../minter/json-file.mjs";
import { bare } from "../../src/lib/model-catalog.js";
import { planResponses } from "../../src/lib/plan-responses.js";

/** The helper's own record, with the models listed at sign-in beside it.
 * @typedef {import("../../minter/chatgpt.js").Saved & { models?: string[] }} Saved */
/** @typedef {{ read(): Promise<Saved | null>, write(saved: Saved): Promise<void> }} Store */

// These Requests go straight to the helper function. No helper port or
// pairing key, and no API routes on the OAuth callback listener.
const internal = "https://chatgpt.invalid";
/** @param {Store} store @param {{ callbackHost?: string, sockets?: ReturnType<typeof createSockets> }} [options] */
function helper(store, { callbackHost = "", sockets } = {}) {
    const handle = createChatGPTHandler({
        store, callbackHost, sockets, hosts: [new URL(internal).host], origins: [],
        fetch: (url, init) => fetch(url, { ...init, redirect: "error", signal: init?.signal ?? AbortSignal.timeout(30_000) }),
    });
    /** @param {string} path @param {AbortSignal} [signal] */
    const get = (path, signal) => handle(new Request(internal + path, { signal }));
    const post = (/** @type {string} */ path) => handle(new Request(internal + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    }));
    return { handle, get, post };
}

/** @param {Saved | null} saved */
function hasPlan(saved) {
    return saved?.accessToken && saved.clientId && (saved.refreshToken || saved.expiresAt > Date.now())
        && Array.isArray(saved.scopes) && saved.scopes.includes(PLAN_SCOPE);
}

// OpenAI plan slugs only, never a URL or a display name.
/** @param {unknown} slugs @returns {string[]} */
function suggestions(slugs) {
    if (!Array.isArray(slugs)) return [];
    return [...new Set(slugs.filter(id => typeof id === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,247}$/.test(id)
        && !id.includes("..")))].slice(0, 64);
}

/** The picker only needs the display name and slug. Ask through
 * the same handler as inference so refresh-token rotation is serialized.
 * @param {ReturnType<typeof helper>} api */
async function listModels(api) {
    const response = await api.get("/v1/models", AbortSignal.timeout(10_000));
    if (!response.ok) {
        // The helper also reports usage limits as 403. Retain the refusal
        // code for the registry's classifier, never the provider message.
        const body = await response.json().catch(() => null);
        const raw = typeof body?.error === "string" ? body.error : body?.error?.code;
        const code = typeof raw === "string" && /^[a-z0-9_]{1,80}$/.test(raw) ? raw : null;
        throw Object.assign(new Error("ChatGPT model list unavailable"), { status: response.status, code });
    }
    const { models } = await response.json();
    if (!Array.isArray(models)) throw new Error("Invalid ChatGPT model list");
    const names = new Map();
    for (const row of models) {
        if (row?.visibility !== "list" || names.has(row.slug)) continue;
        const label = typeof row.display_name === "string" ? row.display_name.trim() : "";
        names.set(row.slug, label && label.length <= 200 && !/[\x00-\x1f\x7f]/.test(label) ? label : row.slug);
    }
    return suggestions([...names.keys()]).map(id => ({ ...bare(id), name: names.get(id) }));
}

// Called under the Hub directory lock, once per running Hub. All sessions
// share a single refresh queue, including across model changes.
/** @param {string} directory */
export async function openChatGPT(directory) {
    const store = jsonFile(directory, "chatgpt.json");
    const saved = await store.read();
    if (!hasPlan(saved)) return null;

    const sockets = createSockets({ url: "wss://api.openai.com/v1/responses" });
    const api = helper(store, { sockets });
    return {
        models: suggestions(saved.models),
        list: () => listModels(api),
        /** @param {string} modelId @param {string} [session] */
        model(modelId, session) {
            return planResponses(modelId, internal + "/v1", (_input, init) => {
                const headers = new Headers({ "content-type": "application/json" });
                if (session) headers.set("x-agex-session", session);
                return api.handle(new Request(internal + "/v1/responses", {
                    method: "POST", headers, body: init.body, signal: init.signal,
                }));
            }, "chatgpt");
        },
        close: sockets.close,
    };
}

// Only a matching callback ends the wait. The helper independently checks
// state, nonce and identity before saving the credentials.
/** @param {Store} store */
async function login(store) {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    let timer;
    try {
        const callbackHost = `127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;
        const api = helper(store, { callbackHost });
        const started = await api.post("/chatgpt/sign-in");
        if (!started.ok) throw new Error("Could not start ChatGPT sign-in");
        const { authorize_url } = await started.json();
        const state = new URL(authorize_url).searchParams.get("state");
        const callback = Promise.withResolvers();
        server.on("request", (req, res) => {
            if (req.method !== "GET" || req.headers.host !== callbackHost || !req.url.startsWith(CALLBACK_PATH + "?")) {
                return res.writeHead(404).end();
            }
            const url = new URL(`http://${callbackHost}${req.url}`);
            const states = url.searchParams.getAll("state");
            if (states.length !== 1 || states[0] !== state) return res.writeHead(400).end();
            callback.resolve({ url, res });
        });
        console.log(`Open this link on the Hub computer to sign in with ChatGPT within 10 minutes. Keep the link private.\n${authorize_url}`);
        timer = setTimeout(() => callback.reject(new Error("ChatGPT sign-in timed out")), ATTEMPT_MS);
        const { url, res } = await callback.promise;
        server.close();
        const page = await api.handle(new Request(url));
        res.writeHead(page.status, Object.fromEntries(page.headers)).end(await page.text());
        const status = await (await api.get("/chatgpt/status")).json();
        if (status.last_error !== null || !status.signed_in) throw new Error("ChatGPT sign-in did not complete");
        return status;
    } finally {
        clearTimeout(timer);
        if (server.listening) server.close();
        server.closeAllConnections();
    }
}

// Refresh the picker at login. A failed listing should never prevent
// signing in or require an online lookup when the Hub next starts.
/** @param {ReturnType<typeof helper>} api @param {Store} store */
async function cacheModels(api, store) {
    /** @type {string[]} */
    let models = [];
    try {
        models = (await listModels(api)).map(row => row.id);
    } catch {
        // Suggestions can also be provided by HUB_MODELS.
    }
    if (!models.length) console.warn("No ChatGPT suggestions available. You can set HUB_MODELS in the Hub .env.");
    // The authenticated listing may have rotated the refresh token.
    await store.write({ ...await store.read(), models });
}

/** @param {string} directory @param {string} action */
export async function chatgptCommand(directory, action) {
    const store = jsonFile(directory, "chatgpt.json");
    const api = helper(store);
    if (action === "logout") {
        const { revoked } = await (await api.post("/chatgpt/sign-out")).json();
        console.log(revoked ? "Signed out of ChatGPT." : "Signed out locally. Remote revocation was not confirmed.");
        return;
    }
    if (action !== "login" && action !== "status") throw new Error("Expected login, status or logout");
    if (action === "login" && (await login(store)).plan) await cacheModels(api, store);
    const saved = await store.read();
    console.log(!saved?.accessToken ? "Signed out of ChatGPT." :
        hasPlan(saved) ? "Signed in to ChatGPT with plan access." : "ChatGPT plan unavailable. Sign in again and grant plan access.");
}
