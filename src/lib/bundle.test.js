import { createHash } from "node:crypto";
import { Repo } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { MediaStore, Store } from "@agex-ts/world";
import { Agent, ScriptedProvider, toBase64 } from "agex-ts";
import { describe, expect, it, vi } from "vitest";
import { unlessExpired } from "./artifacts.js";
import { BUNDLE_MAGIC, applyBundle, bundleFileName, bundleMedia, encodeBundle, putBundleMedia, readBundleHeader, readBundleMedia } from "./bundle.js";

const enc = new TextEncoder();

/** A repo over memory with a branch `s` of two commits; its head. */
async function source() {
    const kv = new Memory();
    const repo = await Repo.open(kv);
    await repo.branches.create("s");
    const wt = await repo.worktree("s");
    wt.set("a", enc.encode("one"));
    await wt.commit({ info: { tool: "t" } });
    wt.set("b", enc.encode("two"));
    const { commit } = await wt.commit({ info: { tool: "t" } });
    return { kv, head: /** @type {string} */ (commit) };
}

describe("bundles", () => {
    it("carry a session whose old history has expired", async () => {
        const store = await Store.open(new Memory());
        const ws = await store.open("home");
        const heads = [];
        for (const text of ["one", "two", "three", "four"]) {
            await ws.files.write("a.txt", text);
            heads.push(ws.head);
        }
        await store.expire({ olderThan: 0, minAge: 0 });
        const bytes = await encodeBundle(store.repo.store, ws.head, { title: "Old", shape: "everything" });
        await ws.close();

        const other = await Store.open(new Memory());
        await applyBundle(other.repo.store, bytes, "copy");
        const copy = await other.open("copy");
        expect(copy.head).toBe(heads[3]);
        expect(new TextDecoder().decode(await copy.files.read("a.txt"))).toBe("four");
        const read = async (commit) => (await other.resolve(`copy@${commit}`)).files.read("a.txt");
        await expect(unlessExpired(read(heads[0]))).rejects.toThrow("too old to open");
        await expect(unlessExpired(read("0123456789".repeat(4)))).rejects.not.toThrow("too old to open");
        await copy.close();
    });

    it("carry a branch's history, and open as a branch elsewhere", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "Two commits", shape: "everything" });
        expect(new TextDecoder().decode(bytes.subarray(0, BUNDLE_MAGIC.length))).toBe(BUNDLE_MAGIC);
        expect(readBundleHeader(bytes).header).toMatchObject({ format: 1, title: "Two commits", head, shape: "everything", commits: 3 });

        const other = new Memory();
        const repo = await Repo.open(other);
        const header = await applyBundle(other, bytes, "copy");
        expect(header.head).toBe(head);
        expect(await repo.branches.get("copy")).toBe(head);
        const snap = await repo.snapshot({ branch: "copy" });
        expect(new TextDecoder().decode(/** @type {Uint8Array} */ (await snap.get("b")))).toBe("two");
    });

    it("refuse what isn't one, naming why", async () => {
        expect(() => readBundleHeader(enc.encode("PK\x03\x04zip"))).toThrow("isn't an agex studio bundle");
        expect(() => readBundleHeader(enc.encode(`${BUNDLE_MAGIC}{"format": 1`))).toThrow("cut short");
        expect(() => readBundleHeader(enc.encode(`${BUNDLE_MAGIC}{"format": 3, "head": "x"}\n`))).toThrow("format 3");
        expect(() => readBundleHeader(enc.encode(`${BUNDLE_MAGIC}{"format": 2, "head": "x"}\n`))).toThrow("doesn't say where its images are");
    });

    it("are named for their session", () => {
        expect(bundleFileName("Budget: Q3 / draft!")).toBe("budget-q3-draft.agex");
        expect(bundleFileName("")).toBe("session.agex");
    });
});

const sha = (/** @type {Uint8Array} */ bytes) => createHash("sha256").update(bytes).digest("hex");
const IMAGES = [enc.encode("the first full image"), enc.encode("the second, a little longer")].map((bytes) => ({ sha256: sha(bytes), bytes }));

