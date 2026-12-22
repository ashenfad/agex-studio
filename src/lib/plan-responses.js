import { createOpenAI } from "@ai-sdk/openai";

/**
 * Both Studio and the Hub send Responses through the plan handler.
 * Disable storage at the SDK boundary so reasoning is replayed in full.
 * @param {string} modelId @param {string} baseURL @param {typeof fetch} transport @param {string} [name]
 */
export function planResponses(modelId, baseURL, transport, name) {
    const model = createOpenAI({ name, apiKey: "chatgpt-helper", baseURL, fetch: transport }).responses(modelId);
    const unstored = (/** @type {any} */ options) => ({
        ...options,
        providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.openai, store: false } },
    });
    const wrapped = Object.create(model);
    wrapped.doStream = (/** @type {any} */ options) => model.doStream(unstored(options));
    wrapped.doGenerate = (/** @type {any} */ options) => model.doGenerate(unstored(options));
    return wrapped;
}
