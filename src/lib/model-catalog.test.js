import { expect, it, vi } from "vitest";
import { bare, endpointList, listModels, matching } from "./model-catalog.js";

const answer = (/** @type {unknown} */ body, status = 200) => /** @type {any} */ (vi.fn(async () => Response.json(body, { status })));
const ids = (/** @type {{ id: string }[]} */ models) => models.map(({ id }) => id);

it("keeps OpenAI's chat models, newest first, without dated copies", async () => {
    const data = ["gpt-6", "gpt-6-2026-01-02", "gpt-5-2025-01-02", "o4-mini", "gpt-image-2", "gpt-live-1.2", "gpt-6-codex", "text-embedding-4", "gpt-realtime", "whisper-1", "sora-3"]
        .map((id, created) => ({ id, created }));
    expect(ids(await listModels({ shape: "openai", url: "u" }, answer({ data })))).toEqual(["o4-mini", "gpt-5-2025-01-02", "gpt-6"]);
});

it("reads what each provider says of a model", async () => {
    expect(await listModels({ shape: "anthropic", url: "u" }, answer({ data: [
        { id: "claude-x", display_name: "Claude X", max_input_tokens: 1e6, capabilities: { image_input: { supported: true } } }, { id: "claude-y" }, { id: 3 },
    ] }))).toEqual([
        { ...bare("claude-x"), name: "Claude X", context: 1e6, images: true, tools: true }, { ...bare("claude-y"), tools: true },
    ]);
    expect(await listModels({ shape: "compatible", url: "u" }, answer({ data: [{ id: "llama", max_model_len: 8192 }, { id: "nomic-embed" }] }))).toEqual([{ ...bare("llama"), context: 8192 }]);
    const [router] = await listModels({ shape: "openrouter", url: "u" }, answer({ data: [{ id: "org/a", name: "A", context_length: 10, pricing: { prompt: "0.000001", completion: "0.000002" }, supported_parameters: ["tools"] }] }));
    expect(router).toMatchObject({ id: "org/a", name: "A", context: 10, input: 1, output: 2, images: false, tools: true });
    expect(await listModels({ shape: "compatible", url: "u" }, answer({ models: [] }))).toEqual([]);
});

it("says only the status of a list it couldn't have", async () => {
    await expect(listModels({ shape: "openai", url: "u" }, answer({ error: "sk-secret" }, 401))).rejects.toThrow(/^HTTP 401$/);
    await expect(listModels({ shape: "openai", url: "u" }, /** @type {any} */ (async () => { throw new TypeError("sk-secret"); }))).rejects.toThrow(/^no answer$/);
});

it("asks the person's own endpoint as its requests go", () => {
    const at = (/** @type {object} */ fields) => endpointList(/** @type {any} */ ({ wire: "openai", baseUrl: "http://localhost:1/v1/", endpointKey: "", ...fields }));
    expect(at({})).toEqual({ shape: "compatible", url: "http://localhost:1/v1/models" });
    expect(at({ baseUrl: "https://api.openai.com/v1", endpointKey: " k " })).toEqual({ shape: "openai", url: "https://api.openai.com/v1/models", headers: { authorization: "Bearer k" } });
    expect(at({ wire: "anthropic", baseUrl: "http://localhost:1", endpointKey: "k" })).toMatchObject({ shape: "anthropic", url: "http://localhost:1/v1/models?limit=1000", headers: { "x-api-key": "k" } });
});

it("puts the model in use and those suggested first, and finds by provider and words", () => {
    const listed = [{ ...bare("new"), name: "Newest" }, { ...bare("mine"), context: 5 }, { ...bare("dumb"), tools: false }];
    const provider = { label: "Some Router", models: ["pick", "mine"] };
    expect(ids(matching(provider, listed, "", "typed/one"))).toEqual(["typed/one", "pick", "mine", "new"]);
    expect(matching(provider, listed, "").find(({ id }) => id === "mine")?.context).toBe(5);
    expect(ids(matching(provider, listed, "router newest"))).toEqual(["new"]);
    expect(ids(matching(provider, listed, "route"))).toEqual([]);
});
