import { describe, expect, it } from "vitest";
import { askNote, sitesWords } from "./call-asks.js";

describe("what the persona is told when the agent asks", () => {
    it("names the sites, and says they can be allowed out loud when they can", () => {
        const ask = { kind: "sites", domains: ["github.com", "stripe.com"] };
        expect(askNote(ask)).toContain("github.com and stripe.com");
        expect(askNote(ask)).toContain("answer the card there");
        expect(askNote(ask, { byVoice: true })).toContain('saying "allow" and its name');
        expect(askNote(ask, { byVoice: true })).toContain("don't hand it off");
    });

    it("keeps keys, steps to confirm and handoffs on screen", () => {
        expect(askNote({ kind: "key", name: "STRIPE_KEY" })).toContain("never to say it aloud");
        expect(askNote({ kind: "confirm", step: "Pay $40 to Acme" })).toContain("Pay $40 to Acme");
        expect(askNote({ kind: "confirm", step: "Pay" })).toContain("Never confirm it for them");
        expect(askNote({ kind: "handoff", what: "a login" })).toContain("press Done on screen");
        expect(askNote({ kind: "go-on" })).toContain("on screen");
        expect(askNote({ kind: "something new" })).toContain("look at the screen");
    });

    it("lists sites as spoken", () => {
        expect(sitesWords(["a.com"])).toBe("a.com");
        expect(sitesWords(["a.com", "b.com", "c.com"])).toBe("a.com, b.com and c.com");
    });
});
