import { createHash } from "node:crypto";
import { walkDelta } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { describe, expect, it } from "vitest";
import { compactConversation, snapshotBranch } from "./snapshot.js";

/** @param {string} data */
const image = (data) => ({ kind: "image", data, mediaType: "image/png" });

/** A tool call's message and its result's, the result with `images`.
 *  @param {string} id @param {string[]} images */
const call = (id, images) => [
    { id: `${id}-call`, role: "assistant", parts: [{ kind: "tool_call", callId: id, name: "test_app", args: {} }] },
    { id: `${id}-result`, role: "tool", parts: [{ kind: "tool_result", callId: id, name: "test_app", content: "screenshot 1: attached", images: images.map(image) }] },
];

/** A conversation of two runs, with the folds given: run r1 has screenshots
 *  A and B, run r2 has C; and a file beside it.
 *  @param {Record<string, unknown>[]} folds */
function conversation(folds = []) {
    /** @type {Map<string, unknown>} */
    const values = new Map();
    values.set("__conversation__/index", { format: 1, harness: "agex", session: "s", runs: ["r1", "r2"], forkedFrom: null });
    values.set("__conversation__/runs/r1", {
        format: 1,
        runId: "r1",
        status: "completed",
        messages: [{ id: "u1", role: "user", parts: [{ kind: "text", text: "Make a map." }] }, ...call("a", ["A"]), ...call("b", ["B"])],
    });
    values.set("__conversation__/runs/r2", {
        format: 1,
        runId: "r2",
        status: "completed",
        messages: [{ id: "u2", role: "user", parts: [{ kind: "text", text: "Again." }] }, ...call("c", ["C"])],
    });
    folds.forEach((fold, i) => values.set(`__compaction__/fold/${String(i + 1).padStart(6, "0")}`, { summary: "so far", runs: 1, first: null, ...fold }));
    values.set("__file__/workspace/a.txt", new TextEncoder().encode("hi"));
    return values;
}

const compact = async (/** @type {{ data: string, mediaType: string }} */ img) => ({ data: `compact ${img.data}`, mediaType: "image/webp" });
const thumbnail = async (/** @type {{ data: string, mediaType: string }} */ img) => ({ data: `thumb ${img.data}`, mediaType: "image/webp" });

/** Each run's images' data, by run. @param {Map<string, unknown>} values */
const imagesOf = (values) =>
    Object.fromEntries(
        ["r1", "r2"].map((id) => [
            id,
            /** @type {any} */ (values.get(`__conversation__/runs/${id}`)).messages.flatMap((/** @type {any} */ m) =>
                m.parts.flatMap((/** @type {any} */ p) => (p.images ?? []).map((/** @type {any} */ i) => `${i.data} (${i.mediaType})`)),
            ),
        ]),
    );

describe("a snapshot's conversation", () => {
    it("thumbnails the images the fold in force covers, and compacts the rest", async () => {
        // the second fold covers through b's result: r1 whole
        const out = await compactConversation(conversation([{ through: "a-result" }, { through: "b-result" }]), { compact, thumbnail });
        expect(imagesOf(out)).toEqual({
            r1: ["thumb A (image/webp)", "thumb B (image/webp)"],
            r2: ["compact C (image/webp)"],
        });
    });

    it("covers from the start through the anchor, within a run", async () => {
        const out = await compactConversation(conversation([{ through: "a-result" }]), { compact, thumbnail });
        expect(imagesOf(out)).toEqual({
            r1: ["thumb A (image/webp)", "compact B (image/webp)"],
            r2: ["compact C (image/webp)"],
        });
    });

    it("covers a chapter from its first message", async () => {
        const out = await compactConversation(conversation([{ first: "b-call", through: "c-result" }]), { compact, thumbnail });
        expect(imagesOf(out)).toEqual({
            r1: ["compact A (image/webp)", "thumb B (image/webp)"],
            r2: ["thumb C (image/webp)"],
        });
    });

    it("thumbnails nothing when no fold is in force", async () => {
        // an anchor no message here has: the fold isn't in force, so the model is sent everything
        for (const folds of [[], [{ through: "gone" }]]) {
            const out = await compactConversation(conversation(folds), { compact, thumbnail });
            expect(imagesOf(out)).toEqual({
                r1: ["compact A (image/webp)", "compact B (image/webp)"],
                r2: ["compact C (image/webp)"],
            });
        }
    });

    it("leaves everything else as it was, and a run whose images stay keeps its body", async () => {
        const values = conversation();
        const same = async (/** @type {{ data: string, mediaType: string }} */ img) => (img.data === "C" ? img : compact(img));
        const out = await compactConversation(values, { compact: same, thumbnail });
        expect(out).not.toBe(values);
        expect(out.get("__conversation__/runs/r2")).toBe(values.get("__conversation__/runs/r2"));
        expect(out.get("__conversation__/index")).toBe(values.get("__conversation__/index"));
        expect(out.get("__file__/workspace/a.txt")).toBe(values.get("__file__/workspace/a.txt"));
        // the run that changed keeps every field and message but the images
        const before = /** @type {any} */ (values.get("__conversation__/runs/r1"));
        const after = /** @type {any} */ (out.get("__conversation__/runs/r1"));
        expect({ ...after, messages: undefined }).toEqual({ ...before, messages: undefined });
        expect(after.messages[0]).toBe(before.messages[0]);
        expect(after.messages[2].parts[0]).toEqual({ ...before.messages[2].parts[0], images: [{ kind: "image", data: "compact A", mediaType: "image/webp" }] });
        // the values it was given aren't changed
        expect(imagesOf(values).r1).toEqual(["A (image/png)", "B (image/png)"]);
    });

    it("is the values as they were without a conversation", async () => {
        const values = new Map([["__file__/workspace/a.txt", new Uint8Array([1])]]);
        expect(await compactConversation(values, { compact, thumbnail })).toBe(values);
    });
});

