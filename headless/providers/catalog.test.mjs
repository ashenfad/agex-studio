import { expect, it, vi } from "vitest";
import { createCatalog } from "./catalog.mjs";
import { createRegistry } from "./registry.mjs";

it("asks once a day, sooner after a failure, and keeps an old list through one", async () => {
    let now = 0;
    const fetch = vi.fn(async () => Response.json({ data: [{ id: "a" }] }));
    fetch.mockResolvedValueOnce(Response.json({}, { status: 500 }));
    const catalog = createCatalog(new Map([["compatible", { shape: "compatible", url: "https://models" }]]), { fetch, now: () => now });
    const names = async () => (await catalog("compatible")).map(({ id }) => id);
    await expect(Promise.all([names(), names()])).rejects.toThrow("HTTP 500");
    await expect(names()).rejects.toThrow("HTTP 500");
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 60_000;
    expect(await names()).toEqual(["a"]);
    now += 24 * 3600_000 - 1;
    expect(await names()).toEqual(["a"]);
    expect(fetch).toHaveBeenCalledTimes(2);
    now++;
    fetch.mockRejectedValueOnce(new TypeError("offline"));
    expect(await names()).toEqual(["a"]);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(await catalog("chatgpt")).toEqual([]);
});

it("asks each provider with its own key alone, and follows no redirect", async () => {
    const asked = {};
    const registry = createRegistry({
        HUB_MODEL: "openai:gpt", OPENROUTER_API_KEY: "or-secret", OPENAI_API_KEY: "oa-secret", ANTHROPIC_API_KEY: "an-secret",
        COMPATIBLE_BASE_URL: "http://localhost:1/v1", COMPATIBLE_API_KEY: "co-secret", MERIDIAN_BASE_URL: "http://127.0.0.1:2",
    }, { fetch: async (url, init) => { asked[url] = init; return Response.json({ data: [] }); } });
    await Promise.all(registry.providers.map(({ id }) => registry.catalog(id)));
    expect(Object.fromEntries(Object.entries(asked).map(([url, { headers }]) => [url, JSON.stringify(headers).match(/\w\w-secret/g)]))).toEqual({
        "https://openrouter.ai/api/v1/models": null,
        "https://api.openai.com/v1/models": ["oa-secret"],
        "https://api.anthropic.com/v1/models?limit=1000": ["an-secret"],
        "http://localhost:1/v1/models": ["co-secret"],
        "http://127.0.0.1:2/v1/models?limit=1000": null,
    });
    expect(Object.values(asked).every(({ redirect }) => redirect === "error")).toBe(true);
});
