import { createHash } from "node:crypto";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { GithubClient, PackRemote, gitBlobSha1 } from "@agex-ts/kvgit/github";
import { FakeGithub } from "@agex-ts/kvgit/github/fake";
import { beforeEach, describe, expect, it } from "vitest";
import { MEDIA_BRANCH, MediaBranchRemote, UPDATE_TRIES, noUses, parseUses, usesText } from "./media-sync.js";

/** The fake's repository id. */
const REPO_ID = "R_1";
const REF = `refs/heads/${MEDIA_BRANCH}`;

/** The `n`th image: each one different. */
const nth = (/** @type {number} */ n) => Uint8Array.from({ length: 2000 }, (_, i) => (i * 13 + n) % 256);
const shaOf = (/** @type {number} */ n) => createHash("sha256").update(nth(n)).digest("hex");
/** Image `n`'s bytes, by its SHA-256, for images 0-19. */
const local = new Map(Array.from({ length: 20 }, (_, n) => [shaOf(n), nth(n)]));
const images = async (/** @type {string} */ sha256) => local.get(sha256) ?? null;

const dec = new TextDecoder();

/** @param {unknown} body */
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/**
 * The media branch's read as GitHub answers it, from the fake's refs and
 * commits: the fake answers the queries kvgit's transport sends, and not
 * this one. `truncate` cuts `uses.json`'s text short, as GitHub does a
 * large file's.
 *
 * @param {FakeGithub} gh @param {Record<string, unknown>} vars @param {boolean} truncate
 */
async function answerRead(gh, vars, truncate) {
    const oid = gh.refs.get(/** @type {string} */ (vars.q));
    if (oid === undefined) return json({ data: { repository: { id: REPO_ID, ref: null } } });
    const commit = /** @type {NonNullable<ReturnType<typeof gh.commits.get>>} */ (gh.commits.get(oid));
    const errors = [];
    const notFound = (/** @type {string} */ field, /** @type {string} */ path) => ({ type: "NOT_FOUND", path: ["repository", "ref", "target", field], message: `Could not resolve file for path '${path}'.` });
    const usesBytes = commit.files.get("uses.json");
    let uses = null;
    if (usesBytes === undefined) errors.push(notFound("uses", "uses.json"));
    else {
        const text = dec.decode(usesBytes);
        uses = { oid: await gitBlobSha1(usesBytes), object: truncate ? { text: text.slice(0, 10), isTruncated: true } : { text, isTruncated: false } };
    }
    const entries = [];
    for (const [path, bytes] of commit.files) {
        if (path.startsWith("media/")) entries.push({ name: path.slice("media/".length), oid: await gitBlobSha1(bytes) });
    }
    if (entries.length === 0) errors.push(notFound("media", "media"));
    const target = { oid, tree: { oid: commit.tree }, uses, media: entries.length === 0 ? null : { object: { entries } } };
    return json({ data: { repository: { id: REPO_ID, ref: { target } } }, ...(errors.length > 0 && { errors }) });
}

/**
 * A client on `gh` that also answers the media branch's read.
 * `loseAnswers`: how many `updateRefs` answers are lost on the way back
 * (applied, then a 502).
 *
 * @param {FakeGithub} gh
 * @param {{ truncate?: boolean, loseAnswers?: number }} [opts]
 */
function clientOn(gh, opts = {}) {
    let lose = opts.loseAnswers ?? 0;
    /** @type {typeof fetch} */
    const fetchImpl = async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/graphql")) {
            const { query, variables } = JSON.parse(await request.clone().text());
            if (query.includes("query MediaBranch")) return answerRead(gh, variables, opts.truncate ?? false);
            if (query.includes("updateRefs(") && lose > 0) {
                lose -= 1;
                await gh.fetch(request);
                return new Response("", { status: 502 });
            }
        }
        return gh.fetch(request);
    };
    return new GithubClient({ token: "tok", repo: gh.repo, fetchImpl, maxRetries: 0, writeIntervalMs: 0, sleeper: async () => {} });
}

/** @type {FakeGithub} */
let gh;
beforeEach(() => {
    gh = new FakeGithub();
});

