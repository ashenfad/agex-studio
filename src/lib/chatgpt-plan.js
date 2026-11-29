/**
 * A ChatGPT plan as the studio's model (a spike; roadmap/siwc.md). The
 * person signs in with ChatGPT through the local ChatGPT helper
 * (`pnpm chatgpt`, minter/chatgpt.js), which keeps the credentials and
 * carries the page's model requests to OpenAI: OpenAI answers a plan's
 * token without CORS headers, so the page can't call it directly, and
 * no token ever reaches the page.
 *
 * The AI SDK's OpenAI Responses model builds each request, aimed at the
 * helper's `/v1`; the helper reshapes it as plan usage takes it
 * (streamed, unstored, tools in a namespace, system text as
 * `instructions`, no `temperature` or `max_output_tokens`).
 */

import { createOpenAI } from "@ai-sdk/openai";

export const HELPER_URL = "http://127.0.0.1:8792";
export const USAGE_URL = "https://chatgpt.com/settings/usage";

/** A refusal from the helper, by its code (`sign_in_required`,
 *  `plan_not_enabled`, `helper_unreachable`). */
export class PlanError extends Error {
    /** @param {string} code @param {string} message */
    constructor(code, message) {
        super(message);
        this.name = "PlanError";
        this.code = code;
    }
}

/** @param {string} helper */
const unreachable = (helper) => new PlanError("helper_unreachable", `The ChatGPT helper isn't answering at ${helper}. Start it with \`pnpm chatgpt\`.`);

/**
 * `fetch` to the helper: without the placeholder key the SDK sends as a
 * bearer (the helper adds the real one), naming the session when there
 * is one, and with an unreachable helper said in words.
 *
 * @param {string} helper @param {typeof fetch} base @param {string} [session]
 * @returns {typeof fetch}
 */
function helperFetch(helper, base, session) {
    return async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        // the helper keeps a connection to OpenAI per session: the plan
        // caches prompts only within one
        if (session) headers.set("x-agex-session", session);
        try {
            return await base(url, { ...init, headers });
        } catch (e) {
            if (init?.signal?.aborted) throw e;
            throw unreachable(helper);
        }
    };
}

/**
 * The AI SDK model for `modelId` (a slug from the plan's model list) on
 * the person's ChatGPT plan. Every call goes with `store: false`, so
 * the SDK sends past reasoning whole (its encrypted content), not as a
 * reference to a stored response, which plan usage never keeps.
 *
 * `session` names whose requests these are: the helper carries a
 * session's requests on one connection to OpenAI, which is all the
 * plan's prompt cache spans.
 *
 * @param {string} modelId
 * @param {{ helper?: string, fetch?: typeof fetch, session?: string }} [opts]
 */
export function planModel(modelId, opts = {}) {
    const helper = opts.helper ?? HELPER_URL;
    const base = opts.fetch ?? ((url, init) => fetch(url, init));
    const model = createOpenAI({ apiKey: "chatgpt-helper", baseURL: `${helper}/v1`, fetch: helperFetch(helper, base, opts.session) }).responses(modelId);
    const unstored = (/** @type {any} */ options) => ({
        ...options,
        providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.openai, store: false } },
    });
    const wrapped = Object.create(model);
    wrapped.doStream = (/** @type {any} */ options) => model.doStream(unstored(options));
    wrapped.doGenerate = (/** @type {any} */ options) => model.doGenerate(unstored(options));
    return wrapped;
}

/**
 * The models the person's plan offers, in OpenAI's order: those meant
 * for a picker (`visibility: "list"`), with their context windows.
 *
 * @param {{ helper?: string, fetch?: typeof fetch }} [opts]
 * @returns {Promise<{ slug: string, name: string, context: number | null, images: boolean }[]>}
 */
export async function planModels(opts = {}) {
    const helper = opts.helper ?? HELPER_URL;
    const response = await helperFetch(helper, opts.fetch ?? ((url, init) => fetch(url, init)))(`${helper}/v1/models`);
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new PlanError(body?.error ?? "models", body?.detail ?? `The model list answered ${response.status}.`);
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

/**
 * Starts a sign-in through the helper: the authorize URL, for the page
 * to open in a tab of its own; the helper hears the callback.
 *
 * @param {{ helper?: string }} [opts]
 * @returns {Promise<string>}
 */
export async function startPlanSignIn(opts = {}) {
    const helper = opts.helper ?? HELPER_URL;
    let response;
    try {
        response = await fetch(`${helper}/chatgpt/sign-in`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    } catch {
        throw unreachable(helper);
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok || typeof body.authorize_url !== "string") throw new PlanError(body.error ?? "helper", body.detail ?? `The ChatGPT helper answered ${response.status}.`);
    return body.authorize_url;
}

/**
 * The helper's word on the sign-in. Null when the helper isn't answering.
 *
 * @param {{ helper?: string }} [opts]
 * @returns {Promise<{ signed_in: boolean, plan: boolean, email: string | null, signing_in: boolean, last_error: string | null } | null>}
 */
export async function planStatus(opts = {}) {
    try {
        const response = await fetch(`${opts.helper ?? HELPER_URL}/chatgpt/status`);
        return response.ok ? await response.json() : null;
    } catch {
        return null;
    }
}
