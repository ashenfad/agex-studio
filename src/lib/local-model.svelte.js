import { loadPlanModels } from "./chatgpt-plan.js";
import { helperKey } from "./helper-client.js";
import { modelOf } from "./model.js";
import { endpointList, listModels } from "./model-catalog.js";
import { loadModels } from "./openrouter-models.js";
import { getSettings, isConfigured, settingsStore, updateSettings } from "./settings.js";

/** @typedef {import("./model-catalog.js").CatalogModel} CatalogModel */
/** @typedef {import("./model-catalog.js").ModelSource} ModelSource */
/** @typedef {import("./settings.js").Settings} Settings */

/** Which setting holds each service's model.
 *  @type {Record<string, "routerModel" | "endpointModel" | "chatgptModel">} */
const FIELDS = { openrouter: "routerModel", custom: "endpointModel", chatgpt: "chatgptModel" };

/** @param {Settings} settings */
export const endpointModels = (settings) => listModels(endpointList(settings), (url, init) => fetch(url, { ...init, credentials: "omit" }));

/**
 * The model this device's sessions run on, among the services set up in
 * the settings.
 *
 * @implements {ModelSource}
 */
export class LocalModel {
    #settings = $state.raw(getSettings());
    note = "For every session on this device.";
    why = "";
    available = true;
    providers = $derived.by(() => {
        const { routerKey, baseUrl, helperUrl, chatgptModel, accessMode } = this.#settings;
        return [
            { id: "openrouter", label: "OpenRouter", models: [], on: routerKey.trim() !== "" },
            { id: "custom", label: "My endpoint", models: [], on: baseUrl.trim() !== "" },
            { id: "chatgpt", label: "ChatGPT plan", models: [], on: (accessMode === "chatgpt" || chatgptModel !== "") && helperKey(helperUrl) !== null },
        ].filter(({ on }) => on);
    });

    get current() {
        const settings = this.#settings;
        return isConfigured(settings) && FIELDS[settings.accessMode] ? settings.accessMode + ":" + modelOf(settings) : "";
    }

    async refresh() {}

    /** @param {string} provider @returns {Promise<CatalogModel[]>} */
    async list(provider) {
        const settings = getSettings();
        if (provider === "openrouter") return loadModels();
        if (provider === "custom") return endpointModels(settings);
        return (await loadPlanModels(settings.helperUrl)).map(({ slug, ...facts }) => ({ input: null, output: null, tools: true, ...facts, id: slug }));
    }

    /** @param {string} spec */
    async choose(spec) {
        const at = spec.indexOf(":");
        const mode = /** @type {Settings["accessMode"]} */ (spec.slice(0, at));
        updateSettings({ accessMode: mode, [FIELDS[mode]]: spec.slice(at + 1) });
    }

    /** Keep up with the settings. Call from a component. */
    follow() {
        $effect(() => settingsStore.subscribe((settings) => (this.#settings = settings)));
    }
}
