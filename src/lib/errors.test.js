import { describe, expect, it } from "vitest";
import { errorText, linkedParts } from "./errors.js";

describe("errorText", () => {
    it("is an error's message", () => {
        expect(errorText(new TypeError("no such file"))).toBe("no such file");
    });

    it("is anything else thrown, as a string", () => {
        expect(errorText("refused")).toBe("refused");
        expect(errorText(404)).toBe("404");
        expect(errorText(undefined)).toBe("undefined");
    });
});

describe('error text with links', () => {
    it('keeps a link apart, its sentence ending out of it', () => {
        expect(linkedParts('See and manage it at https://chatgpt.com/settings/usage.')).toEqual([
            { text: 'See and manage it at ' },
            { text: 'https://chatgpt.com/settings/usage', url: 'https://chatgpt.com/settings/usage' },
            { text: '.' },
        ])
    })

    it('leaves text without one whole, and an http link as text', () => {
        expect(linkedParts('the turn ended failed')).toEqual([{ text: 'the turn ended failed' }])
        expect(linkedParts('at http://127.0.0.1:8791 now')).toEqual([{ text: 'at http://127.0.0.1:8791 now' }])
    })
})
