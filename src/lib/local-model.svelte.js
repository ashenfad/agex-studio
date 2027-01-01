import { fromStore } from "svelte/store";
import { folding } from "./folding.js";
import { loadPlanModels, planCatalogStore } from "./chatgpt-plan.js";
import { helperKey } from "./helper-client.js";
import { isModelSpec } from "./hub/protocol.js";
import { contextOf, endpointCatalog, endpointModels, modelOf } from "./model.js";
import { catalogStore, loadModels } from "./openrouter-models.js";
import { getSettings, isConfigured, settingsStore, pinnedFold, setPinnedFold, pinnedModel, setPinnedModel, sessionSettings } from "./settings.js";

/** @typedef {import("./model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {import("./model-catalog.js").ModelSource} ModelSource */
const plan = fromStore(planCatalogStore);
const router = fromStore(catalogStore);
const endpoint = fromStore(endpointCatalog);

/**
 * The model this local session runs on, among the services set up in
 * the settings.
 *
 * @implements {ModelSource}
 */
export class LocalModel {
    #settings = $state.raw(getSettings());
    /** @param {() => {name: string, busy: boolean, interrupted: boolean} | null} session */
    constructor(session) { this.session = session; }
    note = "For this session’s next turns and its scheduled work.";
    get why() {
        const session = this.session();
        if (!session || session.name.includes(".")) return "Choose the model in the parent session.";
        if (session.busy) return "The model can change once this turn ends.";
        return session.interrupted ? "Resume or abandon the interrupted turn first." : "";
    }
    get available() { return isConfigured(sessionSettings(this.session()?.name ?? "", this.#settings)); }
    get inherited() {
        void this.#settings;
        return pinnedModel(this.session()?.name ?? "") === null;
    }
    get defaultModel() {
        const s = this.#settings;
        return isConfigured(s) ? s.accessMode + ":" + modelOf(s) : "";
    }
    providers = $derived.by(() => {
        const { routerKey, baseUrl, helperUrl, chatgptModel, accessMode } = this.#settings;
        return [
            { id: "openrouter", label: "OpenRouter", models: [], on: routerKey.trim() !== "" },
            { id: "custom", label: "My endpoint", models: [], on: baseUrl.trim() !== "" },
            { id: "chatgpt", label: "ChatGPT plan", models: [], on: (accessMode === "chatgpt" || chatgptModel !== "") && helperKey(helperUrl) !== null },
        ].filter(({ on }) => on);
    });

    get current() {
        void this.#settings;
        return pinnedModel(this.session()?.name ?? "") ?? this.defaultModel;
    }

    defaultLabel = "device default";
    get folding() {
        void [plan.current, router.current, endpoint.current];
        const name = this.session()?.name ?? "";
        return folding(this.#settings.foldBudget, pinnedFold(name), contextOf(sessionSettings(name, this.#settings)));
    }

    /** @param {number | null} budget */
    async chooseFold(budget) {
        const session = this.session();
        if (!session || this.why) throw new Error(this.why);
        setPinnedFold(session.name, budget);
    }

    async refresh() {}

    /** @param {string} provider @returns {Promise<CatalogModel[]>} */
    async list(provider) {
        const settings = getSettings();
        if (provider === "openrouter") return loadModels();
        if (provider === "custom") return endpointModels(settings);
        return (await loadPlanModels(settings.helperUrl)).map(({ slug, ...facts }) => ({ input: null, output: null, tools: true, ...facts, id: slug }));
    }

    /** @param {string | null} spec */
    async choose(spec) {
        const session = this.session();
        if (!session || this.why) throw new Error(this.why);
        if (spec !== null && (!isModelSpec(spec) || !this.providers.some(p => spec.startsWith(p.id + ":")))) {
            throw new Error("Model unavailable on this device.");
        }
        setPinnedModel(session.name, spec);
    }

    /** Keep up with the settings. Call from a component. */
    follow() {
        $effect(() => settingsStore.subscribe((settings) => (this.#settings = settings)));
    }
}
