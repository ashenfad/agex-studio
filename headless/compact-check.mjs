import assert from "node:assert/strict";
import { mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Agent, ScriptedProvider } from "agex-ts";
import { BACKUP, compactHub } from "./compact.mjs";
import { checkpoints } from "./sessions.mjs";
import { openHubStore } from "./store.mjs";
import { Trash } from "./trash.mjs";

const step = { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0 };
const BIG = Buffer.from("big ".repeat(5000)).toString("base64");
const small = async (image) => image.data === BIG ? { data: "c21hbGw=", mediaType: "image/webp" } : image;

/** A Hub with a session of some history, one with a helper, one whose turn
 *  was cut short and one in the trash. */
async function hub(t) {
    const base = await mkdtemp(join(tmpdir(), "hub-compact-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    const directory = join(base, "hub");
    const { store, close } = await openHubStore(directory, { init: true, name: "Home" });
    const looks = { name: "look", description: "Look", parameters: { type: "object", properties: {} }, call: async () => ({ text: "Seen", images: [{ data: BIG, format: "png" }], isError: false }) };
    for (const name of ["s-long", "s-helped", "s-cut", "s-binned"]) {
        const ws = await store.open(name);
        for (let i = 0; i < 20; i++) await ws.files.write("report", `${i} `.repeat(20_000) + Math.random());
        if (name === "s-long") {
            const model = new ScriptedProvider([{ ...step, tool_calls: [{ name: "look", args: {} }] }, { ...step, text: "A cat" }]);
            const chat = new Agent({ model }).session(ws, { tools: [looks], toolOptions: { vision: true } });
            try { await chat.say("What is it?"); } finally { await chat.close(); }
        }
        if (name === "s-helped") await (await ws.fork("s-helped.helper")).close();
        await ws.close();
    }
    await store.repo.store.set(checkpoints + "s-cut", new Uint8Array([1]));
    await store.repo.store.set("world:media:kept", new Uint8Array([2]));
    await (await Trash.open(store)).put("s-binned");
    await store.repo.branches.create("db/db-1/0");
    const tree = await store.repo.worktree("db/db-1/0");
    for (const n of [1, 2]) {
        tree.set("entry", n);
        await tree.commit();
    }
    close();
    return directory;
}

async function look(directory) {
    const { store, close } = await openHubStore(directory);
    try {
        const all = {};
        for (const name of await store.repo.branches.list()) {
            const view = await store.repo.snapshot({ commit: await store.repo.branches.get(name) });
            const report = (await view.keys()).find((key) => key.endsWith("report"));
            const values = await view.getMany([...await view.keys()]);
            all[name] = {
                commits: (await Array.fromAsync(store.repo.log({ branch: name }))).length,
                report: report && Buffer.from((await view.raw.get(report))).toString("base64"),
                chat: JSON.stringify([...values].filter(([key]) => key.includes("run"))),
            };
        }
        return { all, media: await store.repo.store.get("world:media:kept"), binned: (await Trash.open(store)).names() };
    } finally {
        close();
    }
}

test("compact keeps what each session holds now, and the store as it was", async (t) => {
    const directory = await hub(t);
    const file = join(directory, "workspace.sqlite");
    const before = await look(directory);
    const result = await compactHub(directory, { compactImage: small });
    assert.equal(result.sessions, 2);
    assert.deepEqual(result.whole.sort(), ["s-cut", "s-helped", "s-helped.helper"]);
    assert.ok(result.after < result.before);
    assert.equal((await stat(file)).mode & 0o077, 0);
    assert.deepEqual((await readdir(directory)).filter((name) => name.startsWith("workspace")).sort(), [BACKUP, "workspace.sqlite"]);

    const after = await look(directory);
    assert.deepEqual(Object.keys(after.all), Object.keys(before.all));
    for (const [name, { commits, report, chat }] of Object.entries(after.all)) {
        const was = before.all[name];
        assert.equal(report, was.report, name);
        // The empty root, and one commit.
        assert.equal(commits, name === "s-long" || name === "s-binned" ? 2 : was.commits, name);
        assert.equal(chat, was.chat.replaceAll(BIG, "c21hbGw=").replaceAll("image/png", "image/webp"), name);
    }
    assert.ok(before.all["s-long"].chat.includes(BIG));
    assert.deepEqual([after.media, after.binned], [before.media, ["s-binned"]]);

    // Once more, it would replace the only copy of the history.
    await assert.rejects(compactHub(directory, { compactImage: small }), /still there/);
    await rename(join(directory, BACKUP), file);
    assert.deepEqual(await look(directory), before);
});

test("a compacted session goes on", async (t) => {
    const directory = await hub(t);
    await compactHub(directory, { compactImage: small });
    const { store, close } = await openHubStore(directory);
    t.after(close);
    const ws = await store.open("s-long");
    const model = new ScriptedProvider([{ ...step, text: "Still a cat" }]);
    const chat = new Agent({ model }).session(ws);
    try {
        await chat.say("And now?");
        assert.deepEqual((await chat.runs()).map(({ messages }) => messages.at(-1).parts[0].text), ["A cat", "Still a cat"]);
    } finally {
        await chat.close();
    }
    await ws.files.write("report", "short");
    const fork = await ws.fork("s-other");
    assert.equal(new TextDecoder().decode(await fork.files.read("report")), "short");
    await fork.close();
    await ws.close();
});

test("compact leaves the store alone while a Hub runs, or when something goes wrong", async (t) => {
    const directory = await hub(t);
    const before = await look(directory);
    const { close } = await openHubStore(directory);
    await assert.rejects(compactHub(directory, { compactImage: small }), /already in use/);
    close();
    await assert.rejects(compactHub(directory, { compactImage: async () => { throw new Error("No browser"); } }), /No browser/);
    // An image that comes out as nothing.
    await assert.rejects(compactHub(directory, { compactImage: async () => ({ data: "", mediaType: "" }) }), /doesn’t match/);
    assert.deepEqual((await readdir(directory)).filter((name) => name.startsWith("workspace")), ["workspace.sqlite"]);
    assert.deepEqual(await look(directory), before);
});
