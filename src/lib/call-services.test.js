import { expect, it } from "vitest";
import { chosen, offered, setupOf } from "./call-services.js";

it("chooses the service and persona in the settings, or the first there is", () => {
    const services = offered([{ id: "gpt-live" }, { id: "later" }, { id: "nuance", setups: [{ name: "a", description: "" }, { name: "b", description: "" }] }]);
    const settings = (/** @type {object} */ fields) => /** @type {any} */ ({ callService: "", callSetup: "", ...fields });
    expect(services.map(({ label }) => label)).toEqual(["OpenAI GPT-Live", "Nuance Live"]);
    expect(chosen(services, settings({ callService: "nuance" }))?.id).toBe("nuance");
    expect(chosen(services, settings({ callService: "phonic" }))?.id).toBe("gpt-live");
    expect(chosen([], settings({}))).toBeUndefined();
    expect(setupOf(services[1], settings({ callSetup: "b" }))).toBe("b");
    expect(setupOf(services[1], settings({ callSetup: "gone" }))).toBe("a");
});
