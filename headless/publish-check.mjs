// Publishing sessions from a real SQLite Hub, over the port a device uses,
// to a GitHub in memory, and opening what came out in another store.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Agent, MEDIA_RUNS, ScriptedProvider, readRuns } from "agex-ts";
import { fakeGitHub } from "./check/github.mjs";
import { noWorker, step, use } from "./check/scripted.mjs";
import { applyBundle } from "../src/lib/bundle.js";
import { base64ToBytes } from "../src/lib/bytes.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { metaOf, PLANE } from "../src/lib/store.js";
import { VARIABLES_KEY } from "../src/lib/variables.js";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const THUMB = Buffer.from("thumb").toString("base64");
/** As Chromium would: PNGs compacted, to 3,000 bytes. */
const shrinking = run => run({
    compact: async image => image.mediaType === "image/png" ? { data: image.data.slice(0, 4000), mediaType: "image/webp" } : image,
    thumbnail: async () => ({ data: THUMB, mediaType: "image/webp" }),
});

async function setup(t, { model = new ScriptedProvider(() => step({ text: "Done" })), github = fakeGitHub(), token = async () => "gh-token", seed } = {}) {
    const root = await mkdtemp(join(tmpdir(), "hub-publish-"));
    const storage = await openHubStore(join(root, "home"), { init: true });
    const home = await storage.store.open("home");
    await seed?.(home);
    await home.close();
    const runtime = await openRuntime({
        ...storage, model, runner: { ...noWorker, shrinking }, scheduling: { interval: 0 }, fetch: github.fetch, gistToken: token ?? undefined,
    });
    const clients = [];
    let closed = false;
    async function close() {
        if (closed) return;
        closed = true;
        await runtime.close();
        for (const client of clients) client.disconnect();
        storage.close();
    }
    t.after(async () => {
        await close();
        await rm(root, { recursive: true, force: true });
    });
    async function connect() {
        const { port1, port2 } = new MessageChannel();
        runtime.serve(port1);
        const client = new RemoteHub();
        clients.push(client);
        await client.connect(port2);
        return client;
    }
    const client = await connect();
    await client.openSession("home");
    await client.renameSession("home", "Trip Planner");
    return {
        github, runtime, store: storage.store, client, close, connect,
        ws: runtime.studio.opened("home").ws,
        async say(prompt) {
            const ended = Promise.withResolvers();
            const leave = client.watch("home", update => { if (update.type === "ended") ended.resolve(update.status); });
            assert.equal((await client.send("home", prompt)).type, "started");
            const status = await ended.promise;
            leave();
            return status;
        },
    };
}

/** A gist as another studio finds it. */
async function opened(github, id) {
    const store = await Store.open(new Memory());
    const header = await applyBundle(store.repo.store, base64ToBytes(github.raw(id)), "s-new", { media: store.media });
    const ws = await store.resolve("s-new");
    return {
        header, ws, title: (await metaOf(ws)).title, runs: await readRuns(ws),
        keys: (await (await store.repo.snapshot({ branch: "s-new" })).keys()).sort(),
        // Everything in it, to look for what shouldn't be there.
        all: Buffer.concat(await Array.fromAsync(store.repo.store.items(""), ([, value]) => Buffer.from(value))).toString("latin1"),
        file: async path => new TextDecoder().decode(await ws.files.read(path)),
    };
}