/** A session "s" holding `conversation` (folded through a's result) and
 *  a cache entry; the store and its head. */
async function session() {
    const store = await Store.open(new Memory());
    await store.repo.branches.create("s");
    const wt = await store.repo.worktree("s");
    for (const [key, value] of conversation([{ through: "a-result" }])) wt.set(key, value);
    wt.set("__cache__/x", "rebuilds");
    const { commit } = await wt.commit({ info: { tool: "t" } });
    return { store, commit: /** @type {string} */ (commit) };
}

/** The commits from the root to `head`, as a sync or a bundle carries them.
 *  @param {Store} store @param {string} head */
async function commitsTo(store, head) {
    /** @type {import("@agex-ts/kvgit").WireCommit[]} */
    const out = [];
    for await (const wc of walkDelta(store.repo.store, { want: head })) out.push(wc);
    return out;
}

describe("snapshotBranch", () => {
    it("makes one commit from the root, its conversation's images made small, without the cache", async () => {
        const { store, commit } = await session();
        const head = await snapshotBranch(store, commit, "s.snap", { session: "s" }, { compact, thumbnail });
        const snap = await store.repo.snapshot({ commit: head });
        const keys = await snap.keys();
        expect(keys).not.toContain("__cache__/x");
        expect(keys).toContain("__file__/workspace/a.txt");
        expect(imagesOf(await snap.getMany(keys))).toEqual({
            r1: ["thumb A (image/webp)", "compact B (image/webp)"],
            r2: ["compact C (image/webp)"],
        });
        // the root, then the snapshot
        const commits = await commitsTo(store, head);
        expect(commits).toHaveLength(2);
        expect(commits[1].info).toEqual({ tool: "studio.snapshot", from: commit, session: "s" });
    });
});

describe("a snapshot's conversation, by reference", () => {
    const b64 = (/** @type {string} */ text) => btoa(text);
    const sha = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
    // valid base64 both ways, as the media store takes the full image's bytes
    const compactB64 = async (/** @type {{ data: string, mediaType: string }} */ img) => ({ data: b64(`compact ${img.data}`), mediaType: "image/webp" });
    const THUMB = { data: b64("tb"), mediaType: "image/webp" };
    const tiny = async () => THUMB;

    /** The image of tool call `id`'s result in `values`. @param {Map<string, unknown>} values @param {string} run @param {string} id */
    const imageOf = (values, run, id) =>
        /** @type {any} */ (values.get(`__conversation__/runs/${run}`)).messages.find((/** @type {any} */ m) => m.id === `${id}-result`).parts[0].images[0];

    it("keeps every image as a thumbnail with a reference, its full image compacted in the media store", async () => {
        const store = await Store.open(new Memory());
        const out = await compactConversation(conversation([{ through: "a-result" }]), { compact: compactB64, thumbnail, media: { store: store.media, thumbnail: tiny } });
        // folded or not, alike
        for (const [run, id, data] of [["r1", "a", "A"], ["r1", "b", "B"], ["r2", "c", "C"]]) {
            const full = `compact ${data}`;
            expect(imageOf(out, run, id)).toEqual({ kind: "image", ...THUMB, ref: { sha256: sha(full), mediaType: "image/webp", bytes: full.length } });
            expect(new TextDecoder().decode(/** @type {Uint8Array} */ (await store.media.get(sha(full))))).toBe(full);
        }
    });

    it("keeps an image whole, compacted, when its thumbnail saves nothing", async () => {
        const store = await Store.open(new Memory());
        const same = async (/** @type {{ data: string, mediaType: string }} */ img) => img;
        const out = await compactConversation(conversation(), { compact: compactB64, thumbnail, media: { store: store.media, thumbnail: same } });
        expect(imageOf(out, "r2", "c")).toEqual({ kind: "image", data: b64("compact C"), mediaType: "image/webp" });
        expect(await store.media.has(sha("compact C"))).toBe(false);
    });

    it("leaves an image that has a reference already as it is, with the media store or without", async () => {
        const store = await Store.open(new Memory());
        const values = conversation();
        const run = /** @type {any} */ (values.get("__conversation__/runs/r2"));
        const kept = { kind: "image", ...THUMB, ref: { sha256: sha("x"), mediaType: "image/png", bytes: 1 } };
        run.messages[2].parts[0].images = [kept];
        for (const opts of [{ compact: compactB64, thumbnail, media: { store: store.media, thumbnail: tiny } }, { compact, thumbnail }]) {
            const out = await compactConversation(values, opts);
            expect(imageOf(out, "r2", "c")).toBe(kept);
        }
    });

    it("puts the full images before the snapshot's commit", async () => {
        const { store, commit } = await session();
        const head = await snapshotBranch(store, commit, "s.snap", { session: "s" }, { compact: compactB64, thumbnail, media: { store: store.media, thumbnail: tiny } });
        const snap = await store.repo.snapshot({ commit: head });
        const r2 = /** @type {any} */ (await snap.get("__conversation__/runs/r2"));
        const { ref } = r2.messages[2].parts[0].images[0];
        expect(ref.sha256).toBe(sha("compact C"));
        expect(await store.media.has(ref.sha256)).toBe(true);
    });
});
