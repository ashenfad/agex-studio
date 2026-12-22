// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { LocalCalls } from "./local-calls.svelte.js";
import { updateSettings } from "./settings.js";

const URL = "http://127.0.0.1:8791";
beforeEach(() => {
    localStorage.clear();
    updateSettings({ openaiKey: "", callService: "nuance", callSetup: "builder" });
});

/** A helper that has the keys named. @param {{ phonic?: Response, nuance?: boolean }} has */
function helper({ phonic, nuance = false }) {
    localStorage.setItem("agex-studio-helper-keys", JSON.stringify({ [URL]: "paired" }));
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        const path = String(url).slice(URL.length);
        if (path === "/phonic/voices") return phonic ?? Response.json({ error: "no_key" }, { status: 503 });
        return Response.json(path === "/health" ? { key: nuance } : [{ name: "builder", description: "" }, { name: "tutor", description: "" }]);
    });
}
const ids = (/** @type {LocalCalls} */ calls) => calls.services.map(({ id }) => id);

it("asks nothing of a helper this browser isn't paired with", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    updateSettings({ openaiKey: " sk-mine " });
    const calls = new LocalCalls();
    await calls.look();
    expect(ids(calls)).toEqual(["gpt-live"]);
    expect(calls.open().name).toBe("Marin");
    expect(fetch).not.toHaveBeenCalled();
});

it("offers what the paired helper has keys for", async () => {
    helper({ nuance: true });
    const calls = new LocalCalls();
    expect(ids(calls)).toEqual([]);
    await calls.look();
    expect(ids(calls)).toEqual(["nuance"]);
    helper({ phonic: Response.json({ voices: [] }) });
    await calls.look();
    expect(ids(calls)).toEqual(["phonic"]);
    // Phonic trouble is for a call to tell. A helper that's gone has none.
    helper({ phonic: Response.json({ error: "unreachable" }, { status: 502 }) });
    await calls.look();
    expect(ids(calls)).toEqual(["phonic"]);
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed"));
    await calls.look();
    expect(ids(calls)).toEqual([]);
});