test("a session as it is now, and the same link again", async t => {
    const { github, client, ws, store, say, connect } = await setup(t);
    assert.ok(client.capabilities.includes("publish"));
    assert.deepEqual(await client.publisher(), { account: "ada", problem: "" });
    await ws.files.write("app/index.jsx", "first");
    await say("Build it");
    // Not committed yet: it goes along.
    await ws.files.write("app/index.jsx", "second");
    assert.equal(await client.published("home"), null);

    const made = await client.publishSession("home", "current", false, "once");
    // A device that asks again after losing its connection.
    assert.deepEqual(await client.publishSession("home", "current", false, "once"), made);
    assert.equal(github.gists.size, 1);
    assert.deepEqual([made.owner, made.slug, made.replaced], ["ada", "trip-planner", false]);
    const gist = github.gists.get(made.id);
    assert.deepEqual([gist.public, gist.description, Object.keys(gist.files)], [false, "Trip Planner", ["trip-planner.agex.b64"]]);
    const there = await opened(github, made.id);
    assert.deepEqual([there.title, there.header.shape, there.runs.length, await there.file("app/index.jsx")], ["Trip Planner", "current", 1, "second"]);
    assert.ok(there.header.commits <= 2);

    // Any device can update it, under the same link.
    const other = await connect();
    const { id, owner, slug, revision } = made;
    assert.deepEqual(await other.published("home"), { owner, id, slug, revision });
    await ws.files.write("app/index.jsx", "third");
    await client.renameSession("home", "Renamed");
    const again = await other.publishSession("home", "everything", false);
    assert.deepEqual([again.id, again.slug, again.replaced, github.gists.size], [id, slug, false, 1]);
    assert.notEqual(again.revision, revision);
    const whole = await opened(github, id);
    assert.deepEqual([whole.title, whole.header.shape, await whole.file("app/index.jsx")], ["Renamed", "everything", "third"]);
    assert.ok(whole.header.commits > there.header.commits);

    // Or make another. A fork starts with none.
    assert.notEqual((await client.publishSession("home", "current", true)).id, id);
    assert.equal(await client.published(await client.forkSession("home", "full")), null);

    // A gist its owner deleted.
    github.gists.clear();
    const fresh = await client.publishSession("home", "current", false);
    assert.equal(fresh.replaced, true);
    assert.equal((await client.published("home")).id, fresh.id);

    const listed = (await ws.terminal("ws-git tag --store")).stdout;
    assert.match(listed, /^published\/\S+ -> \w+ "(Trip Planner|Renamed)"$/m);
    assert.deepEqual((await store.sessions()).filter(name => name.includes(".")), []);
});

test("the app alone, and nothing else", async t => {
    const { github, client, ws, store, say } = await setup(t, { model: new ScriptedProvider(() => step({ text: "PRIVATE answer" })) });
    await assert.rejects(client.publishSession("home", "app", false), /no app to publish/);
    assert.equal(github.gists.size, 0);

    await say("PRIVATE question");
    await ws.files.write("app/index.html", "<h1>PRIVATE draft</h1>");
    await ws.commit({});
    await ws.files.write("app/index.html", "<script src=./main.js></script>");
    await ws.files.write("app/main.js", "fetch(env.API_URL); getCacheValue('draft')");
    await ws.files.write("app/img/logo.png", new Uint8Array([1, 2, 3]));
    await ws.files.write("application.txt", "PRIVATE neighbour");
    await ws.files.write("uploads/bank.csv", "PRIVATE upload");
    ws.plane(PLANE).set(VARIABLES_KEY, { API_URL: "https://api.example.com", OTHER_URL: "PRIVATE variable" });
    await ws.cache.set("draft", "PRIVATE value");

    // What GitHub keeps of an earlier version has the conversation.
    const whole = await client.publishSession("home", "current", false);
    assert.match((await opened(github, whole.id)).all, /PRIVATE/);
    const app = await client.publishSession("home", "app", false);
    assert.notEqual(app.id, whole.id);
    assert.deepEqual([(await client.published("home")).id, (await client.publishedApp("home")).id], [whole.id, app.id]);

    const there = await opened(github, app.id);
    assert.deepEqual([there.header.title, there.header.shape, there.runs], ["Trip Planner", "app", []]);
    assert.ok(there.header.commits <= 2);
    assert.ok(!there.all.includes("PRIVATE"));
    assert.deepEqual(there.keys.filter(key => !key.startsWith("__meta__/workspace/app/")), [
        "__file__/workspace/app/img/logo.png", "__file__/workspace/app/index.html", "__file__/workspace/app/main.js",
        "__meta__/workspace", "__meta__/workspace/app", "__plane__/studio/variables",
    ]);
    assert.deepEqual(await there.ws.plane(PLANE).get(VARIABLES_KEY), { API_URL: "https://api.example.com" });
    assert.deepEqual((await there.ws.files.list("/workspace", { recursive: true })).filter(path => path.includes(".")).sort(), ["app/img/logo.png", "app/index.html", "app/main.js"]);

    // Each is updated on its own, and what the version's tag keeps is the app too.
    await ws.files.write("app/index.html", "<h1>New</h1>");
    assert.equal((await client.publishSession("home", "app", false)).id, app.id);
    assert.equal(await (await opened(github, app.id)).file("app/index.html"), "<h1>New</h1>");
    const tagged = await store.tags.at([...(await store.tags.list()).keys()].at(-1));
    assert.deepEqual(await readRuns(tagged), []);

    assert.equal((await client.publishSession("home", "everything", false)).id, whole.id);
    assert.ok(!(await opened(github, app.id)).all.includes("PRIVATE"));
    assert.equal(github.gists.size, 2);
    assert.equal(await client.publishedApp(await client.forkSession("home", "full")), null);
    assert.deepEqual((await store.sessions()).filter(name => name.includes(".")), []);
});

