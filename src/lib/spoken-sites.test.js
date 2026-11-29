import { describe, expect, it } from "vitest";
import { onlyAllows, siteName, spokenNames, voiceApproval } from "./spoken-sites.js";

describe("a site's spoken name", () => {
    it("is the label before the public suffix", () => {
        expect(siteName("github.com")).toBe("github");
        expect(siteName("api.github.com")).toBe("github");
        expect(siteName("bbc.co.uk")).toBe("bbc");
        expect(siteName("news.ycombinator.com")).toBe("ycombinator");
        expect(siteName("a.co.il")).toBe("a");
        expect(siteName("myapp.github.io")).toBe("myapp");
        expect(siteName("localhost")).toBe("");
    });

    it("is said by each site's own name, or its whole domain where two share one", () => {
        expect(spokenNames(["github.com", "api.github.com", "stripe.com"])).toEqual(["github", "stripe"]);
        expect(spokenNames(["example.com", "example.org"])).toEqual(["example.com", "example.org"]);
        expect(spokenNames(["localhost"])).toEqual(["localhost"]);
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

    it("names sites by the full public suffix list, never by a suffix's label", () => {
        expect(voiceApproval("Allow co.", ["a.co.il", "b.co.il"])).toEqual([]);
        expect(voiceApproval("Allow a.", ["a.co.il", "b.co.il"])).toEqual(["a.co.il"]);
        expect(voiceApproval("Allow myapp.", ["myapp.github.io", "github.com"])).toEqual(["myapp.github.io"]);
    });

    it("allows a name two sites share by their whole domains only", () => {
        expect(voiceApproval("Allow example.", ["example.com", "example.org"])).toEqual([]);
        expect(voiceApproval("Allow example dot com.", ["example.com", "example.org"])).toEqual(["example.com"]);
        expect(voiceApproval("Allow localhost.", ["localhost"])).toEqual(["localhost"]);
    });

    it("allows every site asked for with \"allow all\", as the card's Allow does", () => {
        const many = ["airbnb.com", "vrbo.com", "booking.com", "expedia.com", "vacasa.com"];
        for (const line of ["Allow all.", "Allow them all, please.", "Yes, allow all of them.", "Approve everything.", "Go ahead and allow every site."]) {
            expect(voiceApproval(line, many)).toEqual(many);
            expect(onlyAllows(line, many)).toBe(true);
        }
    });

    it("allows nothing at once when the line makes an exception, negates, asks, or only ends on \"all\"", () => {
        const many = ["airbnb.com", "vrbo.com", "booking.com", "expedia.com"];
        expect(voiceApproval("Allow all except Expedia.", many)).toEqual([]);
        expect(voiceApproval("Allow them all but Booking.", many)).toEqual([]);
        expect(voiceApproval("Allow everything other than Vrbo.", many)).toEqual([]);
        expect(voiceApproval("Don't allow all.", many)).toEqual([]);
        expect(voiceApproval("Should I allow them all?", many)).toEqual([]);
        expect(voiceApproval("Allow Airbnb, that's all.", many)).toEqual(["airbnb.com"]);
        // exclusions however they're worded, and qualifiers it can't read, fail closed
        for (const line of ["Allow all excluding Expedia.", "Allow all minus Expedia.", "Allow all save Expedia.", "Allow all, skip Expedia.", "Allow all of the rentals."]) {
            expect(voiceApproval(line, many)).toEqual([]);
        }
    });

    it("allows nothing for a question its transcript left without a \"?\"", () => {
        const many = ["airbnb.com", "vrbo.com", "booking.com", "expedia.com"];
        for (const line of ["Can I allow all", "Could you allow all", "Should we allow them all", "Do I allow everything", "What if I allow all", "How do I allow all", "If you allow all", "Should we allow Airbnb"]) {
            expect(voiceApproval(line, many)).toEqual([]);
        }
        // a statement with the same words still allows
        expect(voiceApproval("You can allow all.", many)).toEqual(many);
        expect(voiceApproval("We can allow Airbnb.", many)).toEqual(["airbnb.com"]);
    });

    it("allows only the site named when \"all\" qualifies it", () => {
        const many = ["airbnb.com", "vrbo.com", "booking.com", "expedia.com"];
        expect(voiceApproval("Allow every Airbnb site.", many)).toEqual(["airbnb.com"]);
        expect(voiceApproval("Allow all Airbnb and Vrbo sites.", many)).toEqual(["airbnb.com", "vrbo.com"]);
    });

    it("allows nothing for a named site said with an exception", () => {
        const many = ["airbnb.com", "vrbo.com", "booking.com", "expedia.com"];
        expect(voiceApproval("Allow Airbnb except Expedia.", many)).toEqual([]);
        expect(voiceApproval("Allow Airbnb, excluding Expedia.", many)).toEqual([]);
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
