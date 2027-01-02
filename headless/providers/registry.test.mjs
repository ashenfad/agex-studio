import { aiSdk } from "agex-ts";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULTS } from "../../src/lib/settings.js";
import { Media } from "../../src/lib/media.js";
import { Web } from "../../src/lib/web.js";
import { planResponses } from "../../src/lib/plan-responses.js";
import { createRegistry, openaiKey } from "./registry.mjs";

const prompt = [{ role: "user", content: [{ type: "text", text: "hello" }] }];
const history = [...prompt, {
    role: "assistant",
    content: [{ type: "tool-call", toolCallId: "tool_123", toolName: "run_ts", input: {} }],
}, {
    role: "tool",
    content: [{ type: "tool-result", toolCallId: "tool_123", toolName: "run_ts", output: { type: "text", value: "ok" } }],
}];
const env = {
    HUB_MODEL: "openrouter:some/org:free",
    HUB_MODELS: "compatible:local:3b, openai:gpt,openrouter:some/org:free,openrouter:another,chatgpt:gpt",
    OPENROUTER_API_KEY: "secret-router", OPENAI_API_KEY: "secret-openai",
    COMPATIBLE_BASE_URL: "http://localhost:11434/v1/", COMPATIBLE_API_KEY: "secret-local",
    ANTHROPIC_API_KEY: "secret-anthropic",
    MERIDIAN_BASE_URL: "http://127.0.0.1:3456", MERIDIAN_API_KEY: "secret-meridian",
};

function fixture(config = env) {
    const requests = [];
    const registry = createRegistry(config, {
        fetch: async (url, init) => {
            const headers = new Headers(init.headers);
            const body = JSON.parse(init.body);
            requests.push({
                url, redirect: init.redirect, body,
                bearer: headers.get("authorization"), key: headers.get("x-api-key"),
                affinity: headers.get("x-session-affinity"),
            });
            return Response.json({ error: { message: "secret in provider response" } }, { status: 429 });
        },
    });
    async function request(spec, session = "home", messages = prompt) {
        const model = registry.model(spec, session);
        expect(model.specificationVersion).toBe("v4");
        expect(model.provider.split(".")[0]).toBe(spec.split(":")[0]);
        const error = await model.doStream({ prompt: messages }).catch(error => error);
        expect(error.message).toBe("Provider request failed (HTTP 429)");
        expect(JSON.stringify(error)).not.toContain("secret");
        expect(aiSdk(model).transient(error)).toBe(true);
        const call = requests.at(-1);
        expect(call.redirect).toBe("error");
        expect(call.body.model).toBe(model.modelId);
        expect(call.body.stream).toBe(true);
        return call;
    }
    return { registry, request };
}

afterEach(() => vi.unstubAllEnvs());

it("offers configured providers, the default and deduplicated bare suggestions", () => {
    const { registry } = fixture();
    expect(registry.defaultModel).toBe(env.HUB_MODEL);
    expect(registry.providers).toEqual([
        { id: "openrouter", label: "OpenRouter", models: ["some/org:free", "another"] },
        { id: "openai", label: "OpenAI", models: ["gpt"] },
        { id: "compatible", label: "OpenAI-compatible", models: ["local:3b"] },
        { id: "anthropic", label: "Anthropic", models: [] },
        { id: "meridian", label: "Meridian", models: [] },
    ]);
    expect(JSON.stringify(registry)).not.toMatch(/secret|localhost|127\.0\.0\.1/);
    expect(registry.supports("openrouter:custom/model:free")).toBe(true);
    for (const spec of ["chatgpt:gpt", "unknown:slug", "bare", "openai:", "anthropic:a/../b",
        "openrouter:https://example.org", "compatible:x?token=secret", "openai:a\nb", "openai:" + "x".repeat(250), null]) {
        expect(registry.supports(spec)).toBe(false);
        expect(() => registry.model(spec, "home")).toThrow(/^Invalid model or unavailable provider$/);
    }
});

