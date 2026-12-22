// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { LocalModel } from "./local-model.svelte.js";
import { DEFAULTS, getSettings, updateSettings } from "./settings.js";

beforeEach(() => updateSettings(DEFAULTS));

it("offers the services set up in the settings, and changes to another's model", async () => {
    expect(new LocalModel()).toMatchObject({ providers: [], current: "" });
    updateSettings({ routerKey: "sk-or", baseUrl: "http://localhost:1/v1", wire: "openai", endpointModel: "a" });
    const model = new LocalModel();
    expect(model.providers.map(({ id }) => id)).toEqual(["openrouter", "custom"]);
    expect(model.current).toBe("openrouter:" + DEFAULTS.routerModel);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "llama3.2:3b" }] }));
    expect(await model.list("custom")).toMatchObject([{ id: "llama3.2:3b" }]);
    await model.choose("custom:llama3.2:3b");
    expect(getSettings()).toMatchObject({ accessMode: "custom", endpointModel: "llama3.2:3b", routerModel: DEFAULTS.routerModel });
    expect(new LocalModel().current).toBe("custom:llama3.2:3b");
});
