import { DEFAULT_FOLD_BUDGET, isFoldBudget } from "./folding.js";
/**
 * Settings: the model the studio talks to, and how, persisted to
 * localStorage on this device (each key never leaves it except to the
 * service it is for).
 */

import { readLocal, readLocalJson, writeLocalJson } from "./local.js";

export const STORAGE_KEY = "agex-studio-settings";

/**
 * How OpenRouter picks among the providers serving one model.
 *
 * @typedef {Object} RouterRoute
 * @property {string | null} provider — the endpoint asked first, by its
 *     routing tag (`google-vertex/global`, `deepinfra/turbo`); null
 *     leaves the choice to OpenRouter.
 * @property {boolean} only — with a provider: that one or none, the
 *     request failing rather than falling back to another.
 * @property {"price" | "throughput" | "latency" | null} sort — with no
 *     provider: the endpoints tried cheapest, fastest or quickest to
 *     answer first; null keeps OpenRouter's own balance.
 */

/**
 * @typedef {Object} Settings
 * @property {string} routerKey — an OpenRouter key: the model's, on
 *     OpenRouter; and `web` and `media`'s whatever the model, which run
 *     on OpenRouter.
 * @property {string} endpointKey — a custom endpoint's own key, if it
 *     needs one; it goes only to that endpoint.
 * @property {"openrouter" | "custom" | "chatgpt" | "scripted"} accessMode — which
 *     service: OpenRouter, an endpoint of the user's own (`baseUrl`, in
 *     the `wire` shape: a direct provider, a local Meridian, a
 *     self-hosted proxy), the person's ChatGPT plan through the local
 *     ChatGPT helper (a spike: `chatgpt-plan.js`), or, in dev builds
 *     only, a scripted model.
 * @property {string} routerModel — the model on OpenRouter
 *     (`google/gemini-3.8-flash`), picked from its catalog or typed.
 * @property {string} endpointModel — the model a custom endpoint is
 *     asked for, by its own name.
 * @property {string} chatgptModel — on a ChatGPT plan, the model, by the
 *     slug the plan's model list gives (`gpt-6.1-sol`).
 * @property {Record<string, RouterRoute>} routerRouting — the route on
 *     OpenRouter for each model it's set for, by model id (each model
 *     has its own providers); a model without one is left to OpenRouter.
 * @property {boolean} routerDenyTraining — on OpenRouter, only providers
 *     that don't store prompts or train on them (`data_collection:
 *     "deny"`), whatever the model.
 * @property {boolean} routerZdr — on OpenRouter, only endpoints with a
 *     zero data retention policy (`zdr`), whatever the model.
 * @property {"anthropic" | "openai"} wire — a custom endpoint's shape.
 * @property {string} baseUrl — a custom endpoint's URL.
 * @property {"off" | "low" | "medium" | "high"} thinking — how hard the
 *     model thinks per turn, which each provider maps for its model.
 * @property {number} foldBudget — the request size, in tokens, past
 *     which earlier turns are folded into a summary; 0 never folds.
 * @property {number} mediaRuns — how many of each session's latest
 *     turns keep their full images, for an undo (images kept by
 *     reference; see `media-sweep.js`).
 * @property {number} retentionHours — how long, in hours, a delegate's
 *     session left idle, or a call's change the session couldn't take,
 *     is kept before it is deleted (see `retention.js`); 0 keeps them.
 * @property {boolean} vision — whether a custom endpoint's model takes
 *     images: a screenshot `test_app` takes, or an image `view_image`
 *     reads, is sent to it only then. On OpenRouter its catalog says,
 *     and this stands only for a model it doesn't list.
 * @property {string} publishToken — a token that can write gists, to
 *     publish sessions.
 * @property {boolean} notifyOnFinish — a desktop notification when a
 *     turn ends while the person isn't looking (see `notify.js`).
 * @property {string} callService — the service calls are made on, by id
 *     (`call-services.js`).
 * @property {string} helperUrl — the local helper (`pnpm helper`, minter/)
 *     on this machine: it mints Nuance Live's and Phonic's session
 *     tokens, holding their keys so the page never does, and carries a
 *     ChatGPT plan's sign-in and model requests. One URL for all.
 * @property {string} callSetup — Nuance Live's: the minter's setup calls
 *     are minted for.
 * @property {boolean} callVoiceApprovals — on a call, the agent's request
 *     for sites can be answered out loud ("allow github"), as well as on
 *     its card. Keys, browser steps to confirm and handoffs stay on screen.
 * @property {string} openaiKey — OpenAI GPT-Live's: the person's own
 *     OpenAI key, kept in this browser as the OpenRouter key is; the page
 *     starts each call with it, and the call never carries it.
 * @property {string} liveVoice — OpenAI GPT-Live's: the persona's voice.
 * @property {string} phonicVoice — Phonic's: the persona's voice (its
 *     key is the helper's, `PHONIC_API_KEY`).
 */