it("keeps the credentials and URLs scoped even with ambient SDK configuration", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://untrusted.example");
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://untrusted.example");
    const { request } = fixture();
    expect(await request(env.HUB_MODEL)).toMatchObject({
        url: "https://openrouter.ai/api/v1/chat/completions", bearer: "Bearer secret-router", key: null,
        body: { model: "some/org:free" },
    });
    expect(await request("openai:gpt")).toMatchObject({
        url: "https://api.openai.com/v1/responses", bearer: "Bearer secret-openai", key: null,
        body: { store: false },
    });
    expect(await request("compatible:local:3b")).toMatchObject({
        url: "http://localhost:11434/v1/chat/completions", bearer: "Bearer secret-local", key: null,
        body: { model: "local:3b" },
    });
    expect(await request("anthropic:claude", "home", history)).toMatchObject({
        url: "https://api.anthropic.com/v1/messages", key: "secret-anthropic", bearer: null, affinity: null,
    });
    expect(await request("meridian:claude")).toMatchObject({
        url: "http://127.0.0.1:3456/v1/messages", key: "secret-meridian", bearer: null, affinity: null,
    });
    for (const session of ["home", "child"]) {
        expect((await request("meridian:claude", session, history)).affinity).toBe(`agex-studio:${session}:tool_123`);
    }
});

it("never fills in a keyless custom provider's credentials from the process", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "ambient-anthropic");
    vi.stubEnv("OPENAI_API_KEY", "ambient-openai");
    const { request, registry } = fixture({
        HUB_MODEL: "demo:latest", OPENAI_BASE_URL: "http://[::1]:8000/v1",
        MERIDIAN_BASE_URL: "http://localhost:3456/v1/",
    });
    expect(registry.defaultModel).toBe("compatible:demo:latest");
    expect(registry.supports("openai:demo")).toBe(false);
    expect(await request(registry.defaultModel)).toMatchObject({
        url: "http://[::1]:8000/v1/chat/completions", key: null, bearer: null, body: { model: "demo:latest" },
    });
    expect(await request("meridian:demo")).toMatchObject({
        url: "http://localhost:3456/v1/messages", key: null, bearer: null,
    });
});

it("uses legacy keys only with their configured endpoint and refuses vanished providers", async () => {
    const legacy = { HUB_MODEL: "demo", OPENAI_API_KEY: "secret", OPENAI_BASE_URL: "https://example.org/v1" };
    const { registry, request } = fixture(legacy);
    expect(openaiKey(legacy)).toBeUndefined();
    expect(registry.defaultModel).toBe("compatible:demo");
    expect(await request(registry.defaultModel)).toMatchObject({
        url: "https://example.org/v1/chat/completions", bearer: "Bearer secret",
    });
    for (const id of ["openai", "meridian", "anthropic", "chatgpt", "openrouter"]) {
        expect(() => createRegistry({ ...legacy, HUB_MODEL: `${id}:model` })).toThrow("unavailable");
    }
    for (const OPENAI_BASE_URL of [undefined, "https://api.openai.com/v1/"]) {
        const direct = createRegistry({ ...legacy, OPENAI_BASE_URL });
        expect(direct.defaultModel).toBe("openai:demo");
        expect(openaiKey({ ...legacy, OPENAI_BASE_URL })).toBe("secret");
        expect(direct.supports("compatible:demo")).toBe(false);
    }
    expect(() => createRegistry({ ...legacy, COMPATIBLE_BASE_URL: "https://example.com" })).toThrow("one custom");
});

it("refuses invalid configuration without reflecting raw values", () => {
    expect(() => createRegistry({})).toThrow("HUB_MODEL");
    expect(() => createRegistry({ HUB_MODEL: "bare" })).toThrow("OPENAI_API_KEY");
    for (const name of ["OPENAI_BASE_URL", "COMPATIBLE_BASE_URL", "MERIDIAN_BASE_URL"]) {
        for (const bad of ["http://example.com", "https://alice:secret@localhost", "file:///secret",
            "https://example.com/?key=secret", "https://example.com/#secret", "secret"]) {
            expect(() => createRegistry({ ...env, [name]: bad })).toThrow(/^Expected an HTTPS[^]*without credentials, query or fragment$/);
        }
    }
    for (const HUB_MODELS of ["openai:secret-openai", "openrouter:https://example.org", "unknown:model", "bare"]) {
        expect(() => createRegistry({ ...env, HUB_MODELS })).toThrow(/^Invalid model suggestion in Hub configuration$/);
    }
});

