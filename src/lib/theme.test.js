// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { Theme } from "./theme.svelte.js";

function device(light) {
    const heard = new Map();
    const query = { matches: light, addEventListener: (_type, fn) => heard.set("scheme", fn) };
    const win = /** @type {any} */ ({ matchMedia: () => query, addEventListener: (type, fn) => heard.set(type, fn) });
    return { win, turn: (to) => heard.get("scheme")({ matches: to }), stored: (newValue) => heard.get("storage")({ key: "agex-theme", newValue }) };
}
const shown = () => document.documentElement.dataset.theme;

describe("the theme", () => {
    beforeEach(() => localStorage.clear());

    it("follows the device until the person chooses, and again when they say so", () => {
        const { win, turn } = device(true);
        const theme = new Theme(win);
        expect([shown(), theme.dark]).toEqual(["light", false]);
        turn(false);
        expect(shown()).toBe("dark");
        theme.choice = "light";
        expect(shown()).toBe("light");
        turn(false);
        expect(shown()).toBe("light");
        theme.choice = "system";
        expect(shown()).toBe("dark");
    });

    it("keeps the choice, and takes one made in another tab", () => {
        new Theme(device(false).win).choice = "light";
        const { win, stored } = device(false);
        const theme = new Theme(win);
        expect(theme.choice).toBe("light");
        stored("dark");
        expect([theme.choice, shown()]).toEqual(["dark", "dark"]);
        stored("nonsense");
        expect(theme.choice).toBe("system");
    });
});

describe("the colors of each theme", () => {
    const css = readFileSync("src/app.css", "utf8");
    /** @param {string} selector */
    const colors = (selector) => {
        const block = css.slice(css.indexOf(selector + " {")).split("}")[0];
        return Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map(([, name, hex]) => [name, hex]));
    };
    const light = (/** @type {string} */ hex) => {
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (/** @type {string} */ a, /** @type {string} */ b) => {
        const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };

    it.each([":root", ":root[data-theme='light']"])("read clearly on every ground: %s", (selector) => {
        const c = colors(selector);
        const weak = [];
        for (const ground of ["bg", "surface", "raised", "input-bg", "selected", "user-bubble"]) {
            for (const ink of ["text", "text-muted", "accent", "error", "caution", "warning", "success"]) {
                const ratio = contrast(c[ink], c[ground]);
                if (!(ratio >= 4.5)) weak.push(`${ink} on ${ground}: ${ratio.toFixed(2)}`);
            }
        }
        for (const ink of ["code-word", "code-text", "code-value", "code-name", "code-tag", "code-note", "code-type"]) {
            const ratio = contrast(c[ink], c.surface);
            if (!(ratio >= 4.5)) weak.push(`${ink} on surface: ${ratio.toFixed(2)}`);
        }
        expect(weak).toEqual([]);
    });
});
