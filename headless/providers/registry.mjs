import { DEFAULT_FOLD_BUDGET, MIN_FOLD_BUDGET, isFoldBudget } from "../../src/lib/folding.js";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { aiSdk, Policy, streamError, StreamError } from "agex-ts";
import { USAGE_URL } from "../../minter/chatgpt.js";
import { PLAN_OUTAGE } from "../../src/lib/hub/contract.js";
import { isModelSpec } from "../../src/lib/hub/protocol.js";
import { anthropicBaseUrl, conversationKey } from "../../src/lib/affinity.js";
import { fittingImages } from "../../src/lib/image-fit.js";
import { ROUTER_LIST, anthropicList, bare } from "../../src/lib/model-catalog.js";
import { unstoredResponses } from "../../src/lib/plan-responses.js";
import { createCatalog } from "./catalog.mjs";

/** The Hub's `.env`, as `readConfig` gives it. @typedef {Record<string, string | undefined>} Env */
/** @typedef {Parameters<typeof aiSdk>[0]} LanguageModel */
/** @typedef {import("../agent.mjs").Router} Router */
/** @typedef {NonNullable<Awaited<ReturnType<typeof import("./chatgpt.mjs").openChatGPT>>>} Plan */
/** @typedef {ReturnType<typeof createRegistry>} Registry */

const OPENAI = "https://api.openai.com/v1";
export const CHATGPT_SIGN_IN = "ChatGPT is enabled but unavailable. Stop the Hub, run chatgpt login and approve plan access";
/** @type {Record<string, string>} */
const labels = {
    openrouter: "OpenRouter",
    openai: "OpenAI",
    compatible: "OpenAI-compatible",
    anthropic: "Anthropic",
    meridian: "Meridian",
    chatgpt: "ChatGPT",
};

/** @param {Env} env @param {string} name */
function endpoint(env, name) {
    const value = env[name]?.trim();
    if (!value) return;
    const url = URL.parse(value);
    const local = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!url || url.username || url.password || /[?#]/.test(value) ||
        !(url.protocol === "https:" || (local && url.protocol === "http:"))) {
        throw new Error(`Expected an HTTPS or loopback HTTP ${name} without credentials, query or fragment`);
    }
    return url.href.replace(/\/+$/, "");
}

// Local Studio's default. The loop spends part of every request on tools
// and instructions, so a much smaller budget would fold on every step.
/** @param {string | undefined} value */
function foldPolicy(value) {
    const budget = value?.trim() ? Number(value) : DEFAULT_FOLD_BUDGET;
    if (budget === 0) return null;
    if (!isFoldBudget(budget)) {
        throw new Error(`Expected HUB_FOLD_BUDGET to be 0 or at least ${MIN_FOLD_BUDGET} tokens`);
    }
    return new Policy(budget);
}

// The SDK surfaces refusals as API errors or stream events. The helper's
// own admission checks use a short string code in the JSON response.
// Treat every field as private, including messages, parameters and URLs.
/** @param {any} raw @param {number | null} statusCode */
function chatGPTFailure(raw, statusCode) {
    const event = raw?.value ?? raw;
    let code = raw?.data?.error?.code ?? event?.response?.error?.code ?? event?.error?.code ?? event?.code;
    if (code == null && typeof raw?.responseBody === "string") {
        try {
            const body = JSON.parse(raw.responseBody);
            code = typeof body?.error === "string" ? body.error : body?.error?.code ?? body?.code;
        } catch {
            return;
        }
    }
    /** @param {string} message */
    const failure = (message, isRetryable = false) => new StreamError(message, { statusCode, isRetryable });
    /** An account-wide refusal should hold unattended turns until a
     * person gets a reply again. @param {string} type @param {string} message */
    const blocked = (type, message) => new StreamError(message, { statusCode, isRetryable: false, type });
    // A bare admission refusal has no specific code beyond its status.
    if (statusCode === 401 && (code == null || code === "plan_refused")) code = "sign_in_required";
    if (code === "plan_refused" && statusCode === 503) code = "subscription_sharing_usage_unavailable";
    switch (code) {
        case "sign_in_changed":
            return blocked("sign-in", "The Hub's ChatGPT sign-in changed. Check the account before sending again.");
        case "sign_in_required":
        case "subscription_sharing_invalid_user":
            return blocked("sign-in", "ChatGPT needs a new sign-in. Ask the Hub owner to stop the Hub, run chatgpt login and restart the Hub.");
        case "plan_not_enabled":
        case "chatpass_v2_scope_not_authorized":
        case "chatpass_v2_invalid_authorization_context":
            return blocked("permission", "ChatGPT plan access was denied. Ask the Hub owner to check the permissions granted to Studio.");
        case "subscription_sharing_user_not_eligible":
            return blocked("permission", "This ChatGPT account cannot share plan usage. Ask the Hub owner to check account eligibility.");
        case "subscription_sharing_usage_limit_exceeded":
            return blocked("limit", `ChatGPT usage limit reached. Ask the Hub owner to check ${USAGE_URL} or wait for the limit to reset.`);
        case "refresh_unavailable":
        case "subscription_sharing_user_unavailable":
        case "subscription_sharing_usage_unavailable":
            return failure(PLAN_OUTAGE, true);
        case "subscription_sharing_unsupported_capability":
        case "subscription_sharing_route_not_supported":
            return failure("The ChatGPT plan does not support this request. Change the request before trying again.");
        case "stream_interrupted":
        case "stream_incomplete":
            return failure("The ChatGPT response was interrupted. Check the conversation before sending again.");
    }
}

