import { describe, expect, it, vi } from "vitest";
import { createPhonicHandler } from "./phonic.js";

const BASE = "http://127.0.0.1:8791";

/**
 * A handler over a fake Phonic, and the requests that reached it.
 * @param {Partial<Parameters<typeof createPhonicHandler>[0]>} [options]
 * @param {() => Response | Promise<Response>} [answer]
 */
function phonic(options = {}, answer = () => Response.json({ session_token: "ph_session_abc", expires_at: "2026-11-29T08:00:00Z" })) {
    const calls = /** @type {{ url: string, init: RequestInit }[]} */ ([]);
    const fetch = vi.fn(async (url, init) => {
        calls.push({ url: String(url), init });
        return answer();
    });
    return { handle: createPhonicHandler({ apiKey: "ph_test", fetch, ...options }), calls };
}

const mint = (/** @type {Record<string, string>} */ headers = {}) => new Request(`${BASE}/phonic/token`, { method: "POST", headers });

describe("the helper's Phonic tokens", () => {
    it("mints a session token on the account's key, and hands back only the token", async () => {
        const { handle, calls } = phonic();
        const response = await handle(mint({ origin: "http://localhost:4173" }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ token: "ph_session_abc", expires_at: "2026-11-29T08:00:00Z" });
        expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:4173");
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://api.phonic.ai/v1/auth/session_token");
        expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer ph_test");
        expect(JSON.parse(String(calls[0].init.body))).toEqual({ ttl_seconds: 300 });
    });

    it("answers 503 without a key, asking Phonic nothing", async () => {
        const { handle, calls } = phonic({ apiKey: undefined });
        const response = await handle(mint());
        expect(response.status).toBe(503);
        expect((await response.json()).error).toBe("no_key");
        expect(calls).toHaveLength(0);
        expect(await (await handle(new Request(`${BASE}/phonic/health`))).json()).toEqual({ ok: true, key: false });
    });

    it("passes on Phonic's refusal", async () => {
        const { handle } = phonic({}, () => Response.json({ error: { message: "Invalid API key" } }, { status: 401 }));
        const response = await handle(mint());
        expect(response.status).toBe(502);
        expect(await response.json()).toEqual({ error: "refused", status: 401, phonic: { error: { message: "Invalid API key" } } });
    });

    it("lists the account's voices, without what is signed for it, and mints nothing", async () => {
        const { handle, calls } = phonic({ perMinute: 1 }, () => Response.json({ voices: [
            { id: "sabrina", name: "Sabrina", description: null, audio_url: "https://example.com/signed" },
            { id: "ours", name: "Ours", description: "Calm" }, { name: "No id" }, null,
        ] }));
        const ask = () => handle(new Request(`${BASE}/phonic/voices`, { headers: { origin: "http://localhost:4173" } }));
        const response = await ask();
        expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:4173");
        expect(await response.json()).toEqual({ voices: [{ id: "sabrina", name: "Sabrina", description: "" }, { id: "ours", name: "Ours", description: "Calm" }] });
        expect(calls[0].url).toBe("https://api.phonic.ai/v1/voices");
        expect(calls[0].init.method).toBeUndefined();
        expect(new Headers(calls[0].init.headers).get("authorization")).toBe("Bearer ph_test");
        expect((await ask()).status).toBe(200);
        expect((await handle(new Request(`${BASE}/phonic/voices`, { method: "POST" }))).status).toBe(405);
    });

    it("says why there are no voices", async () => {
        const ask = async (/** @type {any[]} */ ...by) => (await phonic(...by).handle(new Request(`${BASE}/phonic/voices`))).json();
        expect(await ask({ apiKey: undefined })).toMatchObject({ error: "no_key" });
        expect(await ask({}, () => Response.json({}, { status: 401 }))).toMatchObject({ error: "refused", status: 401 });
        expect(await ask({}, () => new Response("hello"))).toEqual({ error: "no_voices" });
        expect(await ask({}, () => { throw new TypeError("offline"); })).toMatchObject({ error: "unreachable" });
    });

    it("mints at most so many a minute", async () => {
        let now = 1_000_000;
        const { handle, calls } = phonic({ perMinute: 2, now: () => now });
        expect((await handle(mint())).status).toBe(200);
        expect((await handle(mint())).status).toBe(200);
        const third = await handle(mint());
        expect(third.status).toBe(429);
        expect(third.headers.get("retry-after")).toBe("60");
        now += 60_000;
        expect((await handle(mint())).status).toBe(200);
        expect(calls).toHaveLength(3);
    });

    it("takes only POST for a token", async () => {
        const { handle } = phonic();
        expect((await handle(new Request(`${BASE}/phonic/token`))).status).toBe(405);
        expect((await handle(new Request(`${BASE}/phonic/other`))).status).toBe(404);
    });
});
