import { GithubError } from "@agex-ts/kvgit/github";
import { describe, expect, it } from "vitest";
import { RateHold, connectSync, describe as describeFailure, heldRemote, preferredRepo } from "./sync-connect.js";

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

describe("connectSync", () => {
    it("takes the one repo a token can write to", async () => {
        const out = await connectSync("t", { fetchImpl: github([repo("me/agex-sync"), repo("me/other", { perm: "READ" })]) });
        expect(out).toEqual({ ok: true, repo: "me/agex-sync", private: true });
    });

    it("asks which, when the token can write to several", async () => {
        const out = await connectSync("t", { fetchImpl: github([repo("me/a"), repo("me/agex-sync")]) });
        expect(out.ok).toBe(false);
        if (!("choices" in out)) throw new Error("expected choices");
        expect(out.choices.map((c) => c.repo)).toEqual(["me/a", "me/agex-sync"]);
        expect(preferredRepo(out.choices)).toBe("me/agex-sync");
    });

    it("checks a named repo, and says when it is empty", async () => {
        const fetchImpl = github([repo("me/a"), repo("me/empty", { ready: false })]);
        expect(await connectSync("t", { repo: "ME/A", fetchImpl })).toMatchObject({ ok: true, repo: "me/a" });
        expect(await connectSync("t", { repo: "me/empty", fetchImpl })).toMatchObject({ reason: "empty-repo" });
        expect(await connectSync("t", { repo: "me/zzz", fetchImpl })).toMatchObject({ reason: "not-found" });
    });

    it("says when the token can write nowhere, or is refused", async () => {
        expect(await connectSync("t", { fetchImpl: github([repo("me/a", { perm: "READ" })]) })).toMatchObject({ reason: "no-repos" });
        expect(await connectSync("t", { fetchImpl: github([], 401) })).toMatchObject({
            reason: "auth",
            message: "GitHub refused the token: check it, or make a new one.",
        });
    });

    it("prefers a private repo when none is named agex-sync", () => {
        expect(preferredRepo([{ repo: "me/pub", private: false, ready: true }, { repo: "me/priv", private: true, ready: true }])).toBe("me/priv");
    });
});

describe("a sync failure, as the person reads it", () => {
    it("names the wait a rate limit gives, in whole minutes", () => {
        expect(describeFailure(new GithubError("rate-limit", 403, "limited", "", 90_000))).toBe(
            "GitHub is rate-limiting requests: sync waits about 2 minutes, then tries again.",
        );
        expect(describeFailure(new GithubError("rate-limit", 403, "limited", "", 30_000))).toBe(
            "GitHub is rate-limiting requests: sync waits about a minute, then tries again.",
        );
        expect(describeFailure(new GithubError("rate-limit", 403, "limited"))).toBe("GitHub is rate-limiting requests: sync will try again later.");
    });

    it("says a push too slow to arrive is the connection's", () => {
        expect(describeFailure(new GithubError("too-large", 499, "dropped"))).toBe(
            "A push couldn't reach GitHub in time: this connection is too slow for it now. Sync will try again later.",
        );
    });
});

describe("RateHold", () => {
    it("holds for the wait a rate limit names, and lets go when it's over", () => {
        const hold = new RateHold();
        expect(hold.left(1_000)).toBe(0);
        expect(hold.note(new GithubError("rate-limit", 429, "limited", "", 120_000), 1_000)).toBe(true);
        expect(hold.left(61_000)).toBe(60_000);
        expect(hold.left(121_000)).toBe(0);
    });

    it("keeps the later end when two waits overlap", () => {
        const hold = new RateHold();
        hold.note(new GithubError("rate-limit", 429, "limited", "", 120_000), 0);
        hold.note(new GithubError("rate-limit", 429, "limited", "", 10_000), 50_000);
        expect(hold.left(60_000)).toBe(60_000);
    });

    it("ignores every other failure, and a rate limit that names no wait", () => {
        const hold = new RateHold();
        for (const e of [new GithubError("rate-limit", 403, "limited"), new GithubError("network", 0, "offline"), new Error("boom"), "text"]) {
            expect(hold.note(e, 0)).toBe(false);
        }
        expect(hold.left(0)).toBe(0);
    });

    it("fails a sync tried during the hold as a rate limit naming what's left", () => {
        const hold = new RateHold();
        hold.note(new GithubError("rate-limit", 429, "limited", "", 300_000), 0);
        const e = hold.error(60_000);
        expect(e).toBeInstanceOf(GithubError);
        expect(e.kind).toBe("rate-limit");
        expect(e.retryAfterMs).toBe(240_000);
        expect(describeFailure(e)).toBe("GitHub is rate-limiting requests: sync waits about 4 minutes, then tries again.");
    });
});

