/**
 * A ChatGPT plan as the studio's model. The person signs in with
 * ChatGPT (OpenAI's Sign in with ChatGPT) through the local helper
 * (`pnpm helper`, minter/), which keeps the credentials and carries the
 * page's model requests to OpenAI: OpenAI answers a plan's token without
 * CORS headers, so the page can't call it directly, and no token ever
 * reaches the page.
 *
 * The AI SDK's OpenAI Responses model builds each request, aimed at the
 * helper's `/v1`; the helper reshapes it as plan usage takes it and
 * sends it on the session's own WebSocket to OpenAI, which is all a
 * plan's prompt cache spans. Each request carries the key this browser
 * paired with (`helper-client.js`).
 */

import { createOpenAI } from "@ai-sdk/openai";
import { get, writable } from "svelte/store";
import { HelperError, helperBase, helperHeaders, helperUnpaired, helperUnreachable } from "./helper-client.js";
import { readLocal, writeLocal } from "./local.js";

export const USAGE_URL = "https://chatgpt.com/settings/usage";

/** @typedef {typeof fetch} Fetch */

/**
 * The helper's own refusal (`{error: "code", detail}`), in words for the
 * person; null for anything else, OpenAI's errors included, which the
 * AI SDK reads itself.
 *
 * @param {string} url @param {number} status @param {any} body
 * @returns {HelperError | null}
 */
export function helperRefusal(url, status, body) {
    const code = typeof body?.error === "string" ? body.error : null;
    if (code === null) return null;
    if (code === "unpaired") return helperUnpaired(url);
    if (code === "sign_in_required") return new HelperError(code, "You're not signed in with ChatGPT, or the sign-in expired: Continue with ChatGPT in Settings → Model.");
    if (code === "plan_not_enabled") return new HelperError(code, "You signed in with ChatGPT without letting agex studio use your plan: Continue with ChatGPT again in Settings → Model, and allow it.");
    if (code === "refresh_unavailable") return new HelperError(code, "The helper couldn't renew your ChatGPT sign-in just now. Try again in a little while.");
    return new HelperError(code, `The local helper answered ${status}${body?.detail ? `: ${body.detail}` : "."}`);
}

/**
 * `fetch` to the helper: without the placeholder key the SDK sends as a
 * bearer (the helper adds the plan's), with this browser's pairing key,
 * naming the session when there is one, and with the helper's own
 * refusals said in words.
 *
 * @param {string} url @param {Fetch} base @param {string} [session]
 * @returns {Fetch}
 */
function helperFetch(url, base, session) {
    return async (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        for (const [name, value] of Object.entries(helperHeaders(url))) headers.set(name, value);
        // the helper keeps a connection to OpenAI per session: the plan
        // caches prompts only within one
        if (session) headers.set("x-agex-session", session);
        let response;
        try {
            response = await base(input, { ...init, headers, credentials: "omit" });
        } catch (e) {
            if (init?.signal?.aborted) throw e;
            throw helperUnreachable(url);
        }
        if (!response.ok) {
            const refusal = helperRefusal(url, response.status, await response.clone().json().catch(() => null));
            if (refusal !== null) throw refusal;
        }
        return response;
    };
}

/** @type {Fetch} */
const network = (input, init) => fetch(input, init);

/**
 * The AI SDK model for `modelId` (a slug from the plan's model list) on
 * the person's ChatGPT plan, through the helper at `url`. Every call
 * goes with `store: false`, so the SDK sends past reasoning whole (its
 * encrypted content), not as a reference to a stored response, which
 * plan usage never keeps.
 *
 * `session` names whose requests these are: the helper carries a
 * session's requests on one connection to OpenAI.
 *
 * @param {string} modelId
 * @param {{ url: string, fetch?: Fetch, session?: string }} opts
 */
export function planModel(modelId, opts) {
    const base = opts.fetch ?? network;
    const model = createOpenAI({ apiKey: "chatgpt-helper", baseURL: `${helperBase(opts.url)}/v1`, fetch: helperFetch(opts.url, base, opts.session) }).responses(modelId);
    const unstored = (/** @type {any} */ options) => ({
        ...options,
        providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.openai, store: false } },
    });
    const wrapped = Object.create(model);
    wrapped.doStream = (/** @type {any} */ options) => model.doStream(unstored(options));
    wrapped.doGenerate = (/** @type {any} */ options) => model.doGenerate(unstored(options));
    return wrapped;
}

