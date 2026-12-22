// What a Hub agent's code and terminal reach beyond the workspace, called
// as an agent calls it, in a real Chromium worker. The network, OpenRouter,
// pdf.js and esbuild are stand-ins, and so is the site it browses, served
// here (`openssl` makes its certificate).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { createManagedBrowser } from "./browser/index.js";
import { createChromiumRunner } from "./chromium/index.js";
import { createPackages } from "./chromium/packages.js";
import { appPortClient } from "../src/lib/hub/app-port.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { openRuntime } from "./runtime.mjs";
import { openHubStore } from "./store.mjs";

const pdfjs = `export const GlobalWorkerOptions = {};
export const getDocument = () => ({ promise: Promise.resolve({ numPages: 1, destroy: async () => {}, getPage: async () => ({
    getTextContent: async () => ({ items: [{ str: "Page one", transform: [10, 0, 0, 10, 0, 0] }] }),
    getViewport: () => ({ width: 10, height: 10 }), render: () => ({ promise: Promise.resolve() }),
}) }) });`;
// As esbuild-wasm does, this fetches its wasm from a worker made of a blob,
// and asks its plugin for each file.
const esbuild = `export async function initialize({ wasmURL }) {
    const work = 'onmessage = async ({ data }) => { const got = (url) => fetch(url).then((r) => r.ok, () => false); postMessage([await got(data), await got("https://example.org/")]); }';
    const worker = new Worker(URL.createObjectURL(new Blob([work])));
    globalThis.reached = await new Promise((resolve) => { worker.onmessage = ({ data }) => resolve(data); worker.postMessage(wasmURL); });
}
export async function build({ entryPoints: [entry], plugins: [plugin] }) {
    let load;
    plugin.setup({ onResolve() {}, onLoad: (_, fn) => { load = fn; } });
    const { contents, loader, errors = [] } = load({ path: entry });
    if (contents.includes("<b>")) return { errors: [{ text: "Unclosed <b>", location: { file: entry, line: 1, column: 2, lineText: contents, length: 3 } }], warnings: [] };
    return { outputFiles: [{ text: "// " + loader + " " + reached + "\\n" + contents }], errors, warnings: [] };
}`;
const cdn = (url) => new Response(url.includes("pdf") ? pdfjs : url.endsWith(".wasm") ? "wasm" : url.includes("esbuild-wasm@") ? esbuild : null, { headers: { "content-type": "text/javascript" } });

