import { beforeEach, describe, expect, it, vi } from "vitest";
import { HIDDEN, NOT_ALLOWED, NeedsAsk } from "./app-needs-ask.svelte.js";
import { noNeeds } from "./app-needs.js";
import { Grants } from "./grants.svelte.js";

beforeEach(() => {
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (/** @type {string} */ k) => items.get(k) ?? null,
        setItem: (/** @type {string} */ k, /** @type {string} */ v) => items.set(k, String(v)),
        removeItem: (/** @type {string} */ k) => items.delete(k),
    });
});

const STRIPE = "https://api.stripe.com";
const FAKE = "sk_test_fake_0123456789";
const stripe = { name: "STRIPE_KEY", origins: [STRIPE], header: "Authorization", why: "to look up prices" };
const weather = { name: "WEATHER_KEY", origins: ["https://api.weather.test"], header: "X-Api-Key", why: "for the forecast" };
/** @type {import("./app-needs.js").AppNeeds} */
const needs = { model: true, secrets: [stripe, weather] };
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Asking, in a fresh page. */
function fresh() {
    const grants = new Grants();
    return { grants, ask: new NeedsAsk(grants) };
}

describe("asking for the model", () => {
    it("asks an app from elsewhere once, then remembers, in a fresh page too", async () => {
        const { ask } = fresh();
        const first = ask.allowModel("s1", "gist:ann/abc", needs, { ask: true });
        await settle();
        expect(ask.asking.s1).toMatchObject({ appKey: "gist:ann/abc", needs, own: false, model: true });
        ask.answer("s1", {});
        await expect(first).resolves.toBeUndefined();
        expect(ask.asking.s1).toBeUndefined();
        await ask.allowModel("s1", "gist:ann/abc", needs, { ask: true, prompt: false });
        // another session of the same app, in a new page
        const again = fresh();
        await again.ask.allowModel("s2", "gist:ann/abc", needs, { ask: true, prompt: false });
        expect(again.grants.modelAllowed("gist:ann/abc")).toBe(true);
    });

    it("doesn't ask for the person's own app", async () => {
        const { ask, grants } = fresh();
        await ask.allowModel("s1", "session:s1", needs, { ask: false });
        expect(ask.asking.s1).toBeUndefined();
        expect(grants.modelAllowed("session:s1")).toBe(false);
    });

    it("asks an app that doesn't declare it all the same", async () => {
        const { ask } = fresh();
        const first = ask.allowModel("s1", "bundle:h1", noNeeds(), { ask: true });
        await settle();
        expect(ask.asking.s1).toMatchObject({ model: true, needs: { model: false, secrets: [] } });
        ask.answer("s1", {});
        await first;
    });

    it("refuses a hidden test rather than asking", async () => {
        const { ask } = fresh();
        await expect(ask.allowModel("s1", "bundle:h1", needs, { ask: true, prompt: false })).rejects.toThrow(HIDDEN);
        expect(ask.asking.s1).toBeUndefined();
    });

    it("refuses the calls waiting on Don't allow, and later ones this page, without asking", async () => {
        const { ask } = fresh();
        const one = ask.allowModel("s1", "bundle:h1", needs, { ask: true });
        const two = ask.allowModel("s1", "bundle:h1", needs, { ask: true });
        await settle();
        ask.answer("s1", null);
        await expect(one).rejects.toThrow(NOT_ALLOWED);
        await expect(two).rejects.toThrow(NOT_ALLOWED);
        await expect(ask.allowModel("s1", "bundle:h1", needs, { ask: true })).rejects.toThrow(NOT_ALLOWED);
        expect(ask.asking.s1).toBeUndefined();
        // a new page asks again: a no isn't kept
        const again = fresh();
        void again.ask.allowModel("s1", "bundle:h1", needs, { ask: true }).catch(() => {});
        await settle();
        expect(again.ask.asking.s1).toBeDefined();
    });

    it("stops waiting when a call aborts, the question taken back once none waits", async () => {
        const { ask, grants } = fresh();
        const a = new AbortController();
        const b = new AbortController();
        const one = ask.allowModel("s1", "bundle:h1", needs, { ask: true, signal: a.signal });
        const two = ask.allowModel("s1", "bundle:h1", needs, { ask: true, signal: b.signal });
        await settle();
        a.abort(new Error("gone one"));
        await expect(one).rejects.toThrow("gone one");
        expect(ask.asking.s1).toBeDefined();
        b.abort(new Error("gone two"));
        await expect(two).rejects.toThrow("gone two");
        expect(ask.asking.s1).toBeUndefined();
        expect(grants.modelAllowed("bundle:h1")).toBe(false);
        // nothing was said: the next call asks afresh
        const three = ask.allowModel("s1", "bundle:h1", needs, { ask: true });
        await settle();
        ask.answer("s1", {});
        await three;
    });

    it("refuses a call waiting when the session is forgotten", async () => {
        const { ask } = fresh();
        const waiting = ask.allowModel("s1", "bundle:h1", needs, { ask: true });
        const key = ask.secretFor("s1", "bundle:h1", needs, stripe);
        await settle();
        ask.forget("s1");
        await expect(waiting).rejects.toThrow("session was deleted");
        await expect(key).resolves.toBeNull();
        expect(ask.asking.s1).toBeUndefined();
    });
});

