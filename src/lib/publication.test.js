import { describe, expect, it } from "vitest";
import { Publication } from "./publication.svelte.js";

const gist = { owner: "ada", id: "g1", slug: "prices", revision: "r1" };
const page = () => new Publication(async () => ({ ...gist, url: "", replaced: false, size: 1 }));

describe("a publish page", () => {
    it("asks again when what others would see changes", () => {
        const publication = page();
        publication.shape = "app";
        publication.understood = true;
        expect(publication.submit.disabled).toBe(true);
        publication.priors = { session: null, app: null };
        expect(publication.submit).toEqual({ label: "Publish", disabled: false });
        publication.shape = "current";
        expect(publication.understood).toBe(false);
        expect(publication.submit.disabled).toBe(true);
        publication.understood = true;
        publication.shape = "everything";
        expect(publication.understood).toBe(true);
        publication.understood = false;
        expect(publication.understood).toBe(false);
    });

    it("updates the link of what's chosen", () => {
        const publication = page();
        publication.priors = { session: gist, app: null };
        expect(publication.submit.label).toBe("Update link");
        publication.shape = "app";
        expect(publication.submit.label).toBe("Publish");
        publication.priors = { session: null, app: gist };
        expect(publication.submit.label).toBe("Update link");
        publication.shape = "everything";
        expect(publication.submit.label).toBe("Publish");
    });
});
