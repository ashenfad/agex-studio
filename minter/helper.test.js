import { describe, expect, it } from "vitest";
import { KEY_HEADER, createHelper, fromBrowser } from "./helper.js";
import { createPairing, normalizeCode } from "./pairing.js";

const BASE = "http://127.0.0.1:8791";
const STUDIO = "https://agex.studio";

/** A key store in memory. */
function memory() {
    /** @type {any} */
    let saved = null;
    return { read: async () => saved, write: async (/** @type {any} */ value) => void (saved = structuredClone(value)) };
}

/** A pairing whose printed codes are kept. */
function pairingFor() {
    /** @type {string[]} */
    const shown = [];
    const pairing = createPairing({ store: memory(), show: (code) => shown.push(code) });
    return { pairing, shown };
}

/** A helper over stand-in handlers that say which one answered. */
function helperFor() {
    const { pairing, shown } = pairingFor();
    const handle = createHelper({
        minter: async () => Response.json({ by: "minter" }),
        chatgpt: async () => Response.json({ by: "chatgpt" }),
        phonic: async () => Response.json({ by: "phonic" }),
        pairing,
        hosts: ["127.0.0.1:8791", "localhost:8791"],
    });
    return { handle, pairing, shown };
}

/**
 * @param {string} path
 * @param {{ method?: string, headers?: Record<string, string>, json?: unknown, host?: string }} [init]
 */
function request(path, { method = "GET", headers = {}, json, host = "127.0.0.1:8791" } = {}) {
    const all = { ...headers };
    if (json !== undefined) all["content-type"] = "application/json";
    return new Request(`http://${host}${path}`, { method, headers: all, body: json === undefined ? undefined : JSON.stringify(json) });
}

/** The studio's page, paired or not. @param {string} [key] */
const page = (key) => ({ origin: STUDIO, "sec-fetch-site": "cross-site", ...(key && { [KEY_HEADER]: key }) });

describe("pairing", () => {
    it("prints a code, and trades it once for a key it knows again", async () => {
        const { pairing, shown } = pairingFor();
        expect(shown).toHaveLength(1);
        expect(shown[0]).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
        const key = await pairing.pair(shown[0].toLowerCase().replace("-", " "));
        expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(await pairing.valid(key)).toBe(true);
        expect(await pairing.valid("not-a-key")).toBe(false);
        // the code is spent: a new one is printed for the next browser
        expect(shown).toHaveLength(2);
        expect(await pairing.pair(shown[0])).toBeNull();
    });

    it("retires a code after five wrong guesses", async () => {
        const { pairing, shown } = pairingFor();
        for (let i = 0; i < 4; i++) expect(await pairing.pair("AAAA-AAAA")).toBeNull();
        expect(shown).toHaveLength(1);
        expect(await pairing.pair("AAAA-AAAA")).toBeNull();
        expect(shown).toHaveLength(2);
        expect(await pairing.pair(shown[0])).toBeNull();
        expect(await pairing.pair(shown[1])).not.toBeNull();
    });

    it("forgets a key its browser unpairs", async () => {
        const { pairing, shown } = pairingFor();
        const key = /** @type {string} */ (await pairing.pair(shown[0]));
        await pairing.forget(key);
        expect(await pairing.valid(key)).toBe(false);
    });

    it("reads a code as people type it", () => {
        expect(normalizeCode("7kq2 m9xo")).toBe("7KQ2M9X0");
        expect(normalizeCode("i1l-ABCD")).toBe("111ABCD");
    });
});

describe("the helper's gate", () => {
    it("tells a browser's request from a local program's", () => {
        expect(fromBrowser(request("/health"))).toBe(false);
        expect(fromBrowser(request("/health", { headers: { origin: STUDIO } }))).toBe(true);
        // a navigation or a no-cors fetch sends no Origin, but its Sec-Fetch headers
        expect(fromBrowser(request("/health", { headers: { "sec-fetch-site": "cross-site" } }))).toBe(true);
    });

    it("turns away a browser that isn't paired, the studio's own origin included", async () => {
        const { handle } = helperFor();
        for (const path of ["/health", "/token", "/chatgpt/status", "/v1/models", "/phonic/token"]) {
            const answer = await handle(request(path, { headers: page() }));
            expect(answer.status).toBe(401);
            expect((await answer.json()).error).toBe("unpaired");
            expect(answer.headers.get("access-control-allow-origin")).toBe(STUDIO);
        }
        expect((await handle(request("/chatgpt/status", { headers: { "sec-fetch-site": "none", "sec-fetch-mode": "navigate" } }))).status).toBe(401);
        expect((await handle(request("/v1/models", { headers: page("forged") }))).status).toBe(401);
    });

    it("lets a paired page through to the minter's routes, the ChatGPT plan's and Phonic's", async () => {
        const { handle, shown } = helperFor();
        const paired = await handle(request("/pair", { method: "POST", headers: page(), json: { code: shown[0] } }));
        expect(paired.status).toBe(200);
        const { key } = await paired.json();
        expect(await (await handle(request("/pair", { headers: page(key) }))).json()).toEqual({ paired: true });
        expect(await (await handle(request("/health", { headers: page(key) }))).json()).toEqual({ by: "minter" });
        expect(await (await handle(request("/token", { method: "POST", headers: page(key), json: {} }))).json()).toEqual({ by: "minter" });
        expect(await (await handle(request("/chatgpt/status", { headers: page(key) }))).json()).toEqual({ by: "chatgpt" });
        expect(await (await handle(request("/v1/responses", { method: "POST", headers: page(key), json: {} }))).json()).toEqual({ by: "chatgpt" });
        expect(await (await handle(request("/phonic/token", { method: "POST", headers: page(key), json: {} }))).json()).toEqual({ by: "phonic" });
        // and unpaired, no longer
        await handle(request("/pair/forget", { method: "POST", headers: page(key), json: {} }));
        expect((await handle(request("/health", { headers: page(key) }))).status).toBe(401);
    });

    it("refuses a wrong pairing code, and a pairing that isn't JSON", async () => {
        const { handle } = helperFor();
        expect((await handle(request("/pair", { method: "POST", headers: page(), json: { code: "AAAA-AAAA" } }))).status).toBe(403);
        expect((await handle(request("/pair", { method: "POST", headers: { ...page(), "content-type": "text/plain" } }))).status).toBe(415);
        expect(await (await handle(request("/pair", { headers: page() }))).json()).toEqual({ paired: false });
    });

    it("lets a local program through without a key", async () => {
        const { handle } = helperFor();
        expect(await (await handle(request("/health"))).json()).toEqual({ by: "minter" });
        expect(await (await handle(request("/chatgpt/status"))).json()).toEqual({ by: "chatgpt" });
    });

    it("leaves the sign-in callback to the ChatGPT handler, which checks its state", async () => {
        const { handle } = helperFor();
        const answer = await handle(request("/auth/callback?code=c&state=s", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } }));
        expect(await answer.json()).toEqual({ by: "chatgpt" });
    });

    it("answers only its own host, the studio's pages, and their preflights for the key", async () => {
        const { handle } = helperFor();
        expect((await handle(request("/health", { host: "evil.example:8791" }))).status).toBe(421);
        expect((await handle(request("/health", { headers: { origin: "https://evil.example" } }))).status).toBe(403);
        const preflight = await handle(request("/v1/responses", { method: "OPTIONS", headers: { origin: STUDIO, "access-control-request-method": "POST", "access-control-request-private-network": "true" } }));
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-headers")).toContain(KEY_HEADER);
        expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
    });
});
