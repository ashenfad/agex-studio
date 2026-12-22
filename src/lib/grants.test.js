import { beforeEach, describe, expect, it, vi } from "vitest";
import { Grants, STORAGE_KEY, agentKeyOf, appKeyOf, isOwnApp, sessionsOf } from "./grants.svelte.js";

/** @type {Map<string, string>} */
let items;
beforeEach(() => {
    items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
});

describe("the apps allowed the model", () => {
    it("are kept, copied to a fork, and revoked", () => {
        const v = new Grants();
        v.allowModel("bundle:h1");
        v.copyApp("bundle:h1", "session:s1");
        v.copyApp("session:none", "session:s2");
        expect(new Grants().models).toEqual({ "bundle:h1": true, "session:s1": true });
        // another tab's change since isn't lost
        new Grants().allowModel("bundle:h2");
        v.revokeModel("bundle:h1");
        expect(new Grants().models).toEqual({ "session:s1": true, "bundle:h2": true });
        expect(v.modelAllowed("bundle:h1")).toBe(false);
    });

    it("drop what isn't a grant, and the keys once kept beside them", () => {
        items.set(STORAGE_KEY, JSON.stringify({
            entries: [{ id: "k-1", label: "Stripe", value: "sk_test_fake", origins: ["https://api.stripe.com"] }],
            grants: { "bundle:h1": { STRIPE_KEY: "k-1" } }, agentGrants: {}, models: { "bundle:h1": true, "bundle:h2": "yes" }, agentSites: { "agent:s1": ["marriott.com"] },
        }));
        const v = new Grants();
        expect(v.models).toEqual({ "bundle:h1": true });
        expect(v.sitesOf("s1")).toEqual(["marriott.com"]);
        expect(JSON.parse(items.get(STORAGE_KEY) ?? "")).toEqual({ models: { "bundle:h1": true }, agentSites: { "agent:s1": ["marriott.com"] } });
    });
});

describe("an app's key", () => {
    const gist = { owner: "ann", id: "abc123", slug: "prices", revision: "f".repeat(40), pinned: false };

    it("is its gist's for an app opened from one, its bundle's head for one from a bundle, else its session's", () => {
        expect(appKeyOf({ name: "s-1", source: { head: "h1", gist } })).toBe("gist:ann/abc123");
        expect(appKeyOf({ name: "s-2", source: { head: "h1" } })).toBe("bundle:h1");
        expect(appKeyOf({ name: "s-3" })).toBe("session:s-3");
        expect([isOwnApp("session:s-3"), isOwnApp("gist:ann/abc123"), isOwnApp("bundle:h1")]).toEqual([true, false, false]);
    });

    it("finds the sessions that are an app", () => {
        const sessions = [
            { name: "s-1", source: { head: "h1", gist } },
            { name: "s-2", source: { head: "h2", gist: { ...gist, revision: "e".repeat(40) } } },
            { name: "s-3" },
        ];
        expect(sessionsOf("gist:ann/abc123", sessions).map((s) => s.name)).toEqual(["s-1", "s-2"]);
        expect(sessionsOf("session:s-3", sessions).map((s) => s.name)).toEqual(["s-3"]);
        expect(sessionsOf("session:gone", sessions)).toEqual([]);
    });
});

describe("an agent's sites", () => {
    it("are granted to the session's agent, kept, and had by its delegates", () => {
        const v = new Grants();
        v.grantSites("s1", ["marriott.com", "https://www.hyatt.com/"]);
        expect(v.sitesOf("s1")).toEqual(["marriott.com", "hyatt.com"]);
        expect(v.sitesOf("s1.d1")).toEqual(["marriott.com", "hyatt.com"]);
        expect(new Grants().sitesOf("s1")).toEqual(["marriott.com", "hyatt.com"]);
        expect(v.sitesOf("s2")).toEqual([]);
    });

    it("add to what the agent has, a domain covering a subdomain granted before", () => {
        const v = new Grants();
        v.grantSites("s1", ["book.marriott.com", "ihg.com"]);
        v.grantSites("s1", ["marriott.com", "ihg.com"]);
        expect(v.sitesOf("s1")).toEqual(["ihg.com", "marriott.com"]);
    });

    it("refuses what isn't a domain, granting none", () => {
        const v = new Grants();
        expect(() => v.grantSites("s1", ["hyatt.com", "com"])).toThrow('"com" isn\'t a domain; name one like "marriott.com"');
        expect(v.sitesOf("s1")).toEqual([]);
    });

    it("are taken back one at a time or all at once", () => {
        const v = new Grants();
        v.grantSites("s1", ["marriott.com", "hyatt.com"]);
        v.revokeSites("s1", "marriott.com");
        expect(v.sitesOf("s1")).toEqual(["hyatt.com"]);
        v.revokeSites("s1");
        expect(v.sitesOf("s1")).toEqual([]);
        expect(v.agentSites).toEqual({});
    });

    it("go to a fork's agent, and go with a session forgotten, but not with a delegate", () => {
        const v = new Grants();
        v.grantSites("s1", ["marriott.com"]);
        v.grantSites("s2", ["hyatt.com"]);
        v.copySites("s1", "s2");
        expect(v.sitesOf("s2")).toEqual(["hyatt.com", "marriott.com"]);
        v.forgetAgent("s1.d1");
        expect(v.sitesOf("s1")).toEqual(["marriott.com"]);
        v.forgetAgent("s1");
        expect(v.sitesOf("s1")).toEqual([]);
    });

    it("drop what isn't a domain when read back", () => {
        items.set(STORAGE_KEY, JSON.stringify({ entries: [], agentSites: { "agent:s1": ["hyatt.com", "https://x.com", 7], nope: ["ihg.com"], "agent:s2": "ihg.com" } }));
        expect(new Grants().agentSites).toEqual({ "agent:s1": ["hyatt.com"] });
    });
});