describe("asking for a key", () => {
    it("holds the key typed for this page alone, and doesn't ask again", async () => {
        const { ask, grants } = fresh();
        const key = ask.secretFor("s1", "session:s1", needs, stripe);
        await settle();
        // the person's own app: the model is theirs already
        expect(ask.asking.s1).toMatchObject({ own: true, appKey: "session:s1" });
        ask.answer("s1", { STRIPE_KEY: ` ${FAKE} ` });
        await expect(key).resolves.toBe(FAKE);
        await expect(ask.secretFor("s1", "session:s1", needs, stripe, { prompt: false })).resolves.toBe(FAKE);
        expect(grants.modelAllowed("session:s1")).toBe(false);
        // no other session's app has it, nor the next page
        expect(ask.keyFor("s2", stripe)).toBeNull();
        expect(fresh().ask.keyFor("s1", stripe)).toBeNull();
        expect(JSON.stringify(localStorage.getItem("agex-studio-vault"))).not.toContain(FAKE);
        ask.forget("s1");
        expect(ask.keyFor("s1", stripe)).toBeNull();
    });

    it("gives it only for the origins the person was asked about", async () => {
        const { ask } = fresh();
        const key = ask.secretFor("s1", "session:s1", needs, stripe);
        await settle();
        ask.answer("s1", { STRIPE_KEY: FAKE });
        await key;
        const wider = { ...stripe, origins: [STRIPE, "https://elsewhere.test"] };
        expect(ask.keyFor("s1", wider)).toBeNull();
        const again = ask.secretFor("s1", "session:s1", { model: false, secrets: [wider] }, wider);
        await settle();
        expect(ask.asking.s1).toBeDefined();
        ask.answer("s1", { STRIPE_KEY: FAKE });
        await expect(again).resolves.toBe(FAKE);
    });

    it("gives null when the person doesn't allow, or leaves the key blank, and doesn't ask again this page", async () => {
        const { ask, grants } = fresh();
        const both = [ask.secretFor("s1", "bundle:h1", needs, stripe), ask.secretFor("s1", "bundle:h1", needs, weather)];
        await settle();
        ask.answer("s1", null);
        await expect(Promise.all(both)).resolves.toEqual([null, null]);
        await expect(ask.secretFor("s1", "bundle:h1", needs, stripe)).resolves.toBeNull();
        expect(ask.asking.s1).toBeUndefined();

        // Allow, with Stripe's key and none for the weather
        const key = ask.secretFor("s2", "bundle:h2", needs, stripe);
        await settle();
        ask.answer("s2", { STRIPE_KEY: FAKE, WEATHER_KEY: " " });
        await expect(key).resolves.toBe(FAKE);
        expect(grants.modelAllowed("bundle:h2")).toBe(true);
        await expect(ask.secretFor("s2", "bundle:h2", needs, weather)).resolves.toBeNull();
        expect(ask.asking.s2).toBeUndefined();
    });

    it("gives null without asking when nobody is looking, or the app doesn't declare the key", async () => {
        const { ask } = fresh();
        await expect(ask.secretFor("s1", "session:s1", needs, stripe, { prompt: false })).resolves.toBeNull();
        await expect(ask.secretFor("s1", "session:s1", noNeeds(), stripe)).resolves.toBeNull();
        expect(ask.asking.s1).toBeUndefined();
    });

    it("shares one question with the calls waiting, the model asked for once one needs it", async () => {
        const { ask } = fresh();
        const declared = { model: false, secrets: [stripe] };
        const key = ask.secretFor("s1", "bundle:h1", declared, stripe);
        await settle();
        expect(ask.asking.s1?.model).toBe(false);
        const model = ask.allowModel("s1", "bundle:h1", declared, { ask: true });
        const again = ask.secretFor("s1", "bundle:h1", declared, stripe);
        await settle();
        expect(ask.asking.s1?.model).toBe(true);
        ask.answer("s1", { STRIPE_KEY: FAKE });
        await expect(Promise.all([key, model, again])).resolves.toEqual([FAKE, undefined, FAKE]);
    });
});

it("the person's no stands over another tab's yes while the panel is open", async () => {
    const { ask, grants } = fresh();
    const model = ask.allowModel("s1", "gist:ann/abc", needs, { ask: true }).catch((e) => e);
    const key = ask.secretFor("s1", "gist:ann/abc", needs, stripe);
    await settle();
    grants.allowModel("gist:ann/abc");
    ask.answer("s1", null);
    expect((await model).message).toBe(NOT_ALLOWED);
    expect(await key).toBeNull();
});
