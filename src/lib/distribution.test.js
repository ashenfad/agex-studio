import { beforeEach, describe, expect, it, vi } from "vitest";

// the studio's sessions, by name, as its list shows them
const { sessions } = vi.hoisted(() => ({ sessions: /** @type {any[]} */ ([]) }));

vi.mock("./bundle.js", () => ({
    applyBundle: async () => {},
    bundleFileName: () => "app.agex",
    bundleMedia: async () => [],
    encodeBundle: async () => new Uint8Array(),
    putBundleMedia: async () => 0,
    readBundleHeader: () => ({ header: { format: 1, head: "h1", title: "Prices" } }),
}));
vi.mock("./gist.js", () => ({ fetchGistBundle: async () => {}, latestRevision: async () => {}, parseGistParam: () => null, publishGist: async () => {} }));
vi.mock("./snapshot.js", () => ({ snapshotBranch: async () => {} }));
vi.mock("./store.js", () => ({ PLANE: "studio", metaOf: async () => ({}), newName: () => "s-new", openStore: async () => ({}) }));
vi.mock("./studio.svelte.js", async () => {
    const { appKeyOf } = await import("./grants.svelte.js");
    return {
        studio: {
            sessions,
            refresh: async () => {},
            switchTo: async () => {},
            appKey: (/** @type {string} */ name) => appKeyOf(sessions.find((s) => s.name === name) ?? { name }),
            withWorkspace: async (/** @type {string} */ name, /** @type {any} */ fn) =>
                fn({
                    plane: () => ({ set: (/** @type {string} */ key, /** @type {any} */ value) => Object.assign(sessions.find((s) => s.name === name), { [key]: value }) }),
                    autoCommit: async () => {},
                }),
        },
    };
});

const { distribution } = await import("./distribution.svelte.js");
const { grants } = await import("./grants.svelte.js");

const gist = { owner: "ada", id: "g1", slug: "prices", revision: "r1", pinned: false };

describe("an import opened again from its gist", () => {
    beforeEach(() => {
        sessions.length = 0;
        for (const app of Object.keys(grants.models)) grants.revokeModel(app);
    });

    it("takes its grants to the app it now is", async () => {
        sessions.push({ name: "s-1", title: "Prices", source: { head: "h1" } });
        grants.allowModel("bundle:h1");

        const out = await distribution.importBundle(new Uint8Array(), { gist });
        expect(out).toEqual({ name: "s-1", existing: true });
        // nothing left behind to come back on a later import of the bundle
        expect(grants.models).toEqual({ "gist:ada/g1": true });
    });

    it("leaves the bundle's grants to another copy that is still the bundle", async () => {
        sessions.push({ name: "s-1", title: "Prices", source: { head: "h1" } }, { name: "s-2", title: "Prices", source: { head: "h1" } });
        grants.allowModel("bundle:h1");
        await distribution.importBundle(new Uint8Array(), { gist });
        expect(grants.models).toEqual({ "gist:ada/g1": true, "bundle:h1": true });
    });
});