/** An edit setting session `name`'s entry. @param {string} name @param {string} head @param {number[]} media */
const set = (name, head, media) => (/** @type {import("./media-sync.js").Uses} */ uses) => {
    uses.sessions[name] = { head, media: media.map(shaOf) };
    return uses;
};

/** The images the branch holds, by number. */
const held = () =>
    gh
        .filesAt(MEDIA_BRANCH)
        .filter((p) => p.startsWith("media/"))
        .map((p) => [...local.keys()].indexOf(p.slice("media/".length)))
        .sort((a, b) => a - b);

/** How many blobs were uploaded. */
const uploads = () => gh.calls.filter((c) => c.kind === "rest" && c.detail === "blob").length;

describe("uses.json", () => {
    it("reads what it writes, sessions sorted and each one's images once", () => {
        const text = usesText({ format: 1, sessions: { b: { head: "h2", media: [shaOf(2), shaOf(1), shaOf(2)] }, a: { head: "h1", media: [] } } });
        expect(text).toBe(`${JSON.stringify({ format: 1, sessions: { a: { head: "h1", media: [] }, b: { head: "h2", media: [shaOf(1), shaOf(2)].sort() } } })}\n`);
        expect(usesText(parseUses(text))).toBe(text);
    });

    it("refuses what it doesn't read", () => {
        expect(() => parseUses("{")).toThrow("isn't JSON");
        expect(() => parseUses('{"format": 2, "sessions": {}}')).toThrow("format 2, which this studio doesn't read");
        expect(() => parseUses('{"format": 1}')).toThrow("names no sessions");
        expect(() => parseUses('{"format": 1, "sessions": {"s": {"head": "h", "media": ["nope"]}}}')).toThrow('entry for "s"');
    });
});

