// What a Hub agent's code and terminal reach beyond the workspace, called
// as an agent calls it, in a real Chromium worker. The network and pdf.js
// are stand-ins.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { createChromiumRunner } from "./chromium/index.js";
import { createPackages } from "./chromium/packages.js";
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
    await seed.close();
    const packages = createPackages({ fetch: async () => new Response(pdfjs, { headers: { "content-type": "text/javascript" } }) });
    const runner = createChromiumRunner({ executablePath: process.env.CHROME, packages });
    resources.defer(() => runner.close());
    let calls = [];
    const model = new ScriptedProvider(() => step(calls.length ? { tool_calls: [calls.shift()] } : { text: "Done" }));
    const asked = [];
    const network = async (url, init) => {
        asked.push(`${init.method} ${url}`);
        return Response.json({ available: 3 });
    };
    const runtime = await openRuntime({ ...storage, model, runner, network });
    resources.defer(() => runtime.close());
    const { hub } = runtime.studio;
    await hub.openSession("home");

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
});
