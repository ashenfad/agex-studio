/**
 * What models a provider has, from its own API, for the pickers: a Hub
 * asks with its keys (`headless/providers/catalog.mjs`), local Studio with
 * the person's. The lists differ in what they say. OpenRouter gives prices,
 * context and tools, Anthropic names and context, and OpenAI only ids.
 */

import { anthropicBaseUrl } from "./affinity.js";
import { readModel, searchModels } from "./openrouter-models.js";

/**
 * A model in a list: null for what its provider doesn't say.
 *
 * @typedef {object} CatalogModel
 * @property {string} id
 * @property {string} name
 * @property {number | null} context  its context window, in tokens
 * @property {number | null} input    dollars per million input tokens
 * @property {number | null} output   dollars per million output tokens
 * @property {boolean | null} images  it takes images
 * @property {boolean | null} tools   it calls tools, which an agent needs
 */

/** @typedef {{ shape: "openrouter" | "openai" | "compatible" | "anthropic", url: string, headers?: Record<string, string> }} ModelList */

/**
 * Whose model it is, and where to choose another: a Hub's session
 * (`hub/session-model.svelte.js`) or this device
 * (`local-model.svelte.js`). A model is named `provider:id`.
 *
 * @typedef {object} ModelSource
 * @property {readonly { id: string, label: string, models: readonly string[] }[]} providers  `models`: those suggested
 * @property {object | null} [planSource]  the connection offering account-specific ChatGPT discovery
 * @property {string} current  the one in use, or empty
 * @property {string} defaultModel  the configured default, or empty
 * @property {boolean | undefined} inherited  absent on older Hubs
 * @property {boolean} available  whether it can be used
 * @property {string} why  why it can't change now, or empty
 * @property {string} note  what a change applies to
 * @property {ReturnType<typeof import("./folding.js").folding> | undefined} folding
 * @property {string} defaultLabel
 * @property {(budget: number | null) => Promise<void>} chooseFold
 * @property {() => Promise<void>} refresh
 * @property {(provider: string) => Promise<CatalogModel[]>} list
 * @property {(spec: string | null) => Promise<void>} choose
 */

/** A model known by its id alone. @param {string} id @returns {CatalogModel} */
export const bare = (id) => ({ id, name: id, context: null, input: null, output: null, images: null, tools: null });

/** @param {unknown} value */
const size = (value) => (typeof value === "number" && value > 0 ? value : null);

/** Chat models among what OpenAI lists, which says nothing but ids. */
const CHATS = /^(gpt-|o\d|chatgpt-)/;
const NO_CHAT = /image|audio|transcribe|translate|tts|realtime|live|embedding|moderation|search|deep-research|codex|instruct/;
/** A server's models that can't chat. */
const NO_MODEL = /embed|rerank|whisper|tts|moderation/i;
/** A dated copy of a model listed without its date. */
const DATED = /-\d{4}-\d\d-\d\d$/;

/** @type {Record<ModelList["shape"], (row: any, ids: Set<unknown>) => CatalogModel | null>} */
const READ = {
    openrouter: readModel,
    openai: ({ id }, ids) => (CHATS.test(id) && !NO_CHAT.test(id) && !(DATED.test(id) && ids.has(id.replace(DATED, ""))) ? bare(id) : null),
    compatible: ({ id, name, context_length, max_model_len }) => (NO_MODEL.test(id) ? null
        : { ...bare(id), ...(typeof name === "string" && name && { name }), context: size(context_length) ?? size(max_model_len) }),
    anthropic: ({ id, display_name, max_input_tokens, capabilities }) => ({
        ...bare(id), ...(typeof display_name === "string" && display_name && { name: display_name }), context: size(max_input_tokens),
        images: typeof capabilities?.image_input?.supported === "boolean" ? capabilities.image_input.supported : null, tools: true,
    }),
};

/**
 * Ask a provider for its models. An error names the status alone, never
 * what the provider said, which may hold a key.
 *
 * @param {ModelList} list @param {typeof fetch} fetchImpl @param {AbortSignal} [signal]
 * @returns {Promise<CatalogModel[]>}
 */
export async function listModels({ shape, url, headers = {} }, fetchImpl, signal) {
    let response;
    try {
        response = await fetchImpl(url, { headers, ...(signal && { signal }) });
    } catch {
        throw new Error("no answer");
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json().catch(() => null);
    /** @type {any[]} */
    const rows = (Array.isArray(body?.data) ? body.data : []).filter((/** @type {any} */ row) => typeof row?.id === "string" && row.id);
    // OpenAI's come in no order.
    if (shape === "openai") rows.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
    const ids = new Set(rows.map(({ id }) => id));
    return rows.map((row) => READ[shape](row, ids)).filter((model) => model !== null);
}

export const ROUTER_LIST = /** @type {const} */ ({ shape: "openrouter", url: "https://openrouter.ai/api/v1/models" });

/** Anthropic's list, or one shaped like it. @param {string} base  ending in /v1 @param {Record<string, string>} headers @returns {ModelList} */
export const anthropicList = (base, headers) => ({
    shape: "anthropic", url: base + "/models?limit=1000", headers: { "anthropic-version": "2026-10-21", ...headers },
});

/**
 * A provider's models that match `query`: with none, `first` (the one in
 * use, say), those `suggested`, then the rest as listed. A word naming the
 * provider matches all of its.
 *
 * @param {{ label: string, models: readonly string[] }} provider  `models`: suggested ids
 * @param {readonly CatalogModel[]} listed @param {string} query @param {string} [first]
 */
export function matching({ label, models }, listed, query, first = "") {
    const known = new Map(listed.map((model) => [model.id, model]));
    const ahead = [...new Set([...(first ? [first] : []), ...models])];
    const named = label.toLowerCase().split(/\W+/);
    const words = query.split(/\s+/).filter((word) => !named.includes(word.toLowerCase())).join(" ");
    return searchModels([
        ...ahead.map((id) => known.get(id) ?? bare(id)),
        ...listed.filter(({ id }) => !ahead.includes(id)),
    ], words, { limit: Infinity });
}

/** What the person's own endpoint lists, asked as its requests go.
 *  @param {Pick<import("./settings.js").Settings, "wire" | "baseUrl" | "endpointKey">} settings @returns {ModelList} */
export function endpointList({ wire, baseUrl, endpointKey }) {
    const key = endpointKey.trim();
    if (wire === "anthropic") return anthropicList(anthropicBaseUrl(baseUrl), { "anthropic-dangerous-direct-browser-access": "true", ...(key && { "x-api-key": key }) });
    const url = baseUrl.trim().replace(/\/+$/, "");
    return { shape: url === "https://api.openai.com/v1" ? "openai" : "compatible", url: url + "/models", ...(key && { headers: { authorization: "Bearer " + key } }) };
}
