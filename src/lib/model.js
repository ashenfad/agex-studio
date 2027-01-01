/**
 * The model a turn runs on, from the settings: an AI SDK model, which
 * agex-ts drives directly.
 *
 * - **OpenRouter:** the OpenRouter provider, with the key, and the
 *   provider routing set for the model (`openrouter-routing.js`).
 * - **A custom endpoint:** Anthropic-shaped (a direct key, a local
 *   Meridian, a proxy) or OpenAI-compatible (vLLM, Ollama, LiteLLM).
 * - **A ChatGPT plan** (a spike): OpenAI's Responses API through the
 *   local ChatGPT helper, which holds the sign-in (`chatgpt-plan.js`).
 * - **A scripted model,** in dev builds only, for the driver's checks.
 *
 * An Anthropic-shaped custom endpoint gets an `x-session-affinity` key
 * per conversation: Meridian resumes a backing session for each, which
 * keeps its prompt cache warm. A model is built per session, so the key
 * can name it.
 */

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { anthropicBaseUrl, conversationKey } from "./affinity.js";
import { loadPlanModels, planModel, planModelInfo } from "./chatgpt-plan.js";
import { writable } from "svelte/store";
import { endpointList, listModels } from "./model-catalog.js";
import { folding } from "./folding.js";
import { fittingImages } from "./image-fit.js";
import { ROUTER_HEADERS } from "./openrouter-api.js";
import { loadModels, modelInfo } from "./openrouter-models.js";
import { routingOf } from "./openrouter-routing.js";

export { anthropicBaseUrl, conversationKey };

// Start loading alongside the workspace. A fast first turn can join the
// lookup before constructing its agent, but an offline catalog must never
// block the session. Late results still update the meter and future turns.
/** @type {Map<string, Promise<void>>} */
const pending = new Map();

/** @param {"openrouter" | "chatgpt"} source @param {string} [helperUrl] */
export function preloadCatalog(source, helperUrl = "") {
    const listing = source === "chatgpt" ? loadPlanModels(helperUrl) : loadModels();
    trackCatalog(source, listing);
}

/** @param {string} source @param {Promise<unknown>} listing */
function trackCatalog(source, listing) {
    const ready = new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        const done = () => { clearTimeout(timer); resolve(); };
        listing.then(done, done);
    });
    pending.set(source, ready);
    void ready.then(() => {
        if (pending.get(source) === ready) pending.delete(source);
    });
}

/** @param {Settings} settings */
export function pendingCatalog(settings) {
    return pending.get(settings.accessMode);
}

/** @typedef {import("./settings.js").Settings} Settings */

// A custom endpoint can reuse another service's model IDs. Scope the
// in-memory metadata to this connection and keep credentials out of stores.
/** @typedef {Pick<Settings, "wire" | "baseUrl" | "endpointKey">} Endpoint */
export const endpointCatalog = writable(0);
/** @type {Endpoint & { rows: import("./model-catalog.js").CatalogModel[] } | undefined} */
let endpoint;
/** @param {Endpoint} s */
const sameEndpoint = s => endpoint && endpoint.wire === s.wire && endpoint.baseUrl === s.baseUrl && endpoint.endpointKey === s.endpointKey;

/** @param {Endpoint} s */
export async function endpointModels(s) {
    const current = sameEndpoint(s) ? endpoint : null;
    const rows = await listModels(endpointList(s),
        (url, init) => fetch(url, { ...init, credentials: "omit", redirect: "error" }), AbortSignal.timeout(10000));
    if (current && current === endpoint) {
        current.rows = rows;
        endpointCatalog.update(n => n + 1);
    }
    return rows;
}

/** @param {Endpoint} s */
export function preloadEndpoint({ wire, baseUrl, endpointKey }) {
    endpoint = { wire, baseUrl, endpointKey, rows: [] };
    endpointCatalog.update(n => n + 1);
    trackCatalog("custom", endpointModels(endpoint));
}

/** Anthropic-shaped traffic to a custom endpoint other than Anthropic's
 *  own: a proxy like Meridian, which keys its sessions by
 *  `x-session-affinity`. Never sent to api.anthropic.com or OpenRouter,
 *  whose CORS allow-lists would refuse the header.
 *  @param {Settings} s */
export function usesSessionAffinity(s) {
    if (s.accessMode !== "custom" || s.wire !== "anthropic") return false;
    try {
        return new URL(anthropicBaseUrl(s.baseUrl)).hostname !== "api.anthropic.com";
    } catch {
        return false;
    }
}

/** Origins whose CORS refused `x-session-affinity`: requests to them go
 *  without it until reload. */
const affinityRefused = new Set();