test("its versions don't keep its history", async t => {
    const { client, ws, store } = await setup(t);
    for (let i = 0; i < 5; i++) {
        await ws.files.write("notes", "draft " + i);
        await ws.commit({});
    }
    for (const shape of ["current", "everything"]) {
        await client.publishSession("home", shape, false);
        const [tag] = [...(await store.tags.list()).keys()].slice(-1);
        const at = await store.tags.at(tag);
        assert.equal(new TextDecoder().decode(await at.files.read("notes")), "draft 4");
        const { commit } = await store.tags.info(tag);
        assert.ok((await Array.fromAsync(store.repo.log({ commit }))).length <= 2, shape);
    }
});

test("a chat's older images go as thumbnails, and the Hub keeps its own", async t => {
    // More turns with an image than go with it in full, and all but the last
    // behind a summary, so the model isn't sent them. As a Hub keeps them:
    // whole in the record, and what they refer to nowhere.
    const turns = MEDIA_RUNS + 2;
    let seen = 0;
    const png = () => Buffer.from(`${seen++} big `.repeat(5000)).toString("base64");
    const look = { name: "look", description: "Look", parameters: { type: "object", properties: {} }, call: async () => ({ text: "Seen", images: [{ data: png(), format: "png" }], isError: false }) };
    async function seed(ws) {
        const model = new ScriptedProvider(Array.from({ length: turns }, () => [use("look", {}), step({ text: "A cat" })]).flat());
        const media = { thumbnail: async image => ({ ...image, data: image.data.slice(0, 20_000) }), store: { put: async () => ({ sha256: "0".repeat(64), bytes: 1 }), get: async () => null } };
        const chat = new Agent({ model }).session(ws, { tools: [look], toolOptions: { vision: true }, media });
        try {
            for (let i = 0; i < turns; i++) await chat.say("What is it?");
            const { messages } = (await chat.runs()).at(-2);
            await ws.compaction.record({ through: messages.at(-1).id, summary: "Cats" });
            await ws.commit({});
        } finally { await chat.close(); }
    }
    const images = runs => runs.flatMap(run => run.messages.flatMap(({ parts }) => parts.flatMap(part => part.images ?? [])));
    const { github, client, store } = await setup(t, { seed });
    const before = await store.repo.branches.get("home");
    const { id } = await client.publishSession("home", "current", false);
    const { runs, header } = await opened(github, id);
    assert.equal(images(runs).length, turns);
    assert.ok(images(runs).every(({ data }) => data === THUMB));
    assert.ok(images(runs).every(({ ref }) => /^[0-9a-f]{64}$/.test(ref.sha256) && ref.sha256 !== "0".repeat(64)));
    assert.deepEqual(header.media.map(({ bytes }) => bytes), Array(MEDIA_RUNS).fill(3000));
    // None of it stays on the Hub, whose own chat is as it was.
    assert.deepEqual(await Array.fromAsync(store.media.list()), []);
    const kept = await store.resolve(`home@${before}`);
    const now = await store.resolve("home");
    assert.deepEqual(images(await readRuns(now)), images(await readRuns(kept)));
    // With its history, it goes as it is.
    await client.publishSession("home", "everything", false);
    assert.deepEqual(images((await opened(github, id)).runs), images(await readRuns(kept)));
});