/** @type {Settings} */
export const DEFAULTS = {
    routerKey: "",
    endpointKey: "",
    accessMode: "openrouter",
    routerModel: "google/gemini-3.8-flash",
    endpointModel: "",
    chatgptModel: "",
    routerRouting: {},
    routerDenyTraining: false,
    routerZdr: false,
    wire: "anthropic",
    baseUrl: "",
    thinking: "medium",
    foldBudget: DEFAULT_FOLD_BUDGET,
    mediaRuns: 20,
    retentionHours: 24,
    vision: true,
    publishToken: "",
    notifyOnFinish: false,
    callService: "nuance",
    helperUrl: "http://127.0.0.1:8791",
    callSetup: "builder",
    callVoiceApprovals: false,
    openaiKey: "",
    liveVoice: "marin",
    phonicVoice: "sabrina",
};

/** @type {((s: Settings) => void)[]} */
let subscribers = [];

/** @type {Settings} */
let settings = load();

/** @returns {Settings} */
function load() {
    // with nothing kept, or nothing readable, the defaults
    const kept = readLocalJson(STORAGE_KEY);
    if (!kept) return { ...DEFAULTS };
    const loaded = migrate({ ...DEFAULTS, ...kept });
    // nothing uses GitHub sync's token now: not kept in the browser either
    if ("syncToken" in kept) writeLocalJson(STORAGE_KEY, loaded);
    return loaded;
}

/**
 * Settings an earlier studio saved, in today's fields: one key and one
 * model for every service as each service's own, and the minter's URL
 * as the helper's.
 *
 * - `apiKey`: an OpenRouter key goes to `routerKey` (on OpenRouter, or
 *   one that looks like OpenRouter's left behind on a custom endpoint,
 *   which is never sent to that endpoint again); a custom endpoint's
 *   own, to `endpointKey`.
 * - `model`: to the model of the service it was saved with.
 * - `minterUrl`: the helper's URL (`helperUrl`), for calls and the
 *   ChatGPT plan alike.
 * - `syncRepo`, `syncToken`, `syncApi`: GitHub sync's, gone with it.
 *
 * @param {Settings & { apiKey?: unknown, model?: unknown, minterUrl?: unknown, syncRepo?: unknown, syncToken?: unknown, syncApi?: unknown }} s
 * @returns {Settings}
 */
export function migrate(s) {
    const { apiKey, model, minterUrl, syncRepo: _repo, syncToken: _token, syncApi: _api, ...rest } = s;
    /** @type {Settings} */
    let out = rest;
    // the minter's URL, from before it was the helper's for the ChatGPT plan too
    if (typeof minterUrl === "string" && minterUrl.trim() !== "" && rest.helperUrl === DEFAULTS.helperUrl) out = { ...out, helperUrl: minterUrl };
    // a saved model, even a blank one the person cleared, overrides the default
    if (typeof model === "string") {
        if (rest.accessMode === "custom") out = { ...out, endpointModel: rest.endpointModel || model };
        else out = { ...out, routerModel: model };
    }
    if (typeof apiKey !== "string" || apiKey.trim() === "") return out;
    const forRouter = rest.accessMode === "openrouter" || apiKey.trim().startsWith("sk-or-");
    if (forRouter) return { ...out, routerKey: out.routerKey || apiKey };
    return { ...out, endpointKey: out.endpointKey || apiKey };
}

