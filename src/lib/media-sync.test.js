import { createHash } from "node:crypto";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { GithubClient, GithubError, PackRemote, gitBlobSha1 } from "@agex-ts/kvgit/github";
import { FakeGithub } from "@agex-ts/kvgit/github/fake";
import { MediaStore, Store } from "@agex-ts/world";
import { Agent, ScriptedProvider, mediaInUse, toBase64 } from "agex-ts";
import { beforeEach, describe, expect, it } from "vitest";
import {
    FAILURE_KEPT,
    LISTING_KEPT,
    MEDIA_BRANCH,
    MISS_KEPT,
    MediaBranchRemote,
    ReadThroughMedia,
    UPDATE_TRIES,
    dropSessionMedia,
    noUses,
    parseUses,
    putSessionMedia,
    syncSession,
    usesText,
} from "./media-sync.js";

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

/** How many times the media branch was read, every client's. */
let mediaReads = 0;

/**
 * A client on `gh` that also answers the media branch's read.
 * `loseAnswers`: how many `updateRefs` answers are lost on the way back
 * (applied, then a 502); `readFailure`: what the next read of the media
 * branch is answered with instead.
 *
 * @param {FakeGithub} gh
 * @param {{ truncate?: boolean, loseAnswers?: number, readFailure?: () => Response }} [opts]
 */
