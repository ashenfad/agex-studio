// What a Hub agent's code and terminal reach beyond the workspace, called
// as an agent calls it, in a real Chromium worker. The network and pdf.js
// are stand-ins.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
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
const step = (fields) => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });

test("an agent's code and terminal", { timeout: 60000 }, async (t) => {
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
    const packages = createPackages({ fetch: async () => new Response(pdfjs, { headers: { "content-type": "text/javascript" } }) });
    const runner = createChromiumRunner({ executablePath: process.env.CHROME, packages });
    resources.defer(() => runner.close());
    let calls = [];
    const model = new ScriptedProvider(() => step(calls.length ? { tool_calls: [calls.shift()] } : { text: "Done" }));
    const asked = [];
    const network = async (url, init) => {
        const key = new Headers(init.headers).get("authorization");
        asked.push(`${init.method} ${url}${key ? " " + key : ""}`);
        return Response.json({ available: 3, ...(key && { key }) });
    };
    const runtime = await openRuntime({ ...storage, model, runner, network });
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
    async function use(name, args) {
        calls = [{ name, args }];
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
    await t.test("web without an account says so", async () => {
        assert.match(await code(`await web.search("news")`), /web\.search: this runs on OpenRouter, and this Hub has no account there/);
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