// API errors, early stream failures and errors after a delta carry
// different envelopes. Only fixed recovery hints may enter history.
/** @param {any} raw @param {number | null} statusCode */
function openAIFailure(raw, statusCode) {
    const event = raw?.data ?? raw?.value ?? raw;
    const error = event?.response?.error ?? event?.error ?? event;
    /** @param {string} message */
    const failure = message => new StreamError(message, { statusCode, isRetryable: false });
    switch (error?.code) {
        case "stream_interrupted":
            return failure("The OpenAI response was interrupted. Check the conversation before sending again.");
        case "context_length_exceeded":
            return failure("The request exceeds the OpenAI model's context window. Fold the conversation or choose a model with a larger window.");
        case "model_not_found":
            return failure("This model is unavailable to the Hub's OpenAI API key. Check model access or choose another model.");
        case "invalid_function_parameters":
            return failure("OpenAI rejected a tool definition. Choose another model or report the issue to the Hub owner.");
        case "unsupported_parameter":
        case "unsupported_value":
            return failure("OpenAI does not support a request setting for this model. Try another model that supports Responses and function calls.");
    }
    if (statusCode !== 400) return;
    if (error?.param === "reasoning" || error?.param === "reasoning.effort") {
        return failure("OpenAI rejected the reasoning settings. Try a different reasoning model.");
    }
    if (error?.param === "tools" || error?.param === "tool_choice") {
        return failure("OpenAI rejected the tool configuration. Try another model that supports function calls.");
    }
}

// agex-ts records errors in session history. Preserve its retry decision,
// never provider messages, response bodies, request details or causes.
/** @param {any} raw  whatever was thrown @param {LanguageModel} [model] */
export function safeProviderError(raw, model) {
    if (raw?.name === "AbortError") return new DOMException("Cancelled", "AbortError");
    const error = /** @type {Error & { statusCode?: number }} */ (streamError(raw));
    const status = error.statusCode;
    const statusCode = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
    if (model?.provider === "chatgpt.responses") {
        const known = chatGPTFailure(raw, statusCode);
        if (known) return known;
    }
    if (model?.provider === "openai.responses") {
        const known = openAIFailure(raw, statusCode);
        if (known) return known;
    }
    return new StreamError(statusCode ? `Provider request failed (HTTP ${statusCode})` : "Provider request failed", {
        statusCode, isRetryable: model ? aiSdk(model).transient(error) : null,
    });
}

