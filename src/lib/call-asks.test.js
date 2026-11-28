import { describe, expect, it } from "vitest";
import { askNote, onlyAllows, siteName, sitesWords, voiceApproval } from "./call-asks.js";

describe("a site's spoken name", () => {
    it("is the label before the public suffix", () => {
        expect(siteName("github.com")).toBe("github");
        expect(siteName("api.github.com")).toBe("github");
        expect(siteName("bbc.co.uk")).toBe("bbc");
        expect(siteName("news.ycombinator.com")).toBe("ycombinator");
        expect(siteName("localhost")).toBe("localhost");
    });
});

describe("allowing sites out loud", () => {
    const asked = ["github.com", "api.github.com", "stripe.com"];

    it("allows the sites a line names, with a verb that allows", () => {
        expect(voiceApproval("Allow GitHub.", asked)).toEqual(["github.com", "api.github.com"]);
        expect(voiceApproval("Yes, allow stripe dot com please", asked)).toEqual(["stripe.com"]);
        expect(voiceApproval("Approve github and stripe.", asked)).toEqual(["github.com", "api.github.com", "stripe.com"]);
        expect(voiceApproval("Allow news dot y combinator dot com", ["news.ycombinator.com"])).toEqual(["news.ycombinator.com"]);
    });

    it("allows nothing for another site whose name holds one asked for", () => {
        expect(voiceApproval("Allow notgithub.com.", asked)).toEqual([]);
        expect(voiceApproval("Allow notgithub dot com", asked)).toEqual([]);
        expect(voiceApproval("Allow evilstripe", asked)).toEqual([]);
        expect(voiceApproval("Allow git hub", asked)).toEqual(["github.com", "api.github.com"]);
    });

    it("allows nothing without a site named", () => {
        expect(voiceApproval("Allow it.", asked)).toEqual([]);
        expect(voiceApproval("Yes, go ahead.", asked)).toEqual([]);
    });

    it("allows nothing without a verb that allows", () => {
        expect(voiceApproval("Yes, GitHub is fine.", asked)).toEqual([]);
        expect(voiceApproval("What does it want GitHub for", asked)).toEqual([]);
    });

    it("allows nothing when the line negates or asks", () => {
        expect(voiceApproval("Don't allow GitHub.", asked)).toEqual([]);
        expect(voiceApproval("Do not allow stripe.", asked)).toEqual([]);
        expect(voiceApproval("No, I won't allow github", asked)).toEqual([]);
        expect(voiceApproval("Should I allow GitHub?", asked)).toEqual([]);
        expect(voiceApproval("Wait, allow GitHub", asked)).toEqual([]);
    });

    it("tells a line that only allows from one that asks for more, however short", () => {
        expect(onlyAllows("Yes, allow GitHub please.", ["github.com"])).toBe(true);
        expect(onlyAllows("Okay, you can allow both GitHub and Stripe now.", ["github.com", "stripe.com"])).toBe(true);
        expect(onlyAllows("Allow news dot y combinator dot com", ["news.ycombinator.com"])).toBe(true);
        expect(onlyAllows("Um, allow api.github.com.", ["api.github.com"])).toBe(true);
        expect(onlyAllows("Allow GitHub and make it blue.", ["github.com"])).toBe(false);
        expect(onlyAllows("Allow GitHub and then make the header blue.", ["github.com"])).toBe(false);
    });
});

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
