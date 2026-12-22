/**
 * Settings: the model the studio talks to, and how, persisted to
 * localStorage on this device (each key never leaves it except to the
 * service it is for).
 */

import { readLocalJson, writeLocalJson } from "./local.js";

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
 * @property {string} syncRepo — the GitHub repo sessions sync through
 *     (`owner/name`); empty when sync is off.
 * @property {string} syncToken — a token for that repo (fine-grained,
 *     Contents read and write).
 * @property {string} syncApi — the GitHub API's root URL sync uses;
 *     empty for GitHub's own. For testing against a stand-in (kvgit's
 *     fake GitHub, `pnpm -F @agex-ts/kvgit fake-github` in agex-ts);
 *     the settings dialog has no field for it.
 * @property {string} publishToken — a token that can write gists, to
 *     publish sessions; the sync token is tried when empty.
 * @property {boolean} notifyOnFinish — a desktop notification when a
 *     turn ends while the person isn't looking (see `notify.js`).
 * @property {boolean} personaCalls — calls with a live persona offered
 *     in the header. Off, the studio asks no call service anything (nor
 *     the minter: Chrome asks the person before a public page reaches
 *     their machine, and nobody without a minter should be asked).
 * @property {string} callService — the service calls are made on, by id
 *     (`call-services.js`).
 * @property {string} helperUrl — the local helper (`pnpm helper`, minter/)
 *     on this machine: it mints Nuance Live's and Phonic's session
 *     tokens, holding their keys so the page never does, and carries a
 *     ChatGPT plan's sign-in and model requests. One URL for all.
 * @property {string} callSetup — Nuance Live's: the minter's setup calls
 *     are minted for.
 * @property {number} callHoldMinutes — how long a call may wait on hold,
 *     all quiet, before it ends: work in its session (a hand-off open, a
 *     turn running, a delegate working) keeps it, and the quiet counts
 *     from when the work ended.
 * @property {boolean} callVoiceApprovals — on a call, the agent's request
 *     for sites can be answered out loud ("allow github"), as well as on
 *     its card. Keys, browser steps to confirm and handoffs stay on screen.
 * @property {string} openaiKey — OpenAI GPT-Live's: the person's own
 *     OpenAI key, kept in this browser as the OpenRouter key is; the page
 *     starts each call with it, and the call never carries it.
 * @property {string} liveOverride — OpenAI GPT-Live's: a model to use in
 *     place of the studio's choice (`LIVE_MODEL`); blank for that.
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
    foldBudget: 150000,
    mediaRuns: 20,
    retentionHours: 24,
    vision: true,
    syncRepo: "",
    syncToken: "",
    syncApi: "",
    publishToken: "",
    notifyOnFinish: false,
    personaCalls: false,
    callService: "nuance",
    helperUrl: "http://127.0.0.1:8791",
    callSetup: "builder",
    callHoldMinutes: 15,
    callVoiceApprovals: false,
    openaiKey: "",
    liveOverride: "",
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
    return kept ? migrate({ ...DEFAULTS, ...kept }) : { ...DEFAULTS };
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
 * - `liveModel`: a GPT-Live model other than the one every browser saved
 *   as the default then, to `liveOverride`.
 *
 * @param {Settings & { apiKey?: unknown, model?: unknown, minterUrl?: unknown, liveModel?: unknown }} s
 * @returns {Settings}
 */
export function migrate(s) {
    const { apiKey, model, minterUrl, liveModel, ...rest } = s;
    /** @type {Settings} */
    let out = rest;
    // the minter's URL, from before it was the helper's for the ChatGPT plan too
    if (typeof minterUrl === "string" && minterUrl.trim() !== "" && rest.helperUrl === DEFAULTS.helperUrl) out = { ...out, helperUrl: minterUrl };
    if (typeof liveModel === "string" && liveModel.trim() !== "gpt-live-1.1" && rest.liveOverride === "") out = { ...out, liveOverride: liveModel.trim() };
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
export function getSettings() {
    return settings;
}

/** Whether the settings can reach a model.
 *  @param {Settings} s */
export function isConfigured(s) {
    if (s.accessMode === "scripted") return true;
    if (s.accessMode === "custom") return s.endpointModel.trim() !== "" && s.baseUrl.trim() !== "";
    if (s.accessMode === "chatgpt") return s.chatgptModel.trim() !== "";
    return s.routerModel.trim() !== "" && s.routerKey.trim() !== "";
}