function clientOn(gh, opts = {}) {
    let lose = opts.loseAnswers ?? 0;
    let readFailure = opts.readFailure;
    /** @type {typeof fetch} */
    const fetchImpl = async (input, init) => {
        const request = new Request(input, init);
        if (request.method === "POST" && new URL(request.url).pathname.endsWith("/graphql")) {
            const { query, variables } = JSON.parse(await request.clone().text());
            if (query.includes("query MediaBranch")) {
                mediaReads += 1;
                if (readFailure !== undefined) {
                    const failure = readFailure();
                    readFailure = undefined;
                    return failure;
                }
                return answerRead(gh, variables, opts.truncate ?? false);
            }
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
    mediaReads = 0;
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

/** @typedef {import("@agex-ts/world/conformance").ModelStep} ModelStep */

/** @param {Partial<ModelStep>} over @returns {ModelStep} */
const step = (over) => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...over });
const says = (/** @type {string} */ text) => step({ text });
const shoots = step({ tool_calls: [{ name: "shot", args: {} }] });
const THUMB = { data: toBase64(new TextEncoder().encode("thumb")), mediaType: "image/webp" };

/**
 * A device on `gh`: its own store, a remote for its sessions and one for
 * the media branch.
 *
 * @param {{ runs?: number, media?: boolean }} [opts] `runs`: the horizon;
 *   `media`: whether its sync puts up images
 */
async function device({ runs = 20, media = true } = {}) {
    const store = await Store.open(new Memory());
    const kv = store.repo.store;
    const remote = new PackRemote(clientOn(gh), kv);
    const branch = new MediaBranchRemote(clientOn(gh));
    /** What head `head` of session `name` uses. @param {string} name @param {string} head */
    const inUse = async (name, head) => {
        const ws = await store.resolve(`${name}@${head}`);
        try {
            return await mediaInUse(ws, { runs });
        } finally {
            await ws.close();
        }
    };
    return {
        store,
        kv,
        remote,
        media: branch,
        /**
         * Sync session `name`. `head` stands in for reading its head
         * here (another tab's turn may commit as it's read); `owed`, a
         * head pushed ahead of its images.
         * @param {string} name
         * @param {{ media?: import("./media-sync.js").MediaBranchLike, head?: () => Promise<string | null>, owed?: boolean, hold?: (pull: () => Promise<import("@agex-ts/kvgit").SyncResult>) => Promise<import("@agex-ts/kvgit").SyncResult> }} [over]
         */
        sync: (name, over = {}) =>
            syncSession({
                kv,
                remote,
                media: over.media ?? (media ? branch : null),
                name,
                head: over.head ?? (() => store.repo.branches.get(name)),
                inUse: (head) => inUse(name, head),
                images: (sha256) => store.media.get(sha256),
                ...(over.owed !== undefined && { owed: over.owed }),
                ...(over.hold !== undefined && { hold: over.hold }),
            }),
        inUse,
        /** Session `name`'s head here. @param {string} name */
        head: (name) => store.repo.branches.get(name),
        /**
         * An agent session on `name` whose `shot` tool returns images
         * `shots` in turn, kept by reference.
         * @param {string} name @param {ModelStep[]} steps @param {number[]} shots
         */
        async session(name, steps, shots) {
            let k = 0;
            /** @type {import("@agex-ts/world").Tool} */
            const shot = {
                name: "shot",
                description: "Takes a screenshot.",
                parameters: { type: "object", properties: {} },
                async call() {
                    const n = /** @type {number} */ (shots[k++]);
                    return { text: `screenshot ${n}`, images: [{ data: toBase64(nth(n)), format: "png" }], isError: false };
                },
            };
            return new Agent({ model: new ScriptedProvider(steps) }).session(await store.open(name), {
                tools: [shot],
                toolOptions: { vision: true },
                media: { thumbnail: async () => THUMB },
            });
        },
    };
}

/** What the media branch says of session `name`. @param {string} name */
const entryOf = async (name) => (await new MediaBranchRemote(clientOn(gh)).read()).uses.sessions[name];

describe("images first", () => {
    it("puts up a session's images before its push, then nothing while its head is recorded", async () => {
        const a = await device();
        const s = await a.session("s", [shoots, says("one")], [1]);
        await s.say("one");
        /** @type {number[][]} */
        const atPush = [];
        const push = a.remote.push.bind(a.remote);
        a.remote.push = async (...args) => {
            atPush.push(held());
            return push(...args);
        };
        const out = await a.sync("s");
        expect(out.status).toBe("created");
        expect(out.media).toBe("updated");
        // the image was on the branch when the session's push went
        expect(atPush).toEqual([[1]]);
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(1)] });
        const before = gh.refs.get(REF);
        const again = await a.sync("s");
        expect(again.status).toBe("up-to-date");
        expect(again.media).toBeNull();
        expect(gh.refs.get(REF)).toBe(before);
    });

    it("replaces the entry with each later head, letting go of what it stopped using", async () => {
        const a = await device({ runs: 1 });
        const s = await a.session("s", [shoots, says("one"), shoots, says("two"), shoots, says("three"), says("SUMMARY")], [1, 2, 3]);
        await s.say("one");
        await a.sync("s");
        await s.say("two");
        await a.sync("s");
        expect(held()).toEqual([1, 2]);
        await s.say("three");
        expect(await s.fold()).not.toBeNull();
        expect((await a.sync("s")).media).toBe("updated");
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(3)] });
        expect(held()).toEqual([3]);
    });

    it("lets another device's later head replace the entry, with images it never held", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        await a.sync("s");
        const b = await device();
        const pulled = await b.sync("s");
        expect(pulled.status).toBe("created");
        expect(pulled.media).toBeNull();
        expect(await b.store.media.has(shaOf(1))).toBe(false);
        await (await b.session("s", [shoots, says("four")], [4])).say("four");
        const out = await b.sync("s");
        expect(out.status).toBe("pushed");
        expect(await entryOf("s")).toEqual({ head: await b.head("s"), media: [shaOf(1), shaOf(4)].sort() });
        expect(held()).toEqual([1, 4]);
    });

    it("writes nothing for a session that diverged", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        await a.sync("s");
        const b = await device();
        await b.sync("s");
        await (await a.session("s", [shoots, says("two")], [2])).say("two");
        await a.sync("s");
        const head = gh.refs.get(REF);
        await (await b.session("s", [shoots, says("three")], [3])).say("three");
        const out = await b.sync("s");
        expect(out.status).toBe("diverged");
        expect(out.media).toBeNull();
        expect(gh.refs.get(REF)).toBe(head);
        expect(held()).toEqual([1, 2]);
    });

    it("keeps both heads' images when the entry is another device's head not here", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        const head = /** @type {string} */ (await a.head("s"));
        const theirs = "e".repeat(64);
        await a.media.update(set("s", theirs, [5]), { images });
        const put = await putSessionMedia(a.media, { kv: a.kv, name: "s", head, inUse: (h) => a.inUse("s", h), images: (sha) => a.store.media.get(sha) });
        expect(put).toEqual({ status: "updated", unavailable: [] });
        expect(await entryOf("s")).toEqual({ head, media: [shaOf(1), shaOf(5)].sort() });
        expect(held()).toEqual([1, 5]);
    });

    it("replaces an entry for an ancestor, and drops it once the head uses no images", async () => {
        const a = await device({ runs: 1 });
        const s = await a.session("s", [shoots, says("one"), says("two"), says("SUMMARY")], [1]);
        await s.say("one");
        const first = /** @type {string} */ (await a.head("s"));
        await a.media.update(set("s", first, [1, 5]), { images });
        await s.say("two");
        await s.fold();
        const head = /** @type {string} */ (await a.head("s"));
        expect(await a.inUse("s", head)).toEqual(new Set());
        const args = { kv: a.kv, name: "s", head, inUse: (/** @type {string} */ h) => a.inUse("s", h), images };
        expect((await putSessionMedia(a.media, args)).status).toBe("updated");
        expect(await entryOf("s")).toBeUndefined();
        expect(held()).toEqual([]);
        // no images and no entry: nothing to write
        expect((await putSessionMedia(a.media, args)).status).toBe("unchanged");
    });

    it("doesn't ask what a head uses when its entry is for that head", async () => {
        const a = await device();
        await a.media.update(set("s", "h1", [1]), { images });
        const put = await putSessionMedia(a.media, {
            kv: a.kv,
            name: "s",
            head: "h1",
            inUse: async () => {
                throw new Error("asked");
            },
            images,
        });
        expect(put.status).toBe("unchanged");
    });

    it("pushes a head using an image no device has any more, which keeps its thumbnail", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        // let go here, and never on the branch (another device's shorter horizon swept it)
        await a.store.media.delete([shaOf(1)]);
        const out = await a.sync("s");
        expect(out.status).toBe("created");
        expect(out.unavailable).toEqual([shaOf(1)]);
        expect(gh.refs.has("refs/heads/s")).toBe(true);
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [] });
        expect(held()).toEqual([]);
    });

    it("puts up the images of a head another tab committed as the images went up", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        /** @type {number[][]} */
        const atPush = [];
        const push = a.remote.push.bind(a.remote);
        a.remote.push = async (...args) => {
            atPush.push(held());
            return push(...args);
        };
        let first = true;
        const out = await a.sync("s", {
            head: async () => {
                // another tab's turn commits once the first head's images are up
                if (first) {
                    first = false;
                    await (await a.session("s", [shoots, says("two")], [2])).say("two");
                }
                return a.head("s");
            },
        });
        expect(out.status).toBe("created");
        expect(out.push?.localHead).toBe(await a.head("s"));
        // both heads' images were up before the push went
        expect(atPush).toEqual([[1, 2]]);
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(1), shaOf(2)].sort() });
    });

    it("puts up, right after the push, the images of a head committed after the last look", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        let first = true;
        const out = await a.sync("s", {
            head: async () => {
                const head = await a.head("s");
                // committed after the head was read, before the push reads it
                if (first) {
                    first = false;
                    await (await a.session("s", [shoots, says("two")], [2])).say("two");
                }
                return head;
            },
        });
        expect(out.status).toBe("created");
        expect(out.media).toBe("updated");
        expect(out.push?.localHead).toBe(await a.head("s"));
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(1), shaOf(2)].sort() });
        expect(held()).toEqual([1, 2]);
    });

    it("owes a pushed head's images when the branch kept moving, and puts them up next time", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        let first = true;
        let n = 0;
        const out = await a.sync("s", {
            head: async () => {
                const head = await a.head("s");
                if (first) {
                    first = false;
                    await (await a.session("s", [shoots, says("two")], [2])).say("two");
                    // from the session's push on, another device keeps writing the media branch
                    gh.beforeMutation = () => {
                        if (gh.refs.has("refs/heads/s")) gh.plant(MEDIA_BRANCH, { noise: String(++n) });
                    };
                }
                return head;
            },
        });
        expect(out.media).toBe("moving");
        expect(out.push?.status).toBe("created");
        gh.beforeMutation = null;
        // nothing to push, but the images it owes go up
        const again = await a.sync("s", { owed: true });
        expect(again.status).toBe("up-to-date");
        expect(again.media).toBe("updated");
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(1), shaOf(2)].sort() });
    });

    it("holds the push while the media branch keeps moving", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        let n = 0;
        gh.beforeMutation = () => {
            n += 1;
            gh.plant(MEDIA_BRANCH, { noise: String(n) });
        };
        const out = await a.sync("s");
        expect(out.media).toBe("moving");
        expect(out.push).toBeNull();
        expect(gh.refs.has("refs/heads/s")).toBe(false);
    });

    it("holds the push on a rate limit, failing as one", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        const limited = new MediaBranchRemote(
            clientOn(gh, { readFailure: () => new Response(JSON.stringify({ message: "rate limited" }), { status: 429, headers: { "retry-after": "120", "content-type": "application/json" } }) }),
        );
        const failure = await a.sync("s", { media: limited }).catch((e) => e);
        expect(failure).toBeInstanceOf(GithubError);
        expect(failure.kind).toBe("rate-limit");
        expect(failure.retryAfterMs).toBe(120_000);
        expect(gh.refs.has("refs/heads/s")).toBe(false);
    });

    it("holds the session for the pull alone, the images and the push going after", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        let holding = false;
        /** @type {string[]} */
        const seen = [];
        const push = a.remote.push.bind(a.remote);
        a.remote.push = async (...args) => {
            seen.push(holding ? "push held" : "push");
            return push(...args);
        };
        const update = a.media.update.bind(a.media);
        a.media.update = async (...args) => {
            seen.push(holding ? "images held" : "images");
            return update(...args);
        };
        const out = await a.sync("s", {
            hold: async (pull) => {
                holding = true;
                try {
                    const result = await pull();
                    seen.push(`pulled ${result.status}`);
                    return result;
                } finally {
                    holding = false;
                }
            },
        });
        expect(out.status).toBe("created");
        expect(seen).toEqual(["pulled up-to-date", "images", "push"]);
    });

    it("pushes, with its images, what a turn commits once the hold lets go", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        /** @type {Promise<unknown> | null} */
        let turn = null;
        const out = await a.sync("s", {
            hold: async (pull) => {
                const result = await pull();
                // a message sent during the sync starts its turn as the pull ends
                turn = (async () => (await a.session("s", [shoots, says("two")], [2])).say("two"))();
                return result;
            },
            // the head read once the first images are up, the turn committed by then
            head: async () => {
                await turn;
                return a.head("s");
            },
        });
        expect(out.status).toBe("created");
        expect(gh.refs.get("refs/heads/s")).toBeDefined();
        expect(out.push?.localHead).toBe(await a.head("s"));
        expect(await entryOf("s")).toEqual({ head: await a.head("s"), media: [shaOf(1), shaOf(2)].sort() });
    });

    it("passes on what the hold throws, pushing nothing", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        const busy = new Error("a turn is running in that session; stop it first");
        const failure = await a.sync("s", { hold: async () => Promise.reject(busy) }).catch((e) => e);
        expect(failure).toBe(busy);
        expect(gh.refs.has("refs/heads/s")).toBe(false);
        expect(gh.refs.has(REF)).toBe(false);
    });

    it("syncs as kvgit's syncBranch without a media branch", async () => {
        const a = await device({ media: false });
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        const out = await a.sync("s");
        expect(out.status).toBe("created");
        expect(out.media).toBeNull();
        expect((await a.sync("s")).status).toBe("up-to-date");
        expect(gh.refs.has(REF)).toBe(false);
    });

    it("takes emptied sessions off, keeping the images others name", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        await remote.update(set("a", "h1", [1, 2]), { images });
        await remote.update(set("b", "h2", [2, 3]), { images });
        expect(await dropSessionMedia(remote, new Map([["a", "h1"], ["gone", "h9"]]))).toBe("updated");
        expect(Object.keys((await remote.read()).uses.sessions)).toEqual(["b"]);
        expect(held()).toEqual([2, 3]);
        expect(await dropSessionMedia(remote, new Map([["gone", "h9"]]))).toBe("unchanged");
    });

    it("keeps an emptied session's entry for another head, pushed again since", async () => {
        const remote = new MediaBranchRemote(clientOn(gh));
        // emptied at h1, and synced again from another device's copy at h2
        await remote.update(set("a", "h2", [1]), { images });
        expect(await dropSessionMedia(remote, new Map([["a", "h1"]]))).toBe("unchanged");
        expect(await entryOf("a")).toEqual({ head: "h2", media: [shaOf(1)] });
        expect(held()).toEqual([1]);
    });
});