/** @typedef {{ blocked: StreamError | null, lastSuccess: number | null }} PlanHealth */
/** @param {LanguageModel} model @param {PlanHealth} [health] @returns {LanguageModel} */
function protectedModel(model, health) {
    // A reply already in flight when access was denied cannot unpause it.
    const failure = (/** @type {unknown} */ raw) => {
        const error = safeProviderError(raw, model);
        if (health && error instanceof StreamError && error.type) health.blocked = error;
        return error;
    };
    const wrapped = Object.create(model);
    wrapped.doGenerate = async (/** @type {Parameters<LanguageModel["doGenerate"]>[0]} */ options) => {
        try {
            return await model.doGenerate(options);
        } catch (error) {
            throw failure(error);
        }
    };
    wrapped.doStream = async (/** @type {Parameters<LanguageModel["doStream"]>[0]} */ options) => {
        try {
            const prior = health?.blocked;
            const result = await model.doStream(options);
            const reader = result.stream.getReader();
            const stream = new ReadableStream({
                async pull(controller) {
                    try {
                        const { value, done } = await reader.read();
                        if (done) controller.close();
                        else if (value.type === "error") controller.enqueue({ type: "error", error: failure(value.error) });
                        else {
                            if (health && value.type === "finish" && value.finishReason.unified !== "error") {
                                health.lastSuccess = Date.now();
                                if (health.blocked === prior) health.blocked = null;
                            }
                            controller.enqueue(value);
                        }
                    } catch (error) {
                        controller.error(failure(error));
                    }
                },
                cancel: reason => reader.cancel(reason).catch(() => {}),
            });
            return { ...result, stream };
        } catch (error) {
            throw failure(error);
        }
    };
    return wrapped;
}

/** OpenRouter for the agent's own tools (`web`, `media`), on the Hub's key.
 *  A refusal keeps its status, never its body, as a model's does.
 *  @param {string | undefined} key @param {typeof fetch} send @returns {Router} */
function routerFor(key, send) {
    return {
        ready: key !== undefined,
        options: {
            reasons: false,
            account: () => ({ key: key ?? null, missing: "the Hub has no OpenRouter key; the person can set OPENROUTER_API_KEY in the Hub's .env and restart it" }),
            async fetchImpl(url, init) {
                const response = await send(url, init);
                return response.ok ? response : new Response(null, { status: response.status });
            },
        },
    };
}

/** The key for OpenAI itself. A custom OPENAI_BASE_URL owns OPENAI_API_KEY
 * exclusively, so then there's none. @param {Env} env */
export function openaiKey(env) {
    return (endpoint(env, "OPENAI_BASE_URL") ?? OPENAI) === OPENAI ? env.OPENAI_API_KEY?.trim() || undefined : undefined;
}

/** The Hub's private .env and optional signed-in ChatGPT adapter. Only
 * defaultModel, providers and what catalog lists are public. compaction supplies the default. Suggestions are not an allowlist.
 * `fitImage` makes an image one a model takes, before it's sent.
 * @param {Env} env @param {{ plan?: (Pick<Plan, "models" | "model"> & Partial<Pick<Plan, "list">>) | null, fetch?: typeof fetch, fitImage?: import("../chromium/index.js").Runner["fitImage"] }} [options] */
