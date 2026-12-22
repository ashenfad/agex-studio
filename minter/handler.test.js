import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createHandler, setupProblems } from "./handler.js";

const BASE = "http://127.0.0.1:8791";
const STUDIO = "https://agex.studio";

/** A setup Nuance would take. */
const SETUP = {
    description: "a test persona",
    token: {
        personality: { persona_id: "mira", system_prompt: "You are Mira." },
        interface_setup: { delegation: { type: "client" }, runtime_tools: { end_call: true } },
    },
};

/** @param {Response} response */
const body = (response) => response.json();

/**
 * A handler over a fake Nuance, and the requests that reached it.
 * @param {Partial<Parameters<typeof createHandler>[0]>} [options]
 * @param {(init: RequestInit) => Response | Promise<Response>} [answer]
 */
function minter(options = {}, answer = () => Response.json({ token: "st_abc", warnings: [] })) {
    const calls = /** @type {{ url: string, init: RequestInit }[]} */ ([]);
    const fetch = vi.fn(async (url, init) => {
        calls.push({ url: String(url), init });
        return answer(init);
    });
    const handle = createHandler({
        apiKey: "nk_test",
        setups: { builder: SETUP },
        endUserId: "local-abc",
        hosts: ["127.0.0.1:8791", "localhost:8791"],
        fetch,
        ...options,
    });
    return { handle, calls };
}

/**
 * @param {string} path
 * @param {{ method?: string, origin?: string | null, json?: unknown, headers?: Record<string, string> }} [init]
 */
function request(path, { method = "GET", origin = STUDIO, json, headers = {} } = {}) {
    const all = { ...headers };
    if (origin !== null) all.origin = origin;
    if (json !== undefined) all["content-type"] ??= "application/json";
    return new Request(`${BASE}${path}`, { method, headers: all, body: json === undefined ? undefined : JSON.stringify(json) });
}

const tokenRequest = (setup = "builder", init = {}) => request("/token", { method: "POST", json: { setup }, ...init });