it("uses the injected ChatGPT plan only when enabled and signed in", () => {
    const plan = { models: ["plan-model"], model: vi.fn(id => ({ modelId: id, provider: "chatgpt.responses" })) };
    const enabled = { ...env, CHATGPT_ENABLED: "true" };
    expect(createRegistry(env, { plan }).supports("chatgpt:gpt")).toBe(false);
    expect(createRegistry(enabled).supports("chatgpt:gpt")).toBe(false);
    // A default that can't work says how to fix it. Others start without it.
    const chosen = { ...env, HUB_MODEL: "chatgpt:gpt" };
    expect(() => createRegistry(chosen, { plan })).toThrow("CHATGPT_ENABLED=true");
    expect(() => createRegistry({ ...chosen, CHATGPT_ENABLED: "true" })).toThrow("run chatgpt login");
    const registry = createRegistry(enabled, { plan });
    expect(registry.providers.at(-1).models).toEqual(["gpt", "plan-model"]);
    expect(registry.model("chatgpt:other", "work").modelId).toBe("other");
    expect(plan.model).toHaveBeenCalledWith("other", "work");
});

it("redacts exceptions, streamed error events and failed stream reads", async () => {
    const failure = new Error("secret network error");
    const plan = {
        models: [],
        model: id => ({
            provider: "chatgpt.responses", modelId: id,
            doGenerate() { throw failure; },
            doStream() {
                return { stream: new ReadableStream({
                    start(controller) {
                        if (id === "read") controller.error(failure);
                        else controller.enqueue({ type: "error", error: { message: "secret", type: "overloaded_error" } });
                    },
                }) };
            },
        }),
    };
    const registry = createRegistry({ HUB_MODEL: "chatgpt:mock", CHATGPT_ENABLED: "true" }, { plan });
    const model = registry.model("chatgpt:mock", "home");
    await expect(model.doGenerate({ prompt })).rejects.toThrow(/^Provider request failed$/);
    const result = await model.doStream({ prompt });
    const { value } = await result.stream.getReader().read();
    expect(value.error.message).toBe("Provider request failed");
    expect(aiSdk(model).transient(value.error)).toBe(true);
    expect(JSON.stringify(value)).not.toContain("secret");
    const broken = await registry.model("chatgpt:read", "home").doStream({ prompt });
    await expect(broken.stream.getReader().read()).rejects.toThrow(/^Provider request failed$/);
});