// OpenRouter's answers: a PNG's header, half a second of a tone, an MP3's frames.
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000280000001e00806000000", "hex");
const tone = Buffer.from(Int16Array.from({ length: 12_000 }, (_, i) => 8000 * Math.sin(i / 10)).buffer);
const mp3 = Buffer.concat(Array(10).fill(Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413)])));
const made = {
    "/images": () => Response.json({ data: [{ b64_json: png.toString("base64") }], usage: { cost: 0.006 } }),
    "/audio/speech": () => new Response(tone, { headers: { "content-type": "audio/pcm;rate=24000;channels=1" } }),
    "/chat/completions": () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { audio: { data: mp3.toString("base64") }, content: "[0.0:] hey" } }], usage: { cost: 0.04 } })}\n`),
};
const PAGE = `<title>Rooms</title><p>From $706 <button onclick="log.textContent = 'reserved'">Reserve</button></p><p id="log">Free</p>`;
const step = (fields) => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });

test("an agent's code and terminal", { timeout: 80000 }, async (t) => {
    await using resources = new AsyncDisposableStack();
    const root = await mkdtemp(join(tmpdir(), "world-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const storage = await openHubStore(join(root, "hub"), { init: true });
    resources.defer(() => storage.close());
    const seed = await storage.store.open("home");
    await seed.files.write("report.pdf", "%PDF");
    await seed.files.write("app/index.html", "<p>Prices</p>");
    await seed.files.write("app/agex.json", JSON.stringify({ needs: { secrets: [{ name: "SHOP_KEY", origins: ["https://shop.example"], in: "header:Authorization", why: "to list prices" }] } }));
    await seed.close();
    const packages = createPackages({ fetch: async (url) => cdn(url) });
    const runner = createChromiumRunner({ executablePath: process.env.CHROME, packages });
    resources.defer(() => runner.close());
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org", "-keyout", join(root, "key"), "-out", join(root, "cert")], { stdio: "ignore" });
    const site = createServer({ key: await readFile(join(root, "key")), cert: await readFile(join(root, "cert")) },
        (_, response) => response.writeHead(200, { "content-type": "text/html" }).end(PAGE));
    await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
    resources.defer(() => { site.closeAllConnections(); site.close(); });
    const browser = createManagedBrowser({
        executablePath: process.env.CHROME, args: ["--ignore-certificate-errors"],
        resolve: async () => {}, dial: () => connect(site.address().port, "127.0.0.1"),
    });
    resources.defer(() => browser.close());
    let calls = [];
    const model = new ScriptedProvider(() => step(calls.length ? { tool_calls: [calls.shift()] } : { text: "Done" }));
    const asked = [];
    const network = async (url, init) => {
        const key = new Headers(init.headers).get("authorization");
        asked.push(`${init.method} ${url}${key ? " " + key : ""}`);
        return Response.json({ available: 3, ...(key && { key }) });
    };
    let key = null;
    const router = { ready: true, options: {
        account: () => ({ key, missing: "this Hub has no account there" }),
        fetchImpl: async (url, { headers }) => {
            asked.push(headers.Authorization);
            return made[url.slice("https://openrouter.ai/api/v1".length)]();
        },
    } };
    const runtime = await openRuntime({ ...storage, model, runner, network, router, browser, allowedSites: ["example.org"] });
    resources.defer(() => runtime.close());
    const { hub } = runtime.studio;
    await hub.openSession("home");
    const { port1, port2 } = new MessageChannel();
    runtime.serve(port1);
    const spoke = new RemoteHub();
    await spoke.connect(port2, { requires: ["sessions", "turns", "approvals", "config", "apps"] });
    resources.defer(() => port2.close());
    await spoke.openSession("home");

    /** What a tool answers the agent. */
    async function use(name, args, ...then) {
        calls = [{ name, args }, ...then];
        const ended = Promise.withResolvers();
        const { runId } = await runtime.send("home", "Go", crypto.randomUUID());
        const stop = hub.watch("home", (update) => { if (update.type === "ended" || (update.type === "snapshot" && !update.live)) ended.resolve(); });
        await ended.promise;
        stop();
        const run = (await hub.getRuns("home")).find((run) => run.runId === runId);
        return run.messages.flatMap(({ parts }) => parts).find(({ kind }) => kind === "tool_result").content;
    }
    const code = (text) => use("run_ts", { code: text });

    await t.test("http and curl", async () => {
        assert.match(await code(`return (await http.fetch("https://shop.example/stock", { as: "json" })).body.available`), /3/);
        assert.match(await use("terminal", { command: "curl -s https://shop.example/stock" }), /"available":3/);
        assert.deepEqual(asked, ["GET https://shop.example/stock", "GET https://shop.example/stock"]);
    });
    await t.test("pdf", async () => {
        assert.match(await code(`return [await pdf.pages("report.pdf"), (await pdf.text("report.pdf"))[0].text, (await pdf.render("report.pdf"))[0].path].join()`),
            /1,Page one,\/workspace\/report-pages\/page-1\.png/);
    });
    await t.test("esbuild, in a page that reaches only its own module", async () => {
        await use("terminal", { command: `mkdir -p app && echo 'export default 1' > app/index.jsx && echo 'a <b>' > app/bad.jsx` });
        assert.match(await use("terminal", { command: "esbuild app/index.jsx --outfile=app/out/bundle.js && cat app/out/bundle.js" }),
            /bundled app\/index\.jsx → app\/out\/bundle\.js[\s\S]*\/\/ jsx true,false\nexport default 1/);
        assert.match(await use("terminal", { command: "esbuild app/bad.jsx --outfile=app/bad.js" }), /error: app\/bad\.jsx:1:2: Unclosed <b>/);
        assert.match(await use("terminal", { command: "esbuild /etc/passwd --outfile=app/bad.js" }), /not found in app\/ or helpers\//);
    });
    await t.test("web and media without an account say so", async () => {
        assert.match(await code(`await web.search("news")`), /web\.search: this runs on OpenRouter, and this Hub has no account there/);
        assert.match(await code(`await media.image({ prompt: "a fox", path: "fox.png" })`), /media\.image: this runs on OpenRouter, and this Hub has no account there/);
    });
    await t.test("media on the Hub's account, its files in the workspace", async () => {
        key = "test";
        asked.length = 0;
        const all = await code(`const [image, speech, music] = await Promise.all([
            media.image({ prompt: "a fox", path: "art/fox.png" }),
            media.speech({ text: "Hello", path: "vo/hello.ogg" }),
            media.music({ prompt: "lo-fi", path: "bed.mp3" }),
        ]);
        const start = async (path) => new TextDecoder("latin1").decode((await fs.read(path)).slice(0, 4));
        return JSON.stringify([image.width, image.cost, speech, music.seconds, music.lyrics[0].line, await start(speech.path)]);`);
        assert.ok(all.includes(JSON.stringify([640, 0.006, { path: "/workspace/vo/hello.ogg", seconds: 0.5 }, 0.26, "hey", "OggS"])), all);
        assert.deepEqual(asked, Array(3).fill("Bearer test"));
        assert.match(await use("terminal", { command: "ls -l art vo" }), /fox\.png[\s\S]*hello\.ogg/);
    });
    await t.test("the browser from code, in the browser tool's tabs, and a delegate in its own", async () => {
        const visit = `const tab = await browser.open("https://example.org/");
            const page = await tab.read();`;
        assert.match(await code(`${visit}
            const failed = async (work) => work().then(() => "taken", (e) => e.message);
            return [tab.id, page.title, page.text.includes("Free"), await failed(() => tab.click(page.find("Reserve", { after: "$706" }))),
                await failed(() => browser.open("https://other.example/"))].join(" | ");`),
        /1 \| Rooms \| true \| .*\(confirm\): code never takes a step that commits.* \| .*no grant for other\.example \(not-granted\)/);
        assert.match(await use("browser", { tab: 1, actions: [{ read: true }] }), /Rooms · https:\/\/example\.org\/[\s\S]*Free/);
        await use("terminal", { command: "ws-sessions ask --wait --name scout 'Look'" }, { name: "run_ts", args: { code:
            `const before = (await browser.tabs()).length;
            ${visit}
            return JSON.stringify([before, page.title, (await browser.tabs()).length]);` } });
        const runs = JSON.stringify(await runtime.studio.activity.delegateRuns("home", "home.scout"));
        assert.ok(runs.includes(JSON.stringify(JSON.stringify([0, "Rooms", 1])).slice(1, -1)), runs);
    });
    await t.test("variables", async () => {
        assert.match(await use("set_variables", { variables: { API_URL: "https://shop.example" } }), /^Set API_URL/);
        assert.match(await code(`return env.API_URL`), /https:\/\/shop\.example/);
        assert.match(await use("terminal", { command: "echo $API_URL" }), /https:\/\/shop\.example/);
        assert.match(await use("set_variables", { variables: { SHOP_KEY: "x" } }), /a secret app\/agex\.json declares/);
        await spoke.setVariables("home", { API_URL: null, REGION: "eu" });
        assert.deepEqual(await spoke.variables("home"), { values: { REGION: "eu" }, hidden: [] });
        assert.match(await code(`return [env.REGION, typeof env.API_URL].join()`), /eu,undefined/);
    });
    await t.test("a key given from a device", async () => {
        const value = "sk_shop_fake_0123456789";
        const bearer = `"Authorization: Bearer $STORE_KEY"`;
        asked.length = 0;
        const answered = use("request_secret", { name: "STORE_KEY", origins: ["https://shop.example"], why: "to list prices" });
        let question;
        while (!(question = (await spoke.approvals("home"))[0])) await new Promise((done) => setTimeout(done, 20));
        assert.equal(question.secret, "STORE_KEY");
        await spoke.giveKey("home", question.id, { label: "Shop", value, origins: ["https://shop.example"] });
        assert.match(await answered, /The person granted STORE_KEY/);
        const curled = await use("terminal", { command: `curl -s -H ${bearer} https://shop.example/prices` });
        assert.match(curled, /"available":3/);
        assert.doesNotMatch(curled, /sk_shop/);
        const fetched = await code(`return (await http.fetch("https://shop.example/prices", { headers: { Authorization: "Bearer " + secret("STORE_KEY") } })).body`);
        assert.doesNotMatch(fetched, /sk_shop/);
        assert.deepEqual(asked, Array(2).fill(`GET https://shop.example/prices Bearer ${value}`));
        await use("terminal", { command: `curl -s -H ${bearer} https://elsewhere.example/` });
        assert.equal(asked.length, 2);

        // Its app has none until the person at the app gives one.
        const app = appPortClient(await spoke.appPort("home"));
        const call = { url: "https://shop.example/prices", method: "GET", headers: [["Authorization", "Bearer ${SHOP_KEY}"]], body: null };
        const reply = await app.request("fetch", call, { onEvent: ({ question }) => {
            if (question) void app.request("keys", { picks: { SHOP_KEY: { entry: question.entries[0].id } } });
        } });
        assert.equal(reply.error, null);
        assert.deepEqual(JSON.parse(new TextDecoder().decode(reply.body)), { available: 3, key: "Bearer ${SHOP_KEY}" });
        app.close();

        // Only the Hub's own file of keys has it.
        const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
        const holding = [];
        for (const { parentPath, name } of files) if ((await readFile(join(parentPath, name))).includes(value)) holding.push(name);
        assert.deepEqual(holding.filter((name) => !name.startsWith("keys.sqlite")), []);
        assert.ok(holding.includes("keys.sqlite"));

        const [{ id, grants }] = await spoke.keys();
        assert.deepEqual(grants.map(({ who, name }) => `${who} ${name}`), ["agent STORE_KEY", "app SHOP_KEY"]);
        await spoke.revokeKey("home", "agent", "STORE_KEY");
        await use("terminal", { command: `curl -s -H ${bearer} https://shop.example/prices` });
        assert.ok(!asked.slice(3).some((line) => line.includes(value)));
        await spoke.removeKey(id);
        assert.deepEqual(await spoke.keys(), []);
    });
});