describe("who it answers", () => {
    it("refuses a host other than its own, as a rebound name sends", async () => {
        const { handle, calls } = minter();
        const response = await handle(new Request("http://attacker.example:8791/token", {
            method: "POST",
            headers: { origin: "http://attacker.example:8791", "content-type": "application/json" },
            body: '{"setup":"builder"}',
        }));
        expect(response.status).toBe(421);
        expect(calls).toHaveLength(0);
    });

    it("answers as localhost too", async () => {
        const { handle } = minter();
        const response = await handle(new Request("http://localhost:8791/health", { headers: { origin: STUDIO } }));
        expect(response.status).toBe(200);
    });

    it("refuses a page outside its list on every request, not only in CORS", async () => {
        const { handle, calls } = minter();
        for (const path of ["/health", "/setups"]) {
            const response = await handle(request(path, { origin: "https://elsewhere.example" }));
            expect(response.status).toBe(403);
            expect(response.headers.get("access-control-allow-origin")).toBeNull();
        }
        expect((await handle(tokenRequest("builder", { origin: "https://elsewhere.example" }))).status).toBe(403);
        expect((await handle(tokenRequest("builder", { origin: "null" }))).status).toBe(403);
        expect(calls).toHaveLength(0);
    });

    it("answers the studio's pages with their origin, and a program with no origin", async () => {
        const { handle } = minter();
        const page = await handle(request("/health"));
        expect(page.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(page.headers.get("vary")).toBe("origin");
        const program = await handle(request("/health", { origin: null }));
        expect(program.status).toBe(200);
        expect(program.headers.get("access-control-allow-origin")).toBeNull();
    });

    it("takes the pages it is given in place of the studio's", async () => {
        const { handle } = minter({ origins: ["http://localhost:9000"] });
        expect((await handle(request("/health", { origin: "http://localhost:9000" }))).status).toBe(200);
        expect((await handle(request("/health"))).status).toBe(403);
    });

    it("answers a preflight, and its private-network question", async () => {
        const { handle } = minter();
        const response = await handle(request("/token", {
            method: "OPTIONS",
            headers: { "access-control-request-method": "POST", "access-control-request-private-network": "true" },
        }));
        expect(response.status).toBe(204);
        expect(response.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(response.headers.get("access-control-allow-headers")).toBe("content-type");
        expect(response.headers.get("access-control-allow-private-network")).toBe("true");
        const plain = await handle(request("/token", { method: "OPTIONS" }));
        expect(plain.headers.get("access-control-allow-private-network")).toBeNull();
    });
});

describe("what it says of itself", () => {
    it("names its setups and whether it has a key", async () => {
        expect(await body(await minter().handle(request("/health")))).toEqual({ ok: true, key: true, setups: ["builder"] });
        expect((await body(await minter({ apiKey: undefined }).handle(request("/health")))).key).toBe(false);
    });

    it("describes each setup without its prompt", async () => {
        const listed = await body(await minter().handle(request("/setups")));
        expect(listed).toEqual([{ name: "builder", service: "nuance", description: "a test persona", persona: "mira", delegation: "client" }]);
    });

    it("refuses other methods on its routes, and other routes", async () => {
        const { handle } = minter();
        expect((await handle(request("/token"))).status).toBe(405);
        expect((await handle(request("/elsewhere"))).status).toBe(404);
    });
});

describe("minting", () => {
    it("mints with the key and the named setup, and adds the person's id", async () => {
        const { handle, calls } = minter();
        const response = await handle(tokenRequest());
        expect(response.status).toBe(200);
        expect(response.headers.get("access-control-allow-origin")).toBe(STUDIO);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await body(response)).toEqual({ token: "st_abc", setup: "builder", warnings: [] });

        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://api.nuancelabs.ai/session-tokens");
        const headers = new Headers(calls[0].init.headers);
        expect(headers.get("authorization")).toBe("Bearer nk_test");
        expect(JSON.parse(String(calls[0].init.body))).toEqual({ ...SETUP.token, end_user_id: "local-abc" });
    });

    it("passes on the warnings Nuance mints with", async () => {
        const warnings = [{ tool: "x", reason: "dropped" }];
        const { handle } = minter({}, () => Response.json({ token: "st_abc", warnings }));
        expect((await body(await handle(tokenRequest()))).warnings).toEqual(warnings);
    });

    it("mints only for a JSON body, which a form can't send", async () => {
        const { handle, calls } = minter();
        const form = await handle(tokenRequest("builder", { headers: { "content-type": "text/plain" } }));
        expect(form.status).toBe(415);
        expect(calls).toHaveLength(0);
    });

    it("refuses a body without a setup, and a setup it doesn't have", async () => {
        const { handle, calls } = minter();
        expect((await handle(request("/token", { method: "POST", json: { prompt: "be someone" } }))).status).toBe(400);
        expect((await handle(request("/token", { method: "POST", json: "builder" }))).status).toBe(400);
        const unknown = await handle(tokenRequest("someone"));
        expect(unknown.status).toBe(404);
        expect((await body(unknown)).setups).toEqual(["builder"]);
        expect((await handle(tokenRequest("toString"))).status).toBe(404);
        expect(calls).toHaveLength(0);
    });

    it("mints nothing without a key", async () => {
        const { handle, calls } = minter({ apiKey: undefined });
        expect((await handle(tokenRequest())).status).toBe(503);
        expect(calls).toHaveLength(0);
    });

    it("mints at most so many tokens a minute", async () => {
        let time = 1_000_000;
        const { handle, calls } = minter({ perMinute: 2, now: () => time });
        expect((await handle(tokenRequest())).status).toBe(200);
        time += 10_000;
        expect((await handle(tokenRequest())).status).toBe(200);
        time += 10_000;
        const refused = await handle(tokenRequest());
        expect(refused.status).toBe(429);
        expect(refused.headers.get("retry-after")).toBe("40");
        expect(calls).toHaveLength(2);
        time += 40_000;
        expect((await handle(tokenRequest())).status).toBe(200);
    });

    it("says what Nuance said when it refuses", async () => {
        const log = vi.fn();
        const nuance = { detail: "Accept the agreements first", code: "legal_required" };
        const { handle } = minter({ log }, () => Response.json(nuance, { status: 403 }));
        const response = await handle(tokenRequest());
        expect(response.status).toBe(502);
        expect(await body(response)).toEqual({ error: "refused", status: 403, nuance });
        expect(log).toHaveBeenCalledWith(expect.stringContaining("403"));
    });

    it("never logs the key or the token", async () => {
        const lines = /** @type {string[]} */ ([]);
        const { handle } = minter({ log: (line) => lines.push(line) }, () => Response.json({ token: "st_secret", warnings: ["w"] }));
        await handle(tokenRequest());
        expect(lines.join("\n")).not.toMatch(/nk_test|st_secret/);
    });

    it("tells an answer with no token from a mint", async () => {
        const { handle } = minter({}, () => Response.json({ warnings: [] }));
        expect(await body(await handle(tokenRequest()))).toEqual({ error: "no_token" });
    });

    it("tells a Nuance it can't reach from one that is slow", async () => {
        const down = minter({}, () => { throw new TypeError("fetch failed"); });
        expect((await down.handle(tokenRequest())).status).toBe(502);

        const slow = minter({ timeoutMs: 20 }, (init) => new Promise((_, reject) => {
            init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }));
        const response = await slow.handle(tokenRequest());
        expect(response.status).toBe(504);
        expect((await body(response)).error).toBe("timeout");
    });
});

describe("setups", () => {
    it("takes a setup Nuance would take", () => {
        expect(setupProblems("builder", SETUP)).toEqual([]);
    });

    it("finds what Nuance would refuse", () => {
        const problems = (/** @type {any} */ token, name = "ok") => setupProblems(name, { token });
        const prompt = { system_prompt: "You are Mira." };
        expect(problems({ personality: prompt }, "Not A Name")).toHaveLength(1);
        expect(problems({ personality: { system_prompt: "" } })).toHaveLength(1);
        expect(problems({ personality: { system_prompt: "Tu es Mira, très calme." } })).toHaveLength(1);
        expect(problems({ personality: { ...prompt, persona_id: "zed" } })).toHaveLength(1);
        // retired by Nuance
        expect(problems({ personality: { ...prompt, persona_id: "sam" } })).toHaveLength(1);
        expect(problems({ personality: prompt, expressiveness: 2.5 })).toHaveLength(1);
        expect(problems({ personality: prompt, expressiveness: "1" })).toHaveLength(1);
        expect(problems({ personality: prompt, end_user_id: "someone" })).toHaveLength(1);
        expect(problems({ personality: prompt, tools: [] })).toHaveLength(1);
        expect(problems({ personality: prompt, interface_setup: { voice: {} } })).toHaveLength(1);
        expect(problems({ personality: prompt, interface_setup: { delegation: { type: "server" } } })).toHaveLength(1);
        expect(problems({ personality: prompt, interface_setup: { runtime_tools: { dance: true } } })).toHaveLength(1);
        expect(problems({ personality: prompt, interface_setup: { runtime_tools: { end_call: "yes" } } })).toHaveLength(1);
        expect(problems({ personality: prompt, interface_setup: { runtime_tools: { switch_identity: true } } })).toHaveLength(1);
        expect(setupProblems("ok", { token: [] })).toHaveLength(1);
        expect(setupProblems("ok", "builder")).toHaveLength(1);
        expect(setupProblems("ok", { service: "openai", token: { personality: prompt } })).toHaveLength(1);
        expect(setupProblems("ok", { service: "nuance", token: { personality: prompt } })).toEqual([]);
    });

    it("won't start over a setup Nuance would refuse", () => {
        expect(() => minter({ setups: { builder: { token: { personality: { system_prompt: "" } } } } })).toThrow(/setup builder/);
        expect(() => minter({ endUserId: "someone@example.com" })).toThrow(/endUserId/);
    });

    it("ships setups Nuance would take", () => {
        const builder = JSON.parse(readFileSync(new URL("./setups/builder.json", import.meta.url), "utf8"));
        expect(setupProblems("builder", builder)).toEqual([]);
        expect(builder.token.interface_setup.delegation.type).toBe("client");
    });
});