test("not while a turn runs, but one may start during the upload", async t => {
    let answer = Promise.withResolvers();
    const model = new ScriptedProvider(() => answer.promise);
    const { github, client, say } = await setup(t, { model });
    const turn = say("Slow question");
    while (!model.seen.length) await new Promise(resolve => setTimeout(resolve, 10));
    await assert.rejects(client.publishSession("home", "current", false), /A turn is running/);
    answer.resolve(step({ text: "Done" }));
    await turn;

    const [reached, sending] = [Promise.withResolvers(), Promise.withResolvers()];
    github.before = () => { reached.resolve(); return sending.promise; };
    const publishing = client.publishSession("home", "current", false);
    await reached.promise;
    await assert.rejects(client.publishSession("home", "current", false), /already being published/);
    answer = Promise.withResolvers();
    const next = say("Another");
    while (model.seen.length < 2) await new Promise(resolve => setTimeout(resolve, 10));
    sending.resolve();
    const { id } = await publishing;
    answer.resolve(step({ text: "Done too" }));
    assert.equal(await next, "completed");
    assert.equal((await client.published("home")).id, id);
    assert.equal((await client.getRuns("home")).length, 2);
    assert.equal((await opened(github, id)).runs.length, 1);
});

test("the link comes back even if the session was deleted meanwhile", async t => {
    const { github, client } = await setup(t);
    const [reached, sending] = [Promise.withResolvers(), Promise.withResolvers()];
    github.before = () => { reached.resolve(); return sending.promise; };
    const publishing = client.publishSession("home", "current", false);
    await reached.promise;
    await client.trashSession("home");
    sending.resolve();
    assert.ok(github.gists.has((await publishing).id));
    await assert.rejects(client.publishSession("home", "current", false), /trash/);
    await assert.rejects(client.published("home"), /trash/);
});

test("what's in the way is said, and never the token", async t => {
    const none = await setup(t, { token: async () => null });
    assert.match((await none.client.publisher()).problem, /gh auth login/);
    await assert.rejects(none.client.publishSession("home", "current", false), /gh auth login/);
    assert.deepEqual(none.github.asked, []);

    const wrong = await setup(t, { token: async () => "secret-value" });
    const { problem } = await wrong.client.publisher();
    assert.match(problem, /refused the Hub’s token/);
    assert.ok(!problem.includes("secret-value"));
    await assert.rejects(wrong.client.publishSession("home", "current", false), error => /refused the token/.test(error.message) && !error.message.includes("secret-value"));

    const unable = await setup(t, { github: fakeGitHub({ scopes: "repo" }) });
    assert.match((await unable.client.publisher()).problem, /gh auth refresh -s gist/);
    await assert.rejects(unable.client.publishSession("home", "current", false), /needs the gist scope/);

    const silent = await setup(t, { github: { ...fakeGitHub(), fetch: async () => { throw new TypeError("fetch failed"); } } });
    assert.match((await silent.client.publisher()).problem, /couldn’t reach GitHub/);
    await assert.rejects(silent.client.publishSession("home", "current", false), /couldn’t reach GitHub/);
    assert.deepEqual((await silent.store.sessions()), ["home"]);

    // A Hub that can't publish doesn't offer to.
    assert.ok(!(await setup(t, { token: null })).client.capabilities.includes("publish"));
});

test("a Hub that closes doesn't wait for an upload", async t => {
    const { github, client, close } = await setup(t);
    const reached = Promise.withResolvers();
    github.before = () => { reached.resolve(); return new Promise(() => {}); };
    const publishing = client.publishSession("home", "current", false);
    publishing.catch(() => {});
    await reached.promise;
    await close();
    await assert.rejects(publishing);
});
