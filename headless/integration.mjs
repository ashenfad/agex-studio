// Exercise the actual browser UI and worker against a displayless host.
// No network service or paid provider is involved.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { createServer } from "vite";
import { ScriptedProvider } from "agex-ts";
import { serveApps } from "./apps/apps-page.mjs";
import { createManagedBrowser } from "./browser/index.js";
import { createChromiumRunner } from "./chromium/index.js";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";
import { listenHub } from "./transport/server.mjs";

const code = `
    await db.query("CREATE TABLE checks (id INTEGER PRIMARY KEY, name TEXT)")
    await db.query("INSERT INTO checks VALUES (1, 'Calendar')")
    await fs.write("app/index.html", \`<h1></h1><script type="module">
        const kv = agex.kvStore();
        await kv.set("seen", new Uint8Array([7]));
        await agex.db.query("INSERT INTO checks VALUES (2, 'A test')");
        const { rows } = await agex.db.query("SELECT count(*) AS n FROM checks");
        document.querySelector("h1").textContent = "Calendar " + rows[0].n + " " + (await kv.get("seen"))[0] + " " + await getCacheValue("mood");
    </script>\`)
    await cache.set("mood", "sunny")
    return 42
`;
const tool = (name, args) => ({ tool_calls: [{ name, args }] });
const final = "Saved the calendar.";
const steps = [
    tool("request_sites", { domains: ["example.org"], why: "Check the documentation" }),
    tool("run_ts", { code }),
    tool("test_app", { actions: [{ waitUntil: "document.querySelector('h1').textContent" }, { read: "h1" }, { screenshot: true }] }),
    { text: final },
];
const release = Promise.withResolvers();
let calls = 0;
const model = new ScriptedProvider(async () => {
    const index = calls++;
    // The final reply must be committed with no clients watching.
    if (index === 3) await release.promise;
    return { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...steps[index] };
});

const root = await mkdtemp(join(tmpdir(), "studio-integration-"));
const launch = { executablePath: process.env.CHROME };
const runner = createChromiumRunner(launch);
const browser = createManagedBrowser({ ...launch, serveApps });
const vite = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
let client, server, storage, runtime;
try {
    await vite.listen();
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const token = crypto.randomUUID();
    storage = await openHubStore(join(root, "hub"), { init: true, name: "Home" });
    const home = await storage.store.open("home");
    await home.files.write("cron/probe.cron", `# home=home since=2020-01-01T00:00Z
@at 2099-01-01T00:00:00Z run-ts -e 'console.log(6 * 7)' > scheduled.txt
`);
    await home.close();
    runtime = await openRuntime({ ...storage, model, runner, browser });
    server = await listenHub({ origin, token, serve: runtime.serve });
    client = await chromium.launch({ ...launch, chromiumSandbox: true });
    async function connect() {
        const page = await client.newPage();
        page.setDefaultTimeout(30000);
        await page.goto(origin + "/headless/spoke/");
        await page.getByLabel("Hub URL").fill(server.url);
        await page.getByLabel("Token").fill(token);
        await page.getByRole("button", { name: "Connect", exact: true }).click();
        await page.getByLabel("Session").waitFor();
        return page;
    }
    const first = await connect();
    await first.getByLabel("Message").fill("Create a calendar");
    await first.getByRole("button", { name: "Send" }).click();
    await first.getByRole("button", { name: "Allow it" }).waitFor();
    await first.close();
    assert.equal(calls, 1);
    const next = await connect();
    await next.getByRole("button", { name: "Allow it" }).click();
    await next.getByText(/test_app ·/).first().waitFor();
    await next.close();
    release.resolve();
    const until = Date.now() + 90000;
    const runs = () => runtime.studio.hub.getRuns("home");
    while (!(await runs()).length && Date.now() < until) await delay(50);
    const [run] = await runs();
    assert.equal(run?.status, "completed");
    const results = run.messages.flatMap(m => m.parts).filter(p => p.kind === "tool_result");
    assert.deepEqual(results.map(p => p.name), ["request_sites", "run_ts", "test_app"]);
    for (const result of results) assert.ok(!result.isError, result.content);
    assert.match(results[1].content, /42/);
    assert.match(results[2].content, /Calendar 2 7 sunny/);
    assert.ok(results[2].images.length, results[2].content);
    const db = await runtime.apps.database("home");
    assert.equal((await db.query("SELECT name FROM checks")).rows[0].name, "Calendar");
    // The test wrote to a copy, gone with it.
    assert.equal((await db.query("SELECT count(*) AS n FROM checks")).rows[0].n, 1);
    assert.deepEqual(await readdir(join(root, "hub", "databases", ".tests")), []);
    const reopened = await connect();
    await reopened.getByText(final, { exact: true }).waitFor();
    assert.equal(await reopened.locator("article").count(), 1);
    assert.equal(calls, 4);
    await reopened.getByText("Schedules", { exact: true }).click();
    const probe = reopened.getByRole("group", { name: "probe" });
    const button = name => probe.getByRole("button", { name, exact: true });
    await button("Pause on Hub").click();
    await button("Resume on Hub").waitFor();
    assert.ok(await button("Run now").isDisabled());
    await button("Resume on Hub").click();
    await button("Run now").click();
    await probe.getByText(/Last run · ok/).waitFor();
    const output = await runtime.studio.opened("home").ws.files.readText("scheduled.txt");
    assert.equal(output.trim(), "42");
    assert.equal(calls, 4);
    console.log("Approval across disconnect, worker, SQLite, app screenshot, reload and scheduled TypeScript passed.");
} finally {
    release.resolve();
    await client?.close();
    await server?.close();
    await runtime?.close();
    await browser.close();
    await runner.close();
    storage?.close();
    await vite.close();
    await rm(root, { recursive: true, force: true });
}
