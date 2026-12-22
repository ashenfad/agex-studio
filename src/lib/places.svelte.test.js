import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** @type {Record<string, string>} */
let kept;

beforeEach(() => {
    kept = {};
    vi.resetModules();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ key) => kept[key] ?? null,
        setItem: (/** @type {string} */ key, /** @type {string} */ value) => void (kept[key] = value),
        removeItem: (/** @type {string} */ key) => void delete kept[key],
    });
});
afterEach(() => vi.unstubAllGlobals());

/** @param {string} pathname @param {string} [search] */
async function opened(pathname, search = "") {
    const { Places } = await import("./places.svelte.js");
    const places = new Places();
    places.open({ pathname, search });
    return places;
}

it("opens at the place used last, this browser to begin with", async () => {
    const places = await opened("/");
    expect([places.current, places.local, places.hubStarted]).toEqual(["local", true, false]);
    places.show("hub");
    const next = await opened("/");
    // and leaves this browser's sessions alone until they're asked for
    expect([next.current, next.local, next.hubStarted]).toEqual(["hub", false, true]);
    next.show("local");
    expect(next.local).toBe(true);
    next.show("hub");
    expect(next.local).toBe(true);
});

it("takes the Hub's old address to the Hub, and a published link to this browser", async () => {
    expect((await opened("/hub/")).current).toBe("hub");
    expect((await opened("/run/", "?gist=someone/1/app")).current).toBe("local");
});

it("follows the Hub another tab connects or forgets", async () => {
    const places = await opened("/");
    expect(places.hasHub).toBe(false);
    kept["agex-paired-hub-name"] = "Desk";
    places.reread();
    expect([places.hasHub, places.hubStarted, places.hubName]).toEqual([true, true, "Desk"]);
    delete kept["agex-paired-hub-name"];
    places.show("hub");
    const { round } = places;
    places.forgotten();
    expect([places.hasHub, places.current, places.round]).toEqual([false, "local", round + 1]);
});