/** @typedef {{ slug: string, name: string, context: number | null, images: boolean }} PlanModel */

/**
 * The models the person's plan offers, in OpenAI's order: those meant
 * for a picker (`visibility: "list"`), with their context windows and
 * whether they take images.
 *
 * @param {string} url @param {Fetch} [fetchImpl]
 * @returns {Promise<PlanModel[]>}
 */
export async function planModels(url, fetchImpl = network) {
    const response = await helperFetch(url, fetchImpl)(`${helperBase(url)}/v1/models`);
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new HelperError("models", body?.error?.message ?? `The plan's model list answered ${response.status}.`);
    const models = Array.isArray(body?.models) ? body.models : [];
    return models
        .filter((/** @type {any} */ m) => m?.visibility === "list" && typeof m.slug === "string")
        .map((/** @type {any} */ m) => ({
            slug: m.slug,
            name: typeof m.display_name === "string" ? m.display_name : m.slug,
            context: typeof m.context_window === "number" ? m.context_window : null,
            images: Array.isArray(m.input_modalities) ? m.input_modalities.includes("image") : true,
        }));
}

/** The plan's models once listed (`loadPlanModels`); null before.
 *  @type {import("svelte/store").Writable<PlanModel[] | null>} */
export const planCatalogStore = writable(null);

/** Counts listings, so only the latest one's answer is kept. */
let listings = 0;

/**
 * Lists the plan's models into `planCatalogStore`: the latest listing's
 * answer, so a slow one from a helper since replaced is dropped.
 *
 * @param {string} url @param {Fetch} [fetchImpl]
 */
export async function loadPlanModels(url, fetchImpl = network) {
    const mine = ++listings;
    const list = await planModels(url, fetchImpl);
    if (mine === listings) planCatalogStore.set(list);
    return list;
}

/** What the plan's list says of `slug`; null before the list, or for a model it doesn't list.
 *  @param {string} slug */
export function planModelInfo(slug) {
    return get(planCatalogStore)?.find((m) => m.slug === slug) ?? null;
}

/**
 * The helper's word on the sign-in. Null when the helper isn't
 * answering; a `HelperError` for this browser not being paired.
 *
 * @param {string} url @param {Fetch} [fetchImpl]
 * @returns {Promise<{ signed_in: boolean, plan: boolean, email: string | null, registered: boolean, signing_in: boolean, last_error: string | null } | null>}
 */
export async function planStatus(url, fetchImpl = network) {
    let response;
    try {
        response = await helperFetch(url, fetchImpl)(`${helperBase(url)}/chatgpt/status`);
    } catch (e) {
        if (e instanceof HelperError && e.code === "unreachable") return null;
        throw e;
    }
    return response.ok ? await response.json() : null;
}

/** @param {string} url @param {string} path @param {Fetch} fetchImpl */
async function post(url, path, fetchImpl) {
    const response = await helperFetch(url, fetchImpl)(`${helperBase(url)}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
    });
    return response.json().catch(() => ({}));
}

/**
 * Starts a sign-in through the helper: the authorize URL, for the page
 * to open in a tab of its own; the helper hears the callback.
 *
 * @param {string} url @param {Fetch} [fetchImpl]
 * @returns {Promise<string>}
 */
export async function startPlanSignIn(url, fetchImpl = network) {
    const body = await post(url, "/chatgpt/sign-in", fetchImpl);
    if (typeof body?.authorize_url !== "string") throw new HelperError("sign_in", "The helper didn't say where to sign in.");
    return body.authorize_url;
}

/**
 * Signs out of ChatGPT: the helper revokes the sign-in at OpenAI and
 * forgets the account, so another may sign in next. Whether OpenAI
 * confirmed the revocation.
 *
 * @param {string} url @param {Fetch} [fetchImpl]
 * @returns {Promise<boolean>}
 */
export async function planSignOut(url, fetchImpl = network) {
    const body = await post(url, "/chatgpt/sign-out", fetchImpl);
    planCatalogStore.set(null);
    return body?.revoked === true;
}

/** Where the first-use notice's dismissal is kept. */
const NOTICE_KEY = "agex-studio-chatgpt-plan-notice";

/** Whether the person has seen the "You're using your ChatGPT plan" notice. */
export function planNoticeSeen() {
    return readLocal(NOTICE_KEY) === "seen";
}

/** Remembers that the notice was seen, so it shows once. */
export function notePlanNoticeSeen() {
    writeLocal(NOTICE_KEY, "seen");
}
