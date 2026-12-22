import { describe, expect, it } from "vitest";
import { inputOf } from "../../../headless/browser/views.js";
import { PADDING, addressOf, keyOf, typed } from "./page-input.js";

const key = (key, more = {}) => ({ key, code: "", keyCode: 65, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, repeat: false, isComposing: false, ...more });
const mac = { mac: true };

describe("a key", () => {
    it("types, edits or stays the device's", () => {
        expect(keyOf(key("a"), "down", mac)).toMatchObject({ text: "a", modifiers: 0 });
        expect(keyOf(key("a"), "up", mac)).toMatchObject({ text: "" });
        expect(keyOf(key("Enter"), "down", mac)).toMatchObject({ text: "\r" });
        expect(keyOf(key("a", { metaKey: true }), "down", mac)).toMatchObject({ commands: ["selectAll"], text: "", modifiers: 4 });
        expect(keyOf(key("ArrowLeft", { altKey: true, shiftKey: true }), "down", mac).commands).toEqual(["moveWordLeftAndModifySelection"]);
        expect(keyOf(key("ArrowLeft", { ctrlKey: true }), "down", { mac: false }).commands).toEqual(["moveWordLeft"]);
        // the device's own, and what a paste brings as text
        for (const [name, more] of [["t", { metaKey: true }], ["v", { metaKey: true }], ["Shift", {}], ["Dead", {}], ["a", { isComposing: true }]]) expect(keyOf(key(name, more), "down", mac)).toBeNull();
        // what AltGr or a Mac's Option types
        expect(keyOf(key("@", { ctrlKey: true, altKey: true }), "down", { mac: false })).toMatchObject({ text: "@", modifiers: 0 });
        expect(keyOf(key("a"), "down", { mac: true, touch: true })).toBeNull();
        expect(keyOf(key("Enter"), "down", { mac: true, touch: true })).toMatchObject({ text: "\r" });
    });

    it("is one the Hub takes, whatever it is", () => {
        for (const name of ["a", "é", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Backspace", "Delete", "z", "y", "x"]) {
            for (const more of [{}, { shiftKey: true }, { metaKey: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true, shiftKey: true }, { altKey: true, shiftKey: true }]) {
                for (const device of [mac, { mac: false }]) {
                    const input = keyOf(key(name, more), "down", device);
                    if (input) expect(() => inputOf(input), JSON.stringify(input)).not.toThrow();
                }
            }
        }
    });
});

it("follows a touch keyboard's typing, corrections and backspace", () => {
    expect(typed(PADDING, PADDING + "h")).toEqual({ back: 0, text: "h" });
    expect(typed(PADDING + "teh", PADDING + "the ")).toEqual({ back: 2, text: "he " });
    expect(typed(PADDING, PADDING.slice(1))).toEqual({ back: 1, text: "" });
    expect(typed(PADDING + "a", PADDING + "a😀")).toEqual({ back: 0, text: "😀" });
    expect(typed(PADDING + "😀", PADDING)).toEqual({ back: 1, text: "" });
});

it("reads an address, or searches", () => {
    expect(addressOf("example.org")).toBe("https://example.org/");
    expect(addressOf("http://example.org/a?b")).toBe("https://example.org/a?b");
    expect(addressOf("news.ycombinator.com/item?id=1")).toBe("https://news.ycombinator.com/item?id=1");
    for (const words of ["hotels in lisbon", "what is 3.5", "localhost", "ann@example.org", "weather"]) expect(addressOf(words)).toContain("duckduckgo.com/?q=");
    expect(addressOf("  ")).toBeNull();
});