describe("the media branch", () => {
    it("reads as nothing in use before its first update", async () => {
        const branch = await new MediaBranchRemote(clientOn(gh)).read();
        expect(branch).toEqual({ repoId: REPO_ID, commit: null, tree: null, uses: noUses(), usesText: null, media: new Map() });
    });

    it("lands an update as one commit with no parent, the images with the entry naming them", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        const out = await remote.update(set("s", "h1", [1, 2]), { images });
        expect(out.status).toBe("updated");
        expect(held()).toEqual([1, 2]);
        const commit = gh.commits.get(/** @type {string} */ (gh.refs.get(REF)));
        expect(commit?.parent).toBeNull();
        expect(gh.blobs.get(/** @type {string} */ (await gitBlobSha1(nth(1))))).toEqual(nth(1));
        // what it says it left is what a read finds
        const read = await remote.read();
        expect(read).toEqual(out.branch);
        expect(read.uses.sessions).toEqual({ s: { head: "h1", media: [shaOf(1), shaOf(2)].sort() } });
        expect(read.media.get(shaOf(1))).toBe(await gitBlobSha1(nth(1)));
    });

    it("lets go, in each update, of the images no entry names", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1, 2]), { images });
        await remote.update(set("b", "h2", [2, 3]), { images });
        expect(held()).toEqual([1, 2, 3]);
        await remote.update(set("a", "h3", [4]), { images });
        // image 1 went, image 2 stays for b
        expect(held()).toEqual([2, 3, 4]);
        await remote.update((uses) => {
            delete uses.sessions.b;
            return uses;
        }, { images });
        expect(held()).toEqual([4]);
        expect(Object.keys((await remote.read()).uses.sessions)).toEqual(["a"]);
    });

    it("uploads only the images the branch lacks, and writes nothing when nothing changes", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1, 2]), { images });
        expect(uploads()).toBe(2);
        await remote.update(set("b", "h2", [2, 3]), { images });
        expect(uploads()).toBe(3);
        const head = gh.refs.get(REF);
        const calls = gh.calls.length;
        expect((await remote.update(set("b", "h2", [3, 2]), { images })).status).toBe("unchanged");
        expect((await remote.update(() => null, { images })).status).toBe("unchanged");
        expect(gh.refs.get(REF)).toBe(head);
        expect(gh.calls.length).toBe(calls);
    });

    it("names no image it can't upload", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        const missing = "f".repeat(64);
        const out = await remote.update((uses) => {
            uses.sessions.s = { head: "h1", media: [shaOf(1), missing] };
            return uses;
        }, { images });
        expect(out.branch.uses.sessions.s).toEqual({ head: "h1", media: [shaOf(1)] });
        expect(held()).toEqual([1]);
    });

    it("reads uses.json's blob when the query cuts its text short", async () => {
        await new MediaBranchRemote(clientOn(gh)).update(set("s", "h1", [1]), { images });
        const read = await new MediaBranchRemote(clientOn(gh, { truncate: true })).read();
        expect(read.uses.sessions.s).toEqual({ head: "h1", media: [shaOf(1)] });
    });

    it("edits again what another device landed first, keeping its entry", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1]), { images });
        let raced = false;
        gh.beforeMutation = () => {
            if (raced) return;
            raced = true;
            // another device's update lands meanwhile
            const theirs = parseUses(dec.decode(/** @type {Uint8Array} */ (gh.commits.get(/** @type {string} */ (gh.refs.get(REF)))?.files.get("uses.json"))));
            theirs.sessions.b = { head: "h9", media: [shaOf(9)] };
            gh.plant(MEDIA_BRANCH, { "uses.json": usesText(theirs), [`media/${shaOf(9)}`]: nth(9) });
        };
        /** @type {string[][]} */
        const seen = [];
        const out = await remote.update((uses) => {
            seen.push(Object.keys(uses.sessions));
            return set("a", "h2", [2])(uses);
        }, { images });
        expect(out.status).toBe("updated");
        expect(seen).toEqual([["a"], ["a", "b"]]);
        expect(Object.keys(out.branch.uses.sessions).sort()).toEqual(["a", "b"]);
        expect(held()).toEqual([2, 9]);
        // image 2 went up once, across both tries
        expect(uploads()).toBe(2);
    });

    it("leaves the branch to a later sync when it loses every race", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1]), { images });
        let n = 0;
        gh.beforeMutation = () => {
            n += 1;
            gh.plant(MEDIA_BRANCH, { "uses.json": usesText({ format: 1, sessions: { a: { head: "h1", media: [shaOf(1)] }, [`other${n}`]: { head: "x", media: [] } } }) });
        };
        const out = await remote.update(set("a", "h2", [2]), { images });
        expect(out.status).toBe("moving");
        expect(n).toBe(UPDATE_TRIES);
        expect(Object.keys((await remote.read()).uses.sessions)).toEqual(["a", `other${UPDATE_TRIES}`]);
    });

    it("takes an update whose answer was lost as landed", async () => {
        const remote = new MediaBranchRemote(clientOn(gh, { loseAnswers: 1 }));
        const out = await remote.update(set("s", "h1", [1]), { images });
        expect(out.status).toBe("updated");
        expect(out.branch.commit).toBe(gh.refs.get(REF));
        expect(held()).toEqual([1]);
    });

    it("throws a refusal that isn't a race, the branch as it was", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1]), { images });
        const head = gh.refs.get(REF);
        gh.updateRefsError = "Resource not accessible by personal access token";
        await expect(remote.update(set("a", "h2", [2]), { images })).rejects.toThrow("Resource not accessible");
        expect(gh.refs.get(REF)).toBe(head);
    });

    it("writes nothing over a uses.json it doesn't read", async () => {
        gh.plant(MEDIA_BRANCH, { "uses.json": '{"format": 2, "sessions": {}}' });
        const head = gh.refs.get(REF);
        const remote = new MediaBranchRemote(clientOn(gh));
        await expect(remote.update(set("a", "h1", [1]), { images })).rejects.toThrow("format 2");
        expect(gh.refs.get(REF)).toBe(head);
        expect(uploads()).toBe(0);
    });

    it("never shows as a session to sync", async () => {
        const client = clientOn(gh);
        await new MediaBranchRemote(client).update(set("s", "h1", [1]), { images });
        expect(gh.refs.has(REF)).toBe(true);
        const refs = await new PackRemote(client, new Memory()).listRefs();
        expect(refs.map((r) => r.branch)).not.toContain(MEDIA_BRANCH);
    });
});
