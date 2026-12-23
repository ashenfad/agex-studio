import { afterEach, describe, expect, it, vi } from "vitest";
import { githubFixture } from "../../../../scripts/github-fixture.mjs";
import { githubMailbox } from "./github.js";

const repo = "owner/pairing";
const token = "secret-token";
const identity = { id: crypto.randomUUID(), name: "💡 Desk" };
const offer = () => ({ id: crypto.randomUUID(), hubId: identity.id, sdp: "v=0\r\n", expires: Date.now() + 90_000 });
const box = fetch => githubMailbox({ repo, token, fetch });

afterEach(() => vi.useRealTimers());

describe("GitHub signaling", () => {
    it("creates a branch and exchanges only signaling data, revalidating cached polls", async () => {
        const gh = githubFixture();
        const calls = [];
        const hub = box(async (url, init) => {
            const response = await gh.fetch(url, init);
            calls.push({ url, init, status: response.status });
            return response;
        });
        const spoke = box(gh.fetch);
        await expect(spoke.discover()).rejects.toThrow(/Start the Hub/);
        await hub.publish({ ...identity, token });
        await hub.publish(identity);
        expect(await spoke.discover()).toEqual(identity);
        const request = offer();
        await spoke.offer({ ...request, token });
        expect(await hub.offers(identity.id)).toEqual([request]);
        expect(await hub.offers(identity.id)).toEqual([request]);
        expect(calls.at(-1).status).toBe(304);
        await hub.answer(request, "answer");
        expect(await spoke.waitAnswer(request)).toBe("answer");
        expect(await hub.offers(identity.id)).toEqual([]);
        await expect(hub.answer(request, "again")).rejects.toThrow(/already answered/);
        expect(gh.requests.filter(r => r.method === "PUT")).toHaveLength(3);
        for (const { url, init } of calls) {
            expect(url).not.toContain(token);
            expect(init).toMatchObject({
                credentials: "omit", redirect: "error", cache: "no-store", headers: { Authorization: "Bearer " + token },
            });
            if (init.method === "PUT") expect(atob(JSON.parse(init.body).content)).not.toContain(token);
        }
    });

    it("reapplies a conflicting Contents write without losing another device's offer", async () => {
        const gh = githubFixture();
        const hub = box(gh.fetch);
        await hub.publish(identity);
        const first = offer(), second = offer();
        await Promise.all([box(gh.fetch).offer(first), box(gh.fetch).offer(second)]);
        expect(await hub.offers(identity.id)).toEqual(expect.arrayContaining([first, second]));
        expect(gh.requests.filter(r => r.method === "PUT")).toHaveLength(4);
    });

    it("expires unanswered and answered requests even on 304, without polling forever", async () => {
        vi.useFakeTimers();
        const gh = githubFixture();
        const hub = box(gh.fetch);
        await hub.publish(identity);
        const left = offer(), right = offer();
        await hub.offer(left);
        await hub.offer(right);
        await hub.answer(right, "answer");
        expect(await hub.offers(identity.id)).toEqual([left]);
        const waiting = expect(hub.waitAnswer(left)).rejects.toThrow(/expired/);
        await vi.advanceTimersByTimeAsync(90_000);
        await waiting;
        expect(await hub.offers(identity.id)).toEqual([]);
        expect(gh.requests.at(-1).method).toBe("PUT");
        await expect(hub.answer(left, "too late")).rejects.toThrow(/expired/);
        await expect(hub.offer(left)).rejects.toThrow(/expired/);
    });

    it("rejects substituted and oversized offers, wrong Hubs, invalid files and full queues", async () => {
        const gh = githubFixture();
        const hub = box(gh.fetch);
        await hub.publish(identity);
        const request = offer();
        await hub.offer(request);
        await expect(hub.waitAnswer({ ...request, sdp: "changed" })).rejects.toThrow(/changed/);
        await expect(hub.offer(request)).rejects.toThrow(/Invalid/);
        await expect(hub.offer({ ...offer(), expires: Date.now() + 360_000 })).rejects.toThrow(/Invalid/);
        await expect(hub.offer({ ...offer(), sdp: "a".repeat(32 * 1024) })).rejects.toThrow(/Invalid/);
        await expect(hub.publish({ ...identity, id: crypto.randomUUID() })).rejects.toThrow(/right Hub/);
        for (let i = 0; i < 7; i++) await hub.offer(offer());
        await expect(hub.offer(offer())).rejects.toThrow(/full/);
        const corrupt = box(async () => Response.json({
            type: "file", encoding: "base64", content: btoa(token), size: token.length, sha: "a".repeat(40),
        }));
        await expect(corrupt.offers(identity.id)).rejects.toThrow(/^Invalid GitHub signaling file\.$/);
    });

    it("requires a private repository, including when its visibility changes before a write", async () => {
        vi.useFakeTimers();
        const gh = githubFixture();
        const hub = box(gh.fetch);
        await hub.publish(identity);
        gh.private = false;
        await expect(hub.publish(identity)).rejects.toThrow(/private/);
        await expect(hub.discover()).rejects.toThrow(/private/);
        await expect(hub.offer(offer())).rejects.toThrow(/private/);
        // One connection's requests share a look. The next one's look again.
        gh.private = true;
        await hub.discover();
        gh.private = false;
        vi.advanceTimersByTime(10_000);
        await expect(hub.offer(offer())).rejects.toThrow(/private/);
        expect(gh.requests.filter(r => r.method === "PUT")).toHaveLength(1);
        for (const repo of ["", "/./", "user/..", "owner/path?ref=tag", "owner/repo#slug"]) {
            expect(() => githubMailbox({ repo, token })).toThrow(/owner\/name/);
        }
        await expect(box(async () => { throw new Error(token); }).discover()).rejects.toThrow(/^Could not reach GitHub for signaling\.$/);
    });

    it("backs off the whole instance and respects primary and secondary limits", async () => {
        vi.useFakeTimers();
        const reset = Math.ceil(Date.now() / 1000) + 30;
        const fetch = vi.fn();
        const answers = (body, init) => fetch.mockImplementation(async () => new Response(body, init));
        answers(null, { status: 429, headers: { "Retry-After": "12" } });
        const hub = box(fetch);
        await expect(hub.discover()).rejects.toMatchObject({ retryAt: Date.now() + 12_000 });
        await expect(hub.offers(identity.id)).rejects.toThrow(/rate limit/);
        // The file and the repository, asked for together.
        expect(fetch).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(12_000);
        answers(null, { status: 403, headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(reset) } });
        await expect(hub.discover()).rejects.toMatchObject({ retryAt: reset * 1000 });
        vi.setSystemTime(reset * 1000);
        answers("secondary rate limit", { status: 403 });
        await expect(hub.discover()).rejects.toMatchObject({ retryAt: Date.now() + 60_000 });
    });

    it("answers an offer with one look at the repository, and writes from the copy just read", async () => {
        vi.useFakeTimers();
        const gh = githubFixture();
        const hub = box(gh.fetch), spoke = box(gh.fetch);
        await hub.publish(identity);
        vi.advanceTimersByTime(10_000);
        const since = () => gh.requests.splice(0).map(r => r.method + (r.path ? " file" : " repo")).sort();
        since();
        const request = offer();
        await spoke.discover();
        await spoke.offer(request);
        expect(since()).toEqual(["GET file", "GET repo", "PUT file"]);
        await hub.offers(identity.id);
        await hub.answer(request, "answer");
        expect(since()).toEqual(["GET file", "GET repo", "PUT file"]);
        expect(await spoke.waitAnswer(request)).toBe("answer");
    });

    it("reads again when the copy it wrote from is out of date", async () => {
        const gh = githubFixture();
        const hub = box(gh.fetch), first = box(gh.fetch), second = box(gh.fetch);
        await hub.publish(identity);
        await Promise.all([first.discover(), second.discover()]);
        const left = offer(), right = offer();
        await first.offer(left);
        await second.offer(right);
        expect(await hub.offers(identity.id)).toEqual([left, right]);
        // A Hub that hasn't seen an offer yet still answers it.
        const late = offer();
        await first.offer(late);
        await hub.answer(late, "answer");
        expect(await first.waitAnswer(late)).toBe("answer");
    });

    it("aborts answer polling immediately", async () => {
        vi.useFakeTimers();
        const gh = githubFixture();
        const hub = box(gh.fetch);
        const cancel = new AbortController();
        await hub.publish(identity);
        const request = offer();
        await hub.offer(request);
        const pending = expect(hub.waitAnswer(request, cancel.signal)).rejects.toMatchObject({ name: "AbortError" });
        await vi.advanceTimersByTimeAsync(500);
        cancel.abort();
        await pending;
        const count = gh.requests.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(gh.requests.length).toBe(count);
    });
});