/**
 * `fetch` tagging each request with its conversation's affinity key. A
 * proxy whose CORS allow-list lacks the header fails the request as a
 * network error does (a `TypeError`), so a failed tagged request is
 * retried untagged, and the origin stops getting the header only if the
 * retry succeeds: when it fails too, the network is the problem.
 *
 * @param {string} session
 * @param {typeof fetch} [baseFetch]
 * @returns {typeof fetch}
 */
export function sessionAffinityFetch(session, baseFetch = (url, init) => fetch(url, init)) {
    return async (url, init) => {
        const origin = new URL(String(url)).origin;
        const key = affinityRefused.has(origin) ? null : conversationKey(session, init?.body);
        if (key === null) return baseFetch(url, init);
        try {
            return await baseFetch(url, {
                ...init,
                headers: { .../** @type {Record<string, string>} */ (init?.headers), "x-session-affinity": key },
            });
        } catch (err) {
            if (!(err instanceof TypeError) || init?.signal?.aborted) throw err;
            const response = await baseFetch(url, init);
            affinityRefused.add(origin);
            console.warn(`[model] ${origin} refused x-session-affinity; sending requests without it`);
            return response;
        }
    };
}

/**
 * The AI SDK model for `session`'s turns, the images in its requests
 * fitted to what a model takes (`image-fit.js`). `scripted` (dev only)
 * is built by the caller, which holds the script.
 *
 * @param {Settings} s
 * @param {{ session: string, fetch?: typeof fetch }} opts
 */
export function buildModel(s, opts) {
    return fittingImages(baseModel(s, opts));
}

/** The provider's model, as `buildModel` gives it before fitting.
 *  @param {Settings} s @param {{ session: string, fetch?: typeof fetch }} opts */
function baseModel(s, opts) {
    if (s.accessMode === "openrouter") {
        const provider = routingOf(s);
        return createOpenRouter({
            apiKey: s.routerKey,
            headers: ROUTER_HEADERS,
            ...(opts.fetch && { fetch: opts.fetch }),
        })(modelOf(s), provider && { provider });
    }
    if (s.accessMode === "chatgpt") return planModel(modelOf(s), { url: s.helperUrl, session: opts.session, ...(opts.fetch && { fetch: opts.fetch }) });
    if (s.accessMode !== "custom") {
        throw new Error(`no model for access mode ${JSON.stringify(s.accessMode)}`);
    }
    if (s.wire === "anthropic") {
        return createAnthropic({
            apiKey: s.endpointKey || "none",
            baseURL: anthropicBaseUrl(s.baseUrl),
            headers: { "anthropic-dangerous-direct-browser-access": "true" },
            fetch: usesSessionAffinity(s)
                ? sessionAffinityFetch(opts.session, opts.fetch)
                : opts.fetch,
        })(modelOf(s));
    }
    return createOpenAICompatible({
        name: "custom",
        baseURL: s.baseUrl.trim().replace(/\/+$/, ""),
        ...(s.endpointKey && { apiKey: s.endpointKey }),
        ...(opts.fetch && { fetch: opts.fetch }),
    })(modelOf(s));
}

/** The settings' thinking as agex-ts takes it.
 *  @param {Settings} s */
export function thinkingOf(s) {
    return s.thinking === "off" ? false : s.thinking;
}

/** The model the settings' service is asked for.
 *  @param {Settings} s */
export function modelOf(s) {
    return (s.accessMode === "custom" ? s.endpointModel : s.accessMode === "chatgpt" ? s.chatgptModel : s.routerModel).trim();
}

/** Whether the model in use takes images: on OpenRouter as its catalog
 *  says, on a ChatGPT plan as the plan's list says, else (a custom
 *  endpoint, a model neither lists) as the settings say. @param {Settings} s */
export function visionOf(s) {
    if (s.accessMode === "openrouter") {
        const info = modelInfo(s.routerModel);
        if (info !== null) return info.images;
    }
    if (s.accessMode === "chatgpt") {
        const info = planModelInfo(s.chatgptModel);
        if (info !== null) return info.images;
    }
    return s.vision;
}

/** The model's context window, when its service's list says: OpenRouter's
 *  catalog, an endpoint or a ChatGPT plan. @param {Settings} s */
export function contextOf(s) {
    if (s.accessMode === "custom" && sameEndpoint(s)) return endpoint.rows.find(row => row.id === s.endpointModel)?.context ?? null;
    if (s.accessMode === "openrouter") return modelInfo(s.routerModel)?.context ?? null;
    if (s.accessMode === "chatgpt") return planModelInfo(s.chatgptModel)?.context ?? null;
    return null;
}

export { WINDOW_SHARE } from "./folding.js";

/** The size past which a conversation folds: the setting, kept within
 *  the model's window when its service says how large that is; 0,
 *  folding off, stays 0. @param {Settings} s */
export function foldBudgetOf(s) {
    if (s.foldBudget <= 0) return 0;
    return folding(s.foldBudget, null, contextOf(s)).effective;
}

