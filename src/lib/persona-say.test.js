import { afterEach, describe, expect, it, vi } from "vitest";
import { NO_CALL, SAID, liveCall } from "./persona-bridge.js";
import { SAY_MAX, sayTool, unsayable } from "./persona-say.js";

afterEach(() => {
    liveCall.bridge = null;
});

const session = /** @type {any} */ ({ name: "s1", say: async () => {}, watchTurns: () => () => {} });

/** A bridge that keeps what it was given. */
function liveBridge() {
    const speak = vi.fn(() => SAID);
    liveCall.bridge = /** @type {any} */ ({ speak });
    return speak;
}

describe("say", () => {
    it("hands speakable words to the call's bridge", async () => {
        const speak = liveBridge();
        const out = await sayTool(session).call({ text: "Your **clock** is ready: it ticks." });
        expect(out).toEqual({ text: SAID, images: [], isError: false });
        expect(speak).toHaveBeenCalledWith(session, "Your clock is ready: it ticks.");
    });

    it("says nothing once the call has ended, and says so", async () => {
        const out = await sayTool(session).call({ text: "Done." });
        expect(out).toEqual({ text: NO_CALL, images: [], isError: false });
    });

    it("refuses what only reads well, saying why", async () => {
        const speak = liveBridge();
        const refused = async (/** @type {unknown} */ text) => (await sayTool(session).call({ text })).isError;
        expect(await refused(undefined)).toBe(true);
        expect(await refused("  ")).toBe(true);
        expect(await refused("x".repeat(SAY_MAX + 1))).toBe(true);
        expect(await refused("Run ```npm i``` first.")).toBe(true);
        expect(await refused("It's at https://example.com now.")).toBe(true);
        expect(await refused("I changed app/index.html.")).toBe(true);
        expect(await refused("Готово.")).toBe(true);
        expect(speak).not.toHaveBeenCalled();
    });

    it("lets plain English through, accents and all", () => {
        expect(unsayable("Done: the café menu and/or the timer, at 10:30, 3.5 seconds.")).toBeNull();
        expect(unsayable("Too long?")).toBeNull();
    });
});
