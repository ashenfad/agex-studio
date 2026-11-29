import { describe, expect, it, vi } from "vitest";
import { MinterError, SETUP, checkMinter, minterRefusal, minterSetups, mintToken } from "./minter-client.js";

/** @param {number} status @param {unknown} body */
const answer = (status, body) => vi.fn(async () => Response.json(body, { status }));
const down = vi.fn(async () => { throw new TypeError("Failed to fetch"); });

describe("minting a call's token", () => {
    it("asks the minter for the builder setup, without cookies", async () => {
        const fetch = answer(200, { token: "st_1", setup: SETUP, warnings: [] });
        expect(await mintToken("http://127.0.0.1:8791/", fetch)).toBe("st_1");
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe("http://127.0.0.1:8791/token");
        expect(init).toMatchObject({ method: "POST", credentials: "omit" });
        expect(JSON.parse(String(init?.body))).toEqual({ setup: "builder" });
    });

    it("asks for the setup the settings name", async () => {
        const fetch = answer(200, { token: "st_2", setup: "tutor", warnings: [] });
        expect(await mintToken("u", fetch, "tutor")).toBe("st_2");
        expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ setup: "tutor" });
        await expect(mintToken("u", answer(404, { error: "setup" }), "tutor")).rejects.toThrow(/no setup named tutor/);
    });

    it("says a minter that doesn't answer may not be running, or may not answer this page", async () => {
        await expect(mintToken("http://127.0.0.1:8791", down)).rejects.toThrow(MinterError);
        await expect(mintToken("http://127.0.0.1:8791", down)).rejects.toThrow(/pnpm helper/);
    });

    it("says why the minter refused", async () => {
        await expect(mintToken("u", answer(503, { error: "no_key" }))).rejects.toThrow(/NUANCE_API_KEY/);
        await expect(mintToken("u", answer(429, { error: "too_many", retry_after_seconds: 12 }))).rejects.toThrow(/12s/);
        await expect(mintToken("u", answer(200, { warnings: [] }))).rejects.toThrow(/without a token/);
    });
});

describe("why the minter refused", () => {
    it("names what Nuance said", () => {
        const text = minterRefusal(502, { error: "refused", status: 403, nuance: { code: "legal_required", detail: "Accept the agreements." } });
        expect(text).toBe("Nuance refused the token (403, legal_required): Accept the agreements.");
        expect(minterRefusal(502, { error: "refused", status: 400, nuance: "bad prompt" })).toBe("Nuance refused the token (400): bad prompt");
        expect(minterRefusal(502, { error: "refused", status: 500, nuance: {} })).toBe("Nuance refused the token (500).");
    });

    it("falls back to the minter's status and detail", () => {
        expect(minterRefusal(418, { error: "teapot", detail: "short and stout" })).toBe("The minter answered 418: short and stout");
        expect(minterRefusal(500, null)).toBe("The minter answered 500.");
    });
});

describe("checking the minter", () => {
    it("is fine with a minter that has a key and the builder setup", async () => {
        expect(await checkMinter("u", answer(200, { ok: true, key: true, setups: ["builder"] }))).toEqual({ ok: true, text: "The helper answers, with a Nuance key." });
    });

    it("says what's missing", async () => {
        expect((await checkMinter("u", answer(200, { ok: true, key: false, setups: ["builder"] }))).text).toMatch(/NUANCE_API_KEY/);
        expect((await checkMinter("u", answer(200, { ok: true, key: true, setups: ["other"] }))).text).toMatch(/no setup named builder/);
        expect((await checkMinter("u", down)).ok).toBe(false);
    });
});

describe("the minter's setups", () => {
    it("are its service's, named and described", async () => {
        const listed = [
            { name: "builder", service: "nuance", description: "Fronts a session." },
            { name: "older", description: "No service named: the minter's." },
            { name: "other", service: "elsewhere", description: "Not this minter's to list." },
        ];
        expect(await minterSetups("http://127.0.0.1:8791/", answer(200, listed))).toEqual([
            { name: "builder", description: "Fronts a session." },
            { name: "older", description: "No service named: the minter's." },
        ]);
    });

    it("are none from a minter that doesn't answer", async () => {
        expect(await minterSetups("u", down)).toEqual([]);
        expect(await minterSetups("u", answer(500, { error: "x" }))).toEqual([]);
    });
});