function eventsResponse(events) {
    const body = events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

it("disables storage even for direct generation outside the agent loop", async () => {
    let body;
    const registry = createRegistry(env, { fetch: async (_, init) => {
        body = JSON.parse(init.body);
        return Response.json({ error: { message: "secret" } }, { status: 400 });
    } });
    const model = registry.model("openai:mock", "home");
    await expect(model.doGenerate({ prompt, providerOptions: { openai: { store: true } } })).rejects.toThrow("HTTP 400");
    expect(body.store).toBe(false);
});

it("replays encrypted OpenAI reasoning and the tool result without stored item references", async () => {
    const reasoning = { type: "reasoning", id: "rs_1" };
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "read", arguments: "{}" };
    const responses = [
        eventsResponse([
            { type: "response.output_item.added", output_index: 0, item: reasoning },
            { type: "response.output_item.done", output_index: 0, item: { ...reasoning, encrypted_content: "opaque" } },
            { type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
            { type: "response.output_item.done", output_index: 1, item: { ...call, status: "completed" } },
            { type: "response.completed", response: {} },
        ]),
        eventsResponse([{ type: "response.completed", response: {} }]),
    ];
    const requests = [];
    const registry = createRegistry(env, { fetch: async (_, init) => {
        requests.push(JSON.parse(init.body));
        return responses.shift();
    } });
    const provider = aiSdk(registry.model("openai:gpt-6-luna", "home"));
    const tools = [{ name: "read", description: "Read", parameters: { type: "object", properties: {} } }];
    const messages = [{ role: "user", parts: [{ kind: "text", text: "Read" }] }];
    const first = await Array.fromAsync(provider.stream(messages, tools, {}));
    messages.push(first.at(-1).message, { role: "tool", parts: [
        { kind: "tool_result", callId: "call_1", name: "read", content: "ok", isError: false },
    ] });
    await Array.fromAsync(provider.stream(messages, tools, {}));
    expect(requests[0]).toMatchObject({ store: false, include: ["reasoning.encrypted_content"],
        tools: [{ type: "function", name: "read" }] });
    expect(requests[1].store).toBe(false);
    expect(requests[1].input.slice(1)).toMatchObject([
        { type: "reasoning", encrypted_content: "opaque" },
        { type: "function_call", name: "read", call_id: "call_1" },
        { type: "function_call_output", call_id: "call_1", output: "ok" },
    ]);
});

// Pass real SDK errors through the Hub boundary, including the different
// shapes produced by the first event and by errors after text has arrived.
async function providerFailure(response, spec = "chatgpt:mock") {
    const plan = { models: [], model: id => planResponses(id, "https://fake.invalid", async () => response, "chatgpt") };
    const registry = createRegistry({ ...env, CHATGPT_ENABLED: "true" }, { plan, fetch: async () => response });
    const model = registry.model(spec, "home");
    const provider = aiSdk(model);
    try {
        await Array.fromAsync(provider.stream([{ role: "user", parts: [{ kind: "text", text: "hello" }] }], [], {}));
    } catch (error) {
        expect(error.message).not.toContain("secret");
        expect(JSON.stringify(error)).not.toContain("secret");
        return [error.message, provider.transient(error)];
    }
    throw new Error("expected a provider error");
}

it.each([
    ["invalid_function_parameters", "secret", /tool definition/],
    ["unsupported_parameter", "secret", /request setting/],
    [null, "tools", /tool configuration/],
    [null, "reasoning.effort", /reasoning settings/],
    ["context_length_exceeded", "secret", /context window/],
    ["model_not_found", "secret", /model access/],
    ["secret", "secret", /^Provider request failed \(HTTP 400\)$/],
])("redacts OpenAI refusal %s while retaining its recovery action", async (code, param, hint) => {
    const error = { code, param, type: "invalid_request_error", message: "secret" };
    const response = Response.json({ error }, { status: code === "model_not_found" ? 404 : 400 });
    expect(await providerFailure(response, "openai:mock")).toEqual([expect.stringMatching(hint), false]);
});

it("rejects a truncated OpenAI stream and recognizes streamed refusals", async () => {
    const delta = { type: "response.output_text.delta", item_id: "demo", delta: "hi", output_index: 0, content_index: 0, sequence_number: 0 };
    const failed = { type: "response.failed", sequence_number: 1, response: {
        error: { code: "context_length_exceeded", message: "secret" },
    } };
    for (const events of [[failed], [delta, failed]]) {
        expect(await providerFailure(eventsResponse(events), "openai:mock")).toEqual([expect.stringMatching(/context window/), false]);
    }
    expect(await providerFailure(eventsResponse([delta]), "openai:mock")).toEqual([expect.stringMatching(/interrupted/), false]);
});

it.each([
    ["sign_in_required", 401, /chatgpt login/, false],
    ["plan_not_enabled", 403, /permissions/, false],
    ["refresh_unavailable", 503, /temporarily unavailable/, true],
    ["sign_in_changed", 400, /sign-in changed/, false],
    ["plan_refused", 401, /chatgpt login/, false],
    ["plan_refused", 503, /temporarily unavailable/, true],
    ["subscription_sharing_usage_limit_exceeded", 403, /chatgpt.com\/settings\/usage/, false],
    ["subscription_sharing_usage_unavailable", 503, /temporarily unavailable/, true],
    ["subscription_sharing_unsupported_capability", 400, /does not support/, false],
    ["secret", 400, /^Provider request failed \(HTTP 400\)$/, false],
])("redacts ChatGPT refusal %s while retaining its recovery action", async (code, status, action, retry) => {
    const helper = ["sign_in_required", "plan_not_enabled", "refresh_unavailable"].includes(code);
    const error = helper ? code : { code, type: "invalid_request_error", message: "secret", param: "secret" };
    const response = Response.json({ error, detail: "secret" }, { status });
    expect(await providerFailure(response)).toEqual([expect.stringMatching(action), retry]);
});

it.each([false, true])("redacts ChatGPT stream interruptions (text already received: %s)", async started => {
    const delta = { type: "response.output_text.delta", item_id: "demo", delta: "hi", output_index: 0, content_index: 0, sequence_number: 0 };
    const end = { type: "error", error: { code: "stream_interrupted", message: "secret" } };
    const events = started ? [delta, end] : [end];
    const response = eventsResponse(events);
    expect(await providerFailure(response)).toEqual([expect.stringMatching(/interrupted/), false]);
});

it("passes successful streamed replies through to an agex-ts run", async () => {
    const body = [
        { choices: [{ index: 0, delta: { role: "assistant", content: "hi" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
    const registry = createRegistry(env, {
        fetch: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
    });
    const provider = aiSdk(registry.model("compatible:local:3b", "home"));
    const events = await Array.fromAsync(provider.stream([{ role: "user", parts: [{ kind: "text", text: "hello" }] }], [], {}));
    expect(events).toEqual([
        { kind: "TextDelta", text: "hi" },
        expect.objectContaining({ kind: "Reply", message: expect.objectContaining({ model: "local:3b" }) }),
    ]);
});

it("folds at Studio's default unless the owner sets another budget or turns it off", () => {
    const budget = HUB_FOLD_BUDGET => createRegistry({ ...env, HUB_FOLD_BUDGET }).compaction;
    expect(budget(undefined).budget).toBe(DEFAULTS.foldBudget);
    expect(budget(" ").budget).toBe(DEFAULTS.foldBudget);
    expect(budget("30000").budget).toBe(30000);
    expect(budget("0")).toBeNull();
    for (const bad of ["-1", "9999", "1e4.5", "20000.5", "150k", "Infinity"]) {
        expect(() => budget(bad)).toThrow("HUB_FOLD_BUDGET");
    }
});

it("runs the agent's web searches and music on the Hub's OpenRouter key, never relaying a refusal's body", async () => {
    const sent = [];
    let answer = () => Response.json({ choices: [{ message: { content: "Oslo" } }] });
    const fetch = async (url, init) => { sent.push({ url, ...init }); return answer(); };
    const base = { HUB_MODEL: "demo", OPENAI_API_KEY: "secret" };
    const { router } = createRegistry({ ...base, OPENROUTER_API_KEY: "secret-router" }, { fetch });
    expect(router.ready).toBe(true);
    const web = new Web(router.options);
    expect(await web.search("capital of Norway?")).toBe("Oslo");
    expect(sent[0]).toMatchObject({ url: "https://openrouter.ai/api/v1/chat/completions", redirect: "error", headers: { Authorization: "Bearer secret-router" } });
    answer = () => new Response("your key secret-router is out of credit", { status: 402 });
    await expect(web.search("again")).rejects.toThrow(/^web\.search: HTTP 402$/);
    const media = new Media({ root: "/workspace", files: { fs: {} } }, router.options);
    answer = () => new Response('data: {"error":{"message":"secret-router is out of credit"}}\n');
    await expect(media.music({ prompt: "lo-fi", path: "a.mp3" })).rejects.toThrow(/^media\.music: the provider failed it; try again$/);
    expect(sent.pop().headers.Authorization).toBe("Bearer secret-router");

    const without = createRegistry(base, { fetch }).router;
    expect(without.ready).toBe(false);
    await expect(new Web(without.options).search("x")).rejects.toThrow("OPENROUTER_API_KEY");
    expect(sent).toHaveLength(2);
});

it("fits a history's images to what a model takes, on their way out", async () => {
    const bodies = [];
    const registry = createRegistry(env, {
        fetch: async (url, init) => { bodies.push(init.body); return Response.json({}, { status: 500 }); },
        fitImage: async image => image.data === "bGFyZ2U=" ? { data: "c21hbGw=", mediaType: "image/webp" } : image,
    });
    const image = (id, data) => ({ kind: "tool_result", callId: id, name: "view_image", content: "a.png", isError: false, images: [{ kind: "image", data, mediaType: "image/png" }] });
    const messages = [
        { role: "user", parts: [{ kind: "text", text: "look" }] },
        { role: "assistant", parts: ["a", "b"].map(callId => ({ kind: "tool_call", callId, name: "view_image", args: {} })) },
        { role: "tool", parts: [image("a", "bGFyZ2U="), image("b", "ZmluZQ==")] },
    ];
    for (const spec of ["meridian:claude", "openai:gpt"]) {
        await expect(Array.fromAsync(aiSdk(registry.model(spec, "home")).stream(messages, [], {}))).rejects.toThrow();
        const body = bodies.at(-1);
        expect(body).toContain("c21hbGw=");
        expect(body).toContain("ZmluZQ==");
        expect(body).not.toContain("bGFyZ2U=");
    }
});

it("refreshes ChatGPT in plan order, falls back only within the same account and keeps the selected model", async () => {
    const enabled = { ...env, CHATGPT_ENABLED: "true", HUB_MODEL: "chatgpt:old" };
    const plan = { models: ["old"], model: vi.fn(), list: vi.fn() };
    expect(createRegistry(env, { plan }).chatgptStatus().state).toBe("disabled");
    expect(createRegistry({ ...env, CHATGPT_ENABLED: "true" }).chatgptStatus().state).toBe("sign-in");
    const hub = createRegistry(enabled, { plan });
    expect(hub.chatgptStatus()).toEqual({ state: "ready", lastSuccess: null });
    const fresh = [{ id: "z", name: "Zed" }, { id: "a", name: "Alpha" }];
    plan.list.mockResolvedValueOnce([...fresh, { id: "x", name: "secret-router" }]);
    const all = await Promise.all([hub.catalog("chatgpt"), hub.catalog("chatgpt")]);
    expect(all).toEqual([fresh, fresh]);
    expect(plan.list).toHaveBeenCalledOnce();
    expect(hub.defaultModel).toBe("chatgpt:old");
    expect(hub.supports("chatgpt:old")).toBe(true);
    plan.list.mockRejectedValueOnce(new Error("private"));
    expect(await hub.catalog("chatgpt")).toEqual(fresh);
    expect(hub.chatgptStatus().state).toBe("unavailable");
    plan.list.mockResolvedValueOnce(fresh.slice(1));
    expect(await hub.catalog("chatgpt")).toEqual(fresh.slice(1));
    expect(hub.chatgptStatus().state).toBe("ready");
    plan.list.mockRejectedValueOnce(Object.assign(new Error("private"), { status: 401 }));
    await expect(hub.catalog("chatgpt")).rejects.toThrow(/^Model list unavailable$/);
    expect(hub.chatgptStatus().state).toBe("sign-in");
    expect(hub.canWake("chatgpt:z")).toBe(false);
    const restarted = createRegistry(enabled, { plan: { ...plan, models: ["b"] } });
    plan.list.mockRejectedValueOnce(new Error("private"));
    expect((await restarted.catalog("chatgpt")).map(m => m.id)).toEqual(["b"]);
    expect(plan.model).not.toHaveBeenCalled();
});

it("bounds window discovery and applies a late result only to its provider", async () => {
    vi.useFakeTimers();
    const response = Promise.withResolvers();
    try {
        const registry = createRegistry({ HUB_MODEL: "compatible:small", COMPATIBLE_BASE_URL: "https://example.com/v1" },
            { fetch: () => response.promise });
        const ready = registry.prepareWindow("compatible:small");
        await vi.advanceTimersByTimeAsync(2000);
        await ready;
        expect(registry.contextOf("compatible:small")).toBeNull();
        response.resolve(Response.json({ data: [{ id: "small", context_length: 32000 }] }));
        await vi.advanceTimersByTimeAsync(1);
        expect(registry.contextOf("compatible:small")).toBe(32000);
        expect(registry.contextOf("openai:small")).toBeNull();
    } finally {
        vi.useRealTimers();
    }
});
