import { describe, expect, it, vi } from "vitest";
import { PHONIC_VOICE, PHONIC_VOICES, mintPhonicToken, phonicVoices } from "./phonic-service.js";

const URL = "http://127.0.0.1:8791/";
/** @param {() => Response} answer */
const answering = (answer) => /** @type {any} */ (vi.fn(async () => answer()));

describe("Phonic by way of the helper", () => {
    it("mints a token", async () => {
        const fetch = answering(() => Response.json({ token: "short" }));
        expect(await mintPhonicToken(URL, fetch)).toBe("short");
        expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:8791/phonic/token", {
            method: "POST", headers: { "content-type": "application/json" }, body: "{}", credentials: "omit",
        });
        await expect(mintPhonicToken(URL, answering(() => Response.json({})))).rejects.toThrow("without a token");
    });

    it("lists the account's voices, or says why not", async () => {
        const voices = [{ id: "ours", name: "Ours", description: "Calm" }];
        const fetch = answering(() => Response.json({ voices }));
        expect(await phonicVoices(URL, fetch)).toEqual(voices);
        expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:8791/phonic/voices", { method: "GET", headers: {}, credentials: "omit" });
        // a helper from before it could
        await expect(phonicVoices(URL, answering(() => Response.json({ error: "route" }, { status: 404 })))).rejects.toThrow("restart it");
        await expect(phonicVoices(URL, answering(() => Response.json({})))).rejects.toThrow("without Phonic's voices");
        await expect(phonicVoices(URL, answering(() => { throw new TypeError("offline"); }))).rejects.toThrow();
    });

    it("has standard voices to fall back on, its default among them", () => {
        expect(PHONIC_VOICES[0]).toBe(PHONIC_VOICE);
        expect(new Set(PHONIC_VOICES).size).toBe(PHONIC_VOICES.length);
    });
});
