import { describe, expect, it } from "vitest";
import { pairingRepo } from "./repo.js";

/** A fetch answering GraphQL with these repos (or `status`). */
function github(/** @type {any[]} */ repos, status = 200) {
    return /** @type {typeof fetch} */ (
        /** @type {unknown} */ (
            async () =>
                new Response(JSON.stringify(status === 200 ? { data: { viewer: { repositories: { nodes: repos } } } } : { message: "Bad credentials" }), { status })
        )
    );
}

const repo = (/** @type {string} */ name, { perm = "WRITE", priv = true, ready = true } = {}) => ({
    nameWithOwner: name,
    isPrivate: priv,
    viewerPermission: perm,
    defaultBranchRef: ready ? { name: "main" } : null,
});

describe("pairingRepo", () => {
    it("takes the one repo a token can write to", async () => {
        const out = await pairingRepo("t", { fetchImpl: github([repo("me/hub"), repo("me/other", { perm: "READ" })]) });
        expect(out).toEqual({ ok: true, repo: "me/hub", private: true });
    });

    it("asks which, when the token can write to several", async () => {
        const out = await pairingRepo("t", { fetchImpl: github([repo("me/a"), repo("me/hub")]) });
        expect(out.ok).toBe(false);
        if (!("choices" in out)) throw new Error("expected choices");
        expect(out.choices.map((c) => c.repo)).toEqual(["me/a", "me/hub"]);
    });

    it("checks a named repo, and says when it is empty", async () => {
        const fetchImpl = github([repo("me/a"), repo("me/empty", { ready: false })]);
        expect(await pairingRepo("t", { repo: "ME/A", fetchImpl })).toMatchObject({ ok: true, repo: "me/a" });
        expect(await pairingRepo("t", { repo: "me/empty", fetchImpl })).toMatchObject({ reason: "empty-repo" });
        expect(await pairingRepo("t", { repo: "me/zzz", fetchImpl })).toMatchObject({ reason: "not-found" });
    });

    it("says when the token can write nowhere, or is refused", async () => {
        expect(await pairingRepo("t", { fetchImpl: github([repo("me/a", { perm: "READ" })]) })).toMatchObject({ reason: "no-repos" });
        expect(await pairingRepo("t", { fetchImpl: github([], 401) })).toMatchObject({
            reason: "auth",
            message: "GitHub refused the token: check it, or make a new one.",
        });
    });
});