describe("RateHold across tabs", () => {
    it("holds every tab that shares where the deadline is kept", () => {
        let kept = 0;
        const shared = { read: () => kept, write: (/** @type {number} */ until) => void (kept = until) };
        const one = new RateHold(shared);
        const other = new RateHold(shared);
        one.note(new GithubError("rate-limit", 429, "limited", "", 120_000), 0);
        expect(other.left(30_000)).toBe(90_000);
        expect(other.error(30_000).retryAfterMs).toBe(90_000);
    });

    it("keeps the later deadline when another tab's is later", () => {
        let kept = 500_000;
        const hold = new RateHold({ read: () => kept, write: (until) => void (kept = until) });
        hold.note(new GithubError("rate-limit", 429, "limited", "", 60_000), 0);
        expect(kept).toBe(500_000);
        expect(hold.left(0)).toBe(500_000);
    });

    it("reads an unreadable deadline as none", () => {
        const hold = new RateHold({ read: () => Number.NaN });
        expect(hold.left(0)).toBe(0);
    });
});

describe("heldRemote", () => {
    /** A remote whose methods count their calls, reading a private field
     *  as kvgit's PackRemote does. */
    class Remote {
        #name = "repo";
        calls = 0;
        /** @type {unknown} */ fail = null;
        get id() {
            return this.#name;
        }
        async listRefs() {
            this.calls++;
            if (this.fail) throw this.fail;
            return [this.#name];
        }
        async *fetch() {
            this.calls++;
            yield 1;
            if (this.fail) throw this.fail;
            yield 2;
        }
    }
    const limited = () => new GithubError("rate-limit", 429, "limited", "", 120_000);

    it("passes calls and properties through while nothing holds", async () => {
        const inner = new Remote();
        const remote = heldRemote(inner, new RateHold(), () => {});
        expect(remote.id).toBe("repo");
        expect(await remote.listRefs()).toEqual(["repo"]);
        const got = [];
        for await (const x of remote.fetch()) got.push(x);
        expect(got).toEqual([1, 2]);
        expect(remote).toBeInstanceOf(Remote);
    });

    it("notes a rate limit a call meets, then refuses every call before it reaches the remote", async () => {
        const inner = new Remote();
        const hold = new RateHold();
        /** @type {unknown[]} */
        const failed = [];
        const remote = heldRemote(inner, hold, (e) => {
            failed.push(e);
            hold.note(e);
        });
        inner.fail = limited();
        await expect(remote.listRefs()).rejects.toBe(inner.fail);
        expect(failed).toEqual([inner.fail]);
        expect(hold.left()).toBeGreaterThan(0);
        inner.fail = null;
        const before = inner.calls;
        await expect(remote.listRefs()).rejects.toMatchObject({ kind: "rate-limit" });
        await expect(remote.fetch().next()).rejects.toMatchObject({ kind: "rate-limit" });
        expect(inner.calls).toBe(before);
    });

    it("notes a failure partway through a fetch", async () => {
        const inner = new Remote();
        /** @type {unknown[]} */
        const failed = [];
        const remote = heldRemote(inner, new RateHold(), (e) => failed.push(e));
        inner.fail = limited();
        const got = [];
        await expect(async () => {
            for await (const x of remote.fetch()) got.push(x);
        }).rejects.toBe(inner.fail);
        expect(got).toEqual([1]);
        expect(failed).toEqual([inner.fail]);
    });
});
