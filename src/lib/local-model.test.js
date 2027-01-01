// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { LocalModel } from "./local-model.svelte.js";
import { DEFAULTS, getSettings, updateSettings } from "./settings.js";

beforeEach(() => {
    localStorage.clear();
    updateSettings(DEFAULTS);
});
const local = (name = "home") => new LocalModel(() => ({ name, busy: false, interrupted: false }));

it("offers the services set up in the settings, and changes to another's model", async () => {
    expect(local()).toMatchObject({ providers: [], current: "" });
    updateSettings({ routerKey: "sk-or", baseUrl: "http://localhost:1/v1", wire: "openai", endpointModel: "a" });
    const model = local();
    expect(model.providers.map(({ id }) => id)).toEqual(["openrouter", "custom"]);
    expect(model.current).toBe("openrouter:" + DEFAULTS.routerModel);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "llama3.2:3b" }] }));
    expect(await model.list("custom")).toMatchObject([{ id: "llama3.2:3b" }]);
    await model.choose("custom:llama3.2:3b");
    expect(getSettings("home")).toMatchObject({ accessMode: "custom", endpointModel: "llama3.2:3b", routerModel: DEFAULTS.routerModel });
    expect(getSettings("home.worker")).toEqual(getSettings("home"));
    expect(getSettings("another")).toEqual(getSettings());
    expect(getSettings().accessMode).toBe("openrouter");
    expect(local().current).toBe("custom:llama3.2:3b");
});

it("pins today's default independently and follows subsequent edits only after reset", async () => {
    updateSettings({ routerKey: "secret", routerModel: "alpha" });
    const model = local();
    expect(model.inherited).toBe(true);
    await model.choose("openrouter:alpha");
    expect(model.inherited).toBe(false);
    updateSettings({ routerModel: "beta" });
    expect(local().current).toBe("openrouter:alpha");
    expect(local("other").current).toBe("openrouter:beta");
    await local().choose(null);
    expect(local().inherited).toBe(true);
    updateSettings({ routerModel: "gamma" });
    expect(local().current).toBe("openrouter:gamma");
});

it("keeps an unavailable pin, without silently switching providers", async () => {
    updateSettings({ baseUrl: "http://localhost:1/v1", routerKey: "key" });
    await local().choose("custom:mine");
    updateSettings({ baseUrl: "" });
    expect(local()).toMatchObject({ available: false, current: "custom:mine" });
    expect(getSettings("home").accessMode).toBe("custom");
    await local().choose(null);
    expect(local().available).toBe(true);
});