export function createRegistry(env, { plan, fetch = globalThis.fetch, fitImage } = {}) {
    /** @type {Map<string, (id: string, session?: string) => LanguageModel>} */
    const factories = new Map();
    /** Where each provider lists its models. @type {Map<string, import("../../src/lib/model-catalog.js").ModelList>} */
    const lists = new Map();
    // A redirect must never forward a bearer, x-api-key or conversation.
    /** @type {typeof fetch} */
    const send = (url, init) => fetch(url, { ...init, redirect: "error" });
    const key = (/** @type {string} */ name) => env[name]?.trim() || undefined;
    const openai = endpoint(env, "OPENAI_BASE_URL") ?? OPENAI;
    const compatible = endpoint(env, "COMPATIBLE_BASE_URL");
    const meridian = endpoint(env, "MERIDIAN_BASE_URL");
    const legacy = openai !== OPENAI;
    if (legacy && (compatible || key("COMPATIBLE_API_KEY"))) {
        throw new Error("Choose one custom endpoint with OPENAI_BASE_URL or COMPATIBLE_BASE_URL");
    }
    if (key("OPENROUTER_API_KEY")) {
        const router = createOpenRouter({
            apiKey: key("OPENROUTER_API_KEY"), fetch: send,
            headers: { "HTTP-Referer": "https://agex.studio", "X-Title": "agex studio" },
        });
        factories.set("openrouter", id => router(id));
        lists.set("openrouter", ROUTER_LIST);
    }
    // Even when another provider is the default. No inferred OpenAI credential.
    const openaiOwn = openaiKey(env);
    if (openaiOwn) {
        const direct = createOpenAI({ baseURL: OPENAI, apiKey: openaiOwn, fetch: send });
        factories.set("openai", id => unstoredResponses(direct.responses(id), "OpenAI"));
        lists.set("openai", { shape: "openai", url: OPENAI + "/models", headers: { authorization: "Bearer " + openaiOwn } });
    }
    if (legacy || compatible) {
        const baseURL = legacy ? openai : compatible;
        const apiKey = key(legacy ? "OPENAI_API_KEY" : "COMPATIBLE_API_KEY");
        const custom = createOpenAICompatible({ name: "compatible", baseURL, apiKey, fetch: send });
        factories.set("compatible", id => custom(id));
        lists.set("compatible", { shape: "compatible", url: baseURL + "/models", headers: apiKey && { authorization: "Bearer " + apiKey } });
    }
    if (key("ANTHROPIC_API_KEY")) {
        const anthropic = createAnthropic({
            baseURL: "https://api.anthropic.com/v1", apiKey: key("ANTHROPIC_API_KEY"), fetch: send,
        });
        factories.set("anthropic", id => anthropic(id));
        lists.set("anthropic", anthropicList("https://api.anthropic.com/v1", { "x-api-key": key("ANTHROPIC_API_KEY") }));
    }
    if (meridian) {
        const apiKey = key("MERIDIAN_API_KEY");
        lists.set("meridian", anthropicList(anthropicBaseUrl(meridian), apiKey && { "x-api-key": apiKey }));
        factories.set("meridian", (id, session) => createAnthropic({
            name: "meridian.messages", baseURL: anthropicBaseUrl(meridian),
            apiKey: apiKey ?? "none", // never read ambient ANTHROPIC_API_KEY
            fetch(url, init) {
                const affinity = conversationKey(session, init.body);
                const headers = new Headers(init.headers);
                if (!apiKey) headers.delete("x-api-key");
                if (affinity) headers.set("x-session-affinity", affinity);
                return send(url, { ...init, headers });
            },
        })(id));
    }
    if (env.CHATGPT_ENABLED === "true" && plan) {
        factories.set("chatgpt", (id, session) => plan.model(id, session));
    }

    /** Shared by this Hub's ChatGPT sessions only. @type {PlanHealth} */
    const health = { blocked: null, lastSuccess: null };
    const compaction = foldPolicy(env.HUB_FOLD_BUDGET);
    const supports = (/** @type {string} */ spec) => isModelSpec(spec) && factories.has(spec.split(":", 1)[0]);
    const configured = env.HUB_MODEL?.trim();
    if (!configured) throw new Error("Set HUB_MODEL in the Hub's .env or use --scripted");
    // Reserve known prefixes even when disabled. Other colons may be
    // part of the legacy model ID, e.g. llama3.2:3b.
    const qualified = configured.includes(":") && Object.hasOwn(labels, configured.split(":", 1)[0]);
    if (!qualified && !legacy && !factories.has("openai")) {
        throw new Error("Set OPENAI_API_KEY or a custom OPENAI_BASE_URL, or qualify HUB_MODEL with a provider");
    }
    const defaultModel = qualified ? configured : `${legacy ? "compatible" : "openai"}:${configured}`;
    if (defaultModel.startsWith("chatgpt:") && !factories.has("chatgpt")) {
        throw new Error(env.CHATGPT_ENABLED === "true" ? CHATGPT_SIGN_IN
            : "ChatGPT is unavailable. Set CHATGPT_ENABLED=true in the Hub's .env and sign in with chatgpt login");
    }
    if (!supports(defaultModel)) throw new Error("Invalid HUB_MODEL or unavailable provider");

    const providers = Array.from(factories.keys(), id => ({ id, label: labels[id], models: /** @type {string[]} */ ([]) }));
    const secrets = Object.entries(env).filter(([name, value]) => name.endsWith("_API_KEY") && value)
        .map(([, value]) => value.trim()).filter(Boolean);
    /** @param {string} spec @param {boolean} [include] */
    function suggest(spec, include = true) {
        const [id, ...rest] = spec.split(":");
        const slug = rest.join(":");
        if (!isModelSpec(spec) || !Object.hasOwn(labels, id) ||
            secrets.some(secret => slug === secret || (secret.length >= 8 && slug.includes(secret)))) {
            throw new Error("Invalid model suggestion in Hub configuration");
        }
        if (!include) return;
        const provider = providers.find(p => p.id === id);
        if (!provider || provider.models.includes(slug)) return;
        if (provider.models.length >= 64) throw new Error("Too many model suggestions");
        provider.models.push(slug);
    }
    // For a live plan only HUB_MODELS are permanent suggestions. Validate
    // the default and login cache too, but let the catalog replace them.
    suggest(defaultModel, !plan?.list || !defaultModel.startsWith("chatgpt:"));
    for (const entry of env.HUB_MODELS?.split(",") ?? []) {
        if (entry.trim()) suggest(entry.trim());
    }
    if (factories.has("chatgpt")) {
        const chatgpt = providers.find(p => p.id === "chatgpt");
        for (const id of plan.models) {
            if (!plan.list && chatgpt.models.length >= 64) break;
            suggest(`chatgpt:${id}`, !plan.list);
        }
    }

    /** @param {string} spec @param {string} [session] */
    function model(spec, session) {
        if (!supports(spec)) throw new Error("Invalid model or unavailable provider");
        const [provider, ...rest] = spec.split(":");
        try {
            const model = factories.get(provider)(rest.join(":"), session);
            return protectedModel(fitImage ? fittingImages(model, { fit: fitImage }) : model, provider === "chatgpt" ? health : undefined);
        } catch (error) {
            throw safeProviderError(error);
        }
    }
    const ordinary = createCatalog(lists, { fetch: send });
    // The directory lock gives this registry a single account lifetime.
    // Never write the catalog back over credentials rotated by a turn.
    let lastList = factories.has("chatgpt") ? plan.models.map(bare) : [];
    let stale = false;
    /** @type {Promise<import("../../src/lib/model-catalog.js").CatalogModel[]> | null} */
    let listing = null;
    async function refreshPlan() {
        try {
            const rows = await plan.list();
            lastList = rows.filter(row => !secrets.some(key => [row.id, row.name].some(value =>
                value === key || (key.length >= 8 && value.includes(key)))));
            stale = false;
        } catch (error) {
            stale = true;
            const status = error?.status;
            const refusal = chatGPTFailure({ code: error?.code }, status ?? null)
                ?? (status === 401 || status === 403 ? new StreamError("ChatGPT access denied", {
                    type: status === 401 ? "sign-in" : "permission", isRetryable: false,
                }) : null);
            if (refusal?.type) health.blocked = refusal;
            if (refusal?.type === "sign-in" || refusal?.type === "permission") lastList = [];
            if (!lastList.length) throw new Error("Model list unavailable");
        }
        return lastList;
    }
    /** @param {string} id */
    function listCatalog(id) {
        if (id !== "chatgpt" || !factories.has(id) || !plan?.list) return ordinary(id);
        return listing ??= refreshPlan().finally(() => { listing = null; });
    }
    // Only the Hub's own catalog can limit a session's folding policy.
    // Warm it before the first turn even when nobody has opened a picker.
    /** @type {Map<string, Map<string, number>>} */
    const windows = new Map();
    /** @type {Map<string, number>} */
    const nextLookup = new Map();
    /** @param {string} id */
    async function catalog(id) {
        const rows = await listCatalog(id);
        const sizes = new Map();
        for (const row of rows) {
            if (Number.isSafeInteger(row.context) && row.context > 0) sizes.set(row.id, row.context);
        }
        windows.set(id, sizes);
        nextLookup.set(id, Date.now() + 24 * 60 * 60 * 1000);
        return rows;
    }
    /** @param {string} spec */
    function contextOf(spec) {
        const [id, ...rest] = spec.split(":");
        return windows.get(id)?.get(rest.join(":")) ?? null;
    }
    /** @param {string} spec */
    async function prepareWindow(spec) {
        const id = spec.split(":")[0];
        if (id === "openai" || !supports(spec) || Date.now() < (nextLookup.get(id) ?? 0)) return;
        let timer;
        try {
            await Promise.race([
                catalog(id).catch(() => nextLookup.set(id, Date.now() + 60_000)),
                new Promise(resolve => { timer = setTimeout(resolve, 2000); }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }
    /** @returns {import("../../src/lib/hub/contract.js").PlanStatus} */
    function chatgptStatus() {
        const reason = health.blocked?.type;
        const state = env.CHATGPT_ENABLED !== "true" ? "disabled" : !plan ? "sign-in"
            : reason === "sign-in" || reason === "permission" || reason === "limit" ? reason
            : stale ? "unavailable" : "ready";
        return { state, lastSuccess: health.lastSuccess };
    }
    const canWake = (/** @type {string} */ spec) => !spec.startsWith("chatgpt:") || !health.blocked;
    return { defaultModel, providers, catalog, contextOf, prepareWindow, chatgptStatus, canWake, compaction, supports, model, router: routerFor(key("OPENROUTER_API_KEY"), send) };
}
