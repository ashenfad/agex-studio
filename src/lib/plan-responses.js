import { createOpenAI } from "@ai-sdk/openai";

/**
 * Both Studio and the Hub send Responses through the plan handler.
 * @param {string} modelId @param {string} baseURL @param {typeof fetch} transport @param {string} [name]
 */
export function planResponses(modelId, baseURL, transport, name) {
    const model = createOpenAI({ name, apiKey: "chatgpt-helper", baseURL, fetch: transport }).responses(modelId);
    return unstoredResponses(model, "ChatGPT");
}

/**
 * Disable storage at the SDK boundary so reasoning is replayed in full.
 * @param {ReturnType<ReturnType<typeof createOpenAI>["responses"]>} model
 * @param {"ChatGPT" | "OpenAI"} label
 */
export function unstoredResponses(model, label) {
    const unstored = (/** @type {any} */ options) => ({
        ...options,
        providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.openai, store: false } },
    });
    const wrapped = Object.create(model);
    wrapped.doStream = async (/** @type {any} */ options) => {
        // The SDK flushes a finish even on a clean EOF without a final
        // Responses event. Its initial reason then survives unchanged.
        // Don't let an incomplete reply commit (or run its tools).
        const interrupted = () => Object.assign(new Error(`The ${label} response was interrupted. Check the conversation before sending again.`), {
            code: "stream_interrupted", isRetryable: false,
        });
        let result;
        try {
            result = await model.doStream(unstored(options));
        } catch (error) {
            // A failure reading the first event can arrive as an SDK
            // request error with the successful transport status.
            if (error.statusCode === 200 && !error.data && !error.responseBody && !options.abortSignal?.aborted) throw interrupted();
            throw error;
        }
        const reader = result.stream.getReader();
        const stream = new ReadableStream({
            async pull(controller) {
                try {
                    const { done, value } = await reader.read();
                    if (done) return controller.close();
                    if (value.type === "finish" && (value.finishReason.unified === "error" ||
                        (value.finishReason.unified === "other" && value.finishReason.raw == null))) {
                        controller.enqueue({ type: "error", error: interrupted() });
                    } else controller.enqueue(value);
                } catch (error) {
                    controller.error(options.abortSignal?.aborted || error?.name === "AbortError" ? error : interrupted());
                }
            },
            cancel: reason => reader.cancel(reason).catch(() => {}),
        });
        return { ...result, stream };
    };
    wrapped.doGenerate = (/** @type {any} */ options) => model.doGenerate(unstored(options));
    return wrapped;
}
