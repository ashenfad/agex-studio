import { describe, expect, it } from "vitest";
import { SERVICES, serviceOf } from "./call-services.js";
import { DEFAULTS } from "./settings.js";

describe("the call services", () => {
    it("are found by the settings' choice, Nuance Live by default", () => {
        expect(SERVICES.map((service) => service.id)).toContain("nuance");
        expect(serviceOf(DEFAULTS).id).toBe("nuance");
        expect(serviceOf({ ...DEFAULTS, callService: "gone" })).toBe(SERVICES[0]);
    });
});