describe("reading on demand", () => {
    /**
     * A read-through store over a fresh media store, reading `source`'s
     * branch (one on `gh` by default), on a clock it moves by hand.
     * @param {{ source?: () => Promise<import("./media-sync.js").MediaBranchLike | null>, branch?: MediaBranchRemote }} [opts]
     */
    async function reader(opts = {}) {
        const store = await Store.open(new Memory());
        const branch = opts.branch ?? new MediaBranchRemote(clientOn(gh));
        let t = 0;
        const media = new ReadThroughMedia({ local: async () => store.media, now: () => t });
        media.reach(opts.source ?? (async () => branch));
        return { store, media, tick: (/** @type {number} */ ms) => (t += ms) };
    }

    /** Put images `ns` on the branch, for session "s", the reads that
     *  took not counted. @param {number[]} ns */
    const onBranch = async (/** @type {number[]} */ ns) => {
        await new MediaBranchRemote(clientOn(gh)).update(set("s", "h1", ns), { images });
        mediaReads = 0;
    };

    it("reads an image not here from the branch, once, and keeps it", async () => {
        await onBranch([1]);
        const { store, media } = await reader();
        expect(await media.get(shaOf(1))).toEqual(nth(1));
        expect(await store.media.has(shaOf(1))).toBe(true);
        const raws = gh.count("raw");
        const reads = mediaReads;
        expect(await media.get(shaOf(1))).toEqual(nth(1));
        expect([gh.count("raw"), mediaReads]).toEqual([raws, reads]);
    });

    it("asks the branch nothing for an image here", async () => {
        const { store, media } = await reader();
        await store.media.put(nth(2));
        expect(await media.get(shaOf(2))).toEqual(nth(2));
        expect([gh.count("raw"), mediaReads]).toEqual([0, 0]);
    });

    it("lists the branch's images once a minute, for every image asked", async () => {
        await onBranch([1, 2, 3]);
        const { media, tick } = await reader();
        await media.get(shaOf(1));
        await media.get(shaOf(2));
        expect(mediaReads).toBe(1);
        tick(LISTING_KEPT);
        await media.get(shaOf(3));
        expect(mediaReads).toBe(2);
    });

    it("remembers an image the branch lacks, until a while passes or a refresh", async () => {
        await onBranch([1]);
        const { media, tick } = await reader();
        expect(await media.get(shaOf(7))).toBeNull();
        expect(mediaReads).toBe(1);
        tick(LISTING_KEPT);
        expect(await media.get(shaOf(7))).toBeNull();
        expect(mediaReads).toBe(1);
        tick(MISS_KEPT);
        expect(await media.get(shaOf(7))).toBeNull();
        expect(mediaReads).toBe(2);
        // another device puts it up; a pull from there refreshes
        await new MediaBranchRemote(clientOn(gh)).update(set("t", "h2", [7]), { images });
        expect(await media.get(shaOf(7))).toBeNull();
        media.refresh();
        expect(await media.get(shaOf(7))).toEqual(nth(7));
    });

    it("reads an image once however many ask at a time", async () => {
        await onBranch([1]);
        const { media } = await reader();
        const got = await Promise.all([media.get(shaOf(1)), media.get(shaOf(1)), media.get(shaOf(1))]);
        expect(got).toEqual([nth(1), nth(1), nth(1)]);
        expect(gh.count("raw")).toBe(1);
    });

    it("refuses bytes that aren't the image they're named for", async () => {
        await onBranch([1]);
        gh.blobs.set(await gitBlobSha1(nth(1)), nth(2));
        const { store, media } = await reader();
        expect(await media.get(shaOf(1))).toBeNull();
        expect(await store.media.has(shaOf(1))).toBe(false);
    });

    it("asks nothing of a branch it can't reach now, and remembers nothing", async () => {
        await onBranch([1]);
        const branch = new MediaBranchRemote(clientOn(gh));
        /** @type {"held" | "off" | "on"} */
        let state = "held";
        const { media } = await reader({
            source: async () => {
                if (state === "held") throw new Error("a rate limit holds sync");
                return state === "off" ? null : branch;
            },
        });
        expect(await media.get(shaOf(1))).toBeNull();
        state = "off";
        expect(await media.get(shaOf(1))).toBeNull();
        expect(mediaReads).toBe(0);
        state = "on";
        expect(await media.get(shaOf(1))).toEqual(nth(1));
    });

    it("leaves a branch that failed alone for a little while", async () => {
        await onBranch([1]);
        const branch = new MediaBranchRemote(clientOn(gh, { readFailure: () => new Response("", { status: 500 }) }));
        const { media, tick } = await reader({ branch });
        expect(await media.get(shaOf(1))).toBeNull();
        expect(await media.get(shaOf(1))).toBeNull();
        expect(mediaReads).toBe(1);
        tick(FAILURE_KEPT);
        expect(await media.get(shaOf(1))).toEqual(nth(1));
    });

    it("reads only what's here while it reaches nowhere", async () => {
        await onBranch([1]);
        const { media } = await reader();
        media.reach(null);
        expect(media.reaching).toBe(false);
        expect(await media.get(shaOf(1))).toBeNull();
        expect(mediaReads).toBe(0);
    });

    it("has every method of world's MediaStore", () => {
        const methods = (/** @type {object} */ proto) => Object.getOwnPropertyNames(proto).filter((n) => n !== "constructor");
        expect(methods(ReadThroughMedia.prototype)).toEqual(expect.arrayContaining(methods(MediaStore.prototype)));
    });

    it("sends another device's model the full image", async () => {
        const a = await device();
        await (await a.session("s", [shoots, says("one")], [1])).say("one");
        await a.sync("s");
        const b = await device();
        await b.sync("s");
        expect(await b.store.media.has(shaOf(1))).toBe(false);
        let t = 0;
        const media = new ReadThroughMedia({ local: async () => b.store.media, now: () => t });
        media.reach(async () => b.media);
        const model = new ScriptedProvider([says("seen")]);
        const session = new Agent({ model }).session(await b.store.open("s"), {
            toolOptions: { vision: true },
            media: { thumbnail: async () => THUMB, store: /** @type {any} */ (media) },
        });
        await session.say("look again");
        const sent = (model.seen[0] ?? []).flatMap((m) => m.parts).flatMap((p) => (p.kind === "tool_result" ? (p.images ?? []) : []));
        expect(sent.map((i) => i.data)).toEqual([toBase64(nth(1))]);
        expect(await b.store.media.has(shaOf(1))).toBe(true);
    });
});
