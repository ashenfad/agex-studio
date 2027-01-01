import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GRANTED, ISSUED, KEYS, idToken } from "../../minter/chatgpt-fixture.mjs";
import { ISSUER, RESOURCE } from "../../minter/chatgpt.js";
import { chatgptCommand, openChatGPT } from "./chatgpt.mjs";
import { createRegistry } from "./registry.mjs";

let dir, file, output, nonce;
const read = async () => JSON.parse(await readFile(file, "utf8"));

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "hub-chatgpt-"));
    file = join(dir, "chatgpt.json");
    output = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("WebSocket", class {
        constructor() { throw new Error("simulate unavailable socket"); }
    });
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
        if (url === ISSUER + "/.well-known/openid-configuration") return Response.json({
            issuer: ISSUER, authorization_endpoint: ISSUER + "/authorize", token_endpoint: ISSUER + "/token",
            revocation_endpoint: ISSUER + "/revoke", jwks_uri: ISSUER + "/keys",
        });
        if (url === ISSUER + "/keys") return Response.json({ keys: [KEYS.jwk] });
        if (url === ISSUER + "/revoke") return new Response();
        if (url === ISSUER + "/token") {
            const fresh = init.body.get("grant_type") === "authorization_code";
            return Response.json({
                token_type: "Bearer", scope: GRANTED, expires_in: 3600,
                access_token: fresh ? "private-1" : "private-2",
                refresh_token: fresh ? "refresh-1" : "refresh-2",
                id_token: await idToken(fresh ? { nonce } : {}),
            });
        }
        if (url === RESOURCE + "/models") return Response.json({
            models: [{ slug: "visible", display_name: "Visible model", visibility: "list" }, { slug: "internal", visibility: "hide" },
                { slug: "https://elsewhere", visibility: "list" }, { slug: "x".repeat(249), visibility: "list" }],
        });
        if (url === RESOURCE + "/responses") return Response.json({ error: { message: "fixture stop" } }, { status: 400 });
        throw new Error("Unmocked request");
    }));
});

afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await rm(dir, { recursive: true });
});

// The sole real network in this test is to the temporary loopback callback.
function visit(url, options = {}) {
    return new Promise((resolve, reject) => {
        get(url, { agent: false, ...options }, res => {
            res.resume();
            res.on("end", () => resolve(res.statusCode));
        }).on("error", reject);
    });
}

it("only serves the temporary callback, reopens offline and shares one token rotation between sessions", async () => {
    expect(await openChatGPT(dir)).toBeNull();
    const login = chatgptCommand(dir, "login");
    await Promise.race([login, vi.waitFor(() => expect(output).toHaveBeenCalled())]);
    const auth = new URL(output.mock.calls[0][0].split("\n").at(-1));
    const callback = new URL(auth.searchParams.get("redirect_uri"));
    expect(callback.href).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    nonce = auth.searchParams.get("nonce");
    for (const route of ["/chatgpt/status", "/chatgpt/token", "/chatgpt/sign-in", "/chatgpt/sign-out", "/v1/models", "/v1/responses"]) {
        expect(await visit(new URL(route, callback))).toBe(404);
        expect(await visit(new URL(route, callback), { method: "POST" })).toBe(404);
    }
    expect(await visit(callback + "?state=wrong")).toBe(400);
    callback.search = new URLSearchParams({ code: "c1", state: auth.searchParams.get("state"), client_id: ISSUED });
    expect(await visit(callback, { method: "POST" })).toBe(404);
    expect(await visit(callback, { headers: { host: "example.org" } })).toBe(404);
    expect(await visit(callback)).toBe(200);
    await login;
    await expect(visit(callback)).rejects.toThrow();
    if (process.getuid) expect((await stat(file)).mode & 0o777).toBe(0o600);

    await writeFile(file, JSON.stringify({ ...await read(), expiresAt: Date.now() - 1 }));
    fetch.mockClear();
    await chatgptCommand(dir, "status");
    const plan = await openChatGPT(dir);
    expect(fetch).not.toHaveBeenCalled();
    expect(plan.models).toEqual(["visible"]);
    expect(JSON.stringify(plan)).not.toMatch(/private-|refresh-|a@example/);
    expect(plan.model("visible", "left").provider).toBe("chatgpt.responses");
    const options = { prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }], providerOptions: { openai: { store: true } } };
    await Promise.all([
        expect(plan.list()).resolves.toEqual([expect.objectContaining({ id: "visible", name: "Visible model" })]),
        expect(plan.model("visible", "left").doStream(options)).rejects.toThrow("fixture stop"),
        expect(plan.model("custom", "right").doGenerate(options)).rejects.toThrow("fixture stop"),
    ]);
    expect(fetch.mock.calls.filter(([url]) => url === ISSUER + "/token")).toHaveLength(1);
    const calls = fetch.mock.calls.filter(([url]) => url === RESOURCE + "/responses");
    expect(calls).toHaveLength(2);
    for (const [, init] of calls) {
        expect(init.headers.authorization).toBe("Bearer private-2");
        expect(JSON.parse(init.body)).toMatchObject({ store: false, stream: true });
    }
    plan.close();
    expect((await read()).refreshToken).toBe("refresh-2");
    await chatgptCommand(dir, "logout");
    expect(fetch.mock.calls.find(([url]) => url === ISSUER + "/revoke")[1].body.get("token")).toBe("refresh-2");
    expect(JSON.stringify(await read())).not.toMatch(/private-|refresh-|a@example|visible/);
    expect(await openChatGPT(dir)).toBeNull();
});

it("distinguishes a model-list limit rewritten to 403 from denied access", async () => {
    await writeFile(file, JSON.stringify({
        version: 1, hostId: `urn:uuid:${crypto.randomUUID()}`,
        accessToken: "access", clientId: ISSUED, expiresAt: Date.now() + 3600_000,
        scopes: GRANTED.split(" "), models: ["cached"],
    }));
    const plan = await openChatGPT(dir);
    const hub = createRegistry({ CHATGPT_ENABLED: "true", HUB_MODEL: "chatgpt:old", HUB_MODELS: "chatgpt:custom" }, { plan });
    const refuse = (status, code) => fetch.mockResolvedValueOnce(Response.json({ error: { code, message: "private" } }, { status }));
    try {
        refuse(429, "subscription_sharing_usage_limit_exceeded");
        expect((await hub.catalog("chatgpt")).map(m => m.id)).toEqual(["cached"]);
        expect(fetch.mock.calls[0][0]).toBe(RESOURCE + "/models");
        expect(hub.chatgptStatus()).toEqual({ state: "limit", lastSuccess: null });
        expect(hub.canWake("chatgpt:old")).toBe(false);
        refuse(403, "chatpass_v2_scope_not_authorized");
        await expect(hub.catalog("chatgpt")).rejects.toThrow(/^Model list unavailable$/);
        expect(hub.chatgptStatus().state).toBe("permission");
        expect(hub.providers[0].models).toEqual(["custom"]);
    } finally {
        plan.close();
    }
});

it("omits a sign-in without plan scope or an expired token without refresh", async () => {
    const saved = { accessToken: "access", clientId: ISSUED, expiresAt: Date.now() + 3600_000, scopes: ["email"] };
    await writeFile(file, JSON.stringify(saved));
    expect(await openChatGPT(dir)).toBeNull();
    await writeFile(file, JSON.stringify({ ...saved, scopes: GRANTED.split(" "), expiresAt: 1 }));
    expect(await openChatGPT(dir)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
});