/** Settings as a Svelte store. */
export const settingsStore = {
    /** @param {(s: Settings) => void} fn */
    subscribe(fn) {
        subscribers.push(fn);
        fn(settings);
        return () => {
            subscribers = subscribers.filter((s) => s !== fn);
        };
    },
};

/** @param {Partial<Settings>} patch */
export function updateSettings(patch) {
    settings = { ...settings, ...patch };
    writeLocalJson(STORAGE_KEY, settings);
    for (const fn of subscribers) fn(settings);
}

/** The settings read again from storage, as another page of this
 *  origin may have saved them (a `storage` event says when). */
export function reloadSettings() {
    settings = load();
    for (const fn of subscribers) fn(settings);
}

/** The settings now: a snapshot, replaced (never changed) by updates.
 *  @returns {Settings} */
export function getSettings(name = "") {
    return name ? sessionSettings(name, settings) : settings;
}

// Keep pins out of session content, exports and the global settings write.
// Each top-level session has its own key so tabs editing different sessions
// cannot overwrite one another. Delegates share the parent's choice.
export const MODEL_KEY = "agex-studio-model:";
export const FOLD_KEY = "agex-studio-fold:";
const fields = /** @type {const} */ ({ openrouter: "routerModel", custom: "endpointModel", chatgpt: "chatgptModel" });

/** @param {string} name */
export function pinnedModel(name) {
    return name ? readLocal(MODEL_KEY + name.split(".")[0]) : null;
}

/** @param {string} name */
export function pinnedFold(name) {
    const raw = name ? readLocal(FOLD_KEY + name.split(".")[0]) : null;
    return raw !== null && isFoldBudget(Number(raw)) ? Number(raw) : null;
}

/** @param {string} name @param {number | null} budget */
export function setPinnedFold(name, budget) {
    if (budget !== null && !isFoldBudget(budget)) throw new Error("Invalid auto-fold threshold");
    savePin(name, FOLD_KEY, budget === null ? null : String(budget));
}

/** @param {string} name @param {Settings} base @returns {Settings} */
export function sessionSettings(name, base) {
    const budget = pinnedFold(name);
    if (budget !== null) base = { ...base, foldBudget: budget };
    const spec = pinnedModel(name);
    if (spec === null || base.accessMode === "scripted") return base;
    const at = spec.indexOf(":");
    const mode = /** @type {keyof typeof fields} */ (spec.slice(0, at));
    if (at < 1 || !Object.hasOwn(fields, mode) || !spec.slice(at + 1).trim()) throw new Error("Invalid session model");
    return { ...base, accessMode: mode, [fields[mode]]: spec.slice(at + 1) };
}

/** @param {string} name @param {string | null} spec */
export function setPinnedModel(name, spec) {
    savePin(name, MODEL_KEY, spec);
}

/** @param {string} name @param {string} prefix @param {string | null} spec */
function savePin(name, prefix, spec) {
    if (!name || name.includes(".")) throw new Error("Choose a top-level session");
    const key = prefix + name;
    if (spec === null) localStorage.removeItem(key);
    else localStorage.setItem(key, spec);
    // Signal a new snapshot to readers of the effective model.
    settings = { ...settings };
    for (const fn of subscribers) fn(settings);
}

/** Whether the settings can reach a model.
 *  @param {Settings} s */
export function isConfigured(s) {
    if (s.accessMode === "scripted") return true;
    if (s.accessMode === "custom") return s.endpointModel.trim() !== "" && s.baseUrl.trim() !== "";
    if (s.accessMode === "chatgpt") return s.chatgptModel.trim() !== "";
    return s.routerModel.trim() !== "" && s.routerKey.trim() !== "";
}