describe("a bundle with its images (format 2)", () => {
    it("carries them after its pack, and opens as format 1 does", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "With images", shape: "current" }, IMAGES);
        // the first line as format 1's, so an earlier studio reads the header and names the format
        expect(new TextDecoder().decode(bytes.subarray(0, BUNDLE_MAGIC.length))).toBe(BUNDLE_MAGIC);
        const { header } = readBundleHeader(bytes);
        expect(header).toMatchObject({ format: 2, head, media: IMAGES.map((m) => ({ sha256: m.sha256, bytes: m.bytes.byteLength })) });
        expect(await readBundleMedia(bytes)).toEqual(IMAGES);

        const other = new Memory();
        expect((await applyBundle(other, bytes, "copy")).head).toBe(head);
        expect(await (await Repo.open(other)).branches.get("copy")).toBe(head);
        const media = new MediaStore(new Memory());
        expect(await putBundleMedia(bytes, media)).toBe(2);
        for (const m of IMAGES) expect(await media.get(m.sha256)).toEqual(m.bytes);
    });

    it("is format 1 when it has no images to carry", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "None", shape: "current" }, []);
        expect(readBundleHeader(bytes).header.format).toBe(1);
        expect(readBundleHeader(bytes).header).not.toHaveProperty("media");
        expect(await readBundleMedia(bytes)).toEqual([]);
    });

    it("is refused cut short, padded, or with an image that isn't what it says", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "With images", shape: "current" }, IMAGES);
        expect(() => readBundleHeader(bytes.subarray(0, bytes.length - 1))).toThrow("cut short");
        expect(() => readBundleHeader(new Uint8Array([...bytes, 0]))).toThrow("more in it than its header says");
        const damaged = bytes.slice();
        damaged[damaged.length - 1] ^= 1;
        await expect(readBundleMedia(damaged)).rejects.toThrow("damaged");
        const media = new MediaStore(new Memory());
        await expect(putBundleMedia(damaged, media)).rejects.toThrow("damaged");
    });

    it("writes its images with its commits, and none when its pack is damaged", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "With images", shape: "current" }, IMAGES);
        const { packAt } = readBundleHeader(bytes);
        const media = new MediaStore(new Memory());
        // a byte of the pack changed: the pack fails before an image is written
        const broken = bytes.slice();
        broken[packAt + 40] ^= 0xff;
        await expect(applyBundle(new Memory(), broken, "copy", { media })).rejects.toThrow();
        for (const m of IMAGES) expect(await media.has(m.sha256)).toBe(false);
        // whole: both
        await applyBundle(new Memory(), bytes, "copy", { media });
        for (const m of IMAGES) expect(await media.get(m.sha256)).toEqual(m.bytes);
    });

    it("takes back the images it added when its commits don't land", async () => {
        const { kv, head } = await source();
        const bytes = await encodeBundle(kv, head, { title: "With images", shape: "current" }, IMAGES);
        const media = new MediaStore(new Memory());
        // one of them was here before
        await media.put(/** @type {{ bytes: Uint8Array }} */ (IMAGES[0]).bytes);
        // the branch exists already: the commits don't land
        const other = new Memory();
        await applyBundle(other, bytes, "copy");
        await expect(applyBundle(other, bytes, "copy", { media })).rejects.toThrow();
        expect(await media.has(/** @type {{ sha256: string }} */ (IMAGES[0]).sha256)).toBe(true);
        expect(await media.has(/** @type {{ sha256: string }} */ (IMAGES[1]).sha256)).toBe(false);
    });
});

describe("what a bundle carries", () => {
    /** A store whose session `s` took image `full` by reference in one turn. @param {Uint8Array} full */
    async function shot(full) {
        const store = await Store.open(new Memory());
        const ws = await store.open("s");
        /** @param {Partial<import("@agex-ts/world/conformance").ModelStep>} over */
        const step = (over) => ({ kind: /** @type {const} */ ("model"), text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...over });
        /** @type {import("@agex-ts/world").Tool} */
        const tool = {
            name: "shot",
            description: "Takes a screenshot.",
            parameters: { type: "object", properties: {} },
            call: async () => ({ text: "shot", images: [{ data: toBase64(full), format: "png" }], isError: false }),
        };
        const session = new Agent({ model: new ScriptedProvider([step({ tool_calls: [{ name: "shot", args: {} }] }), step({ text: "done" })]) }).session(ws, {
            tools: [tool],
            toolOptions: { vision: true },
            media: { thumbnail: async () => ({ data: toBase64(enc.encode("t")), mediaType: "image/webp" }) },
        });
        await session.say("take one");
        return { store, ws };
    }

    it("is the full images its head still needs, as the media store keeps them", async () => {
        const full = Uint8Array.from({ length: 3000 }, (_, i) => i % 251);
        const { store, ws } = await shot(full);
        expect(await bundleMedia(store, `s@${ws.head}`, { runs: 20 })).toEqual([{ sha256: sha(full), bytes: full }]);
        // one swept since stays a thumbnail
        await store.media.delete([sha(full)]);
        expect(await bundleMedia(store, "s", { runs: 20 })).toEqual([]);
    });

    it("reads what the media store lacks through `media`, which may reach elsewhere", async () => {
        const full = Uint8Array.from({ length: 3000 }, (_, i) => (i * 3) % 251);
        const { store, ws } = await shot(full);
        await store.media.delete([sha(full)]);
        // a read-through store with the image on another device's branch
        const elsewhere = { get: async (/** @type {string} */ sha256) => (sha256 === sha(full) ? full : null) };
        expect(await bundleMedia(store, `s@${ws.head}`, { runs: 20, media: elsewhere, reaches: true })).toEqual([{ sha256: sha(full), bytes: full }]);
        // reaching nowhere, an empty media store has none to carry
        expect(await bundleMedia(store, `s@${ws.head}`, { runs: 20, media: elsewhere })).toEqual([]);
    });

    it("reads no session while the media store is empty", async () => {
        const store = await Store.open(new Memory());
        await store.open("s");
        const resolve = vi.spyOn(store, "resolve");
        expect(await bundleMedia(store, "s")).toEqual([]);
        expect(resolve).not.toHaveBeenCalled();
    });
});

describe("a snapshot", () => {
    it("keeps the files and the conversation, not the cache, the agent's git or undo points", async () => {
        const { kept } = await import("./snapshot.js");
        expect(kept("__file__/workspace/a.txt")).toBe(true);
        expect(kept("__conversation__/index")).toBe(true);
        expect(kept("__plane__/studio/meta")).toBe(true);
        expect(kept("__cache__/x")).toBe(false);
        expect(kept("__ws_git__")).toBe(false);
        expect(kept("__plane__/studio/turns/r1")).toBe(false);
    });
});
