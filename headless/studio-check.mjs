// Run after vite build. What Studio's own chat, schedules and settings do
// for a Hub's session: approve, stop, resume, control a schedule, and
// forget the Hub. A scripted model, loopback only.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { ScriptedProvider } from "agex-ts";
import { listenHub } from "./transport/server.mjs";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const step = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });
const ask = domain => step({ tool_calls: [{ name: "request_sites", args: { domains: [domain], why: "Read the status" } }] });
const model = new ScriptedProvider([
    ask("example.org"), step({ text: "Approved and read" }), ask("example.com"),
    step({ fail: "provider" }), step({ text: "Carried on" }),
]);
const runner = { worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } } };
const resources = new AsyncDisposableStack();
let page;
try {
    const root = await mkdtemp(join(tmpdir(), "studio-check-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    resources.defer(() => vite.close());
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const storage = await openHubStore(join(root, "desk"), { init: true, name: "Desk" });
    resources.defer(() => storage.close());
    const home = await storage.store.open("home");
    // Due once a year, so it only runs when asked.
    await home.files.write("cron/yearly.cron", "# home=home since=2026-03-01T00:00Z\n0 0 1 1 * echo ran >> /workspace/ran.txt\n");
    await home.commit({});
    await home.close();
    const runtime = await openRuntime({ ...storage, model, runner, browser: { tools: () => [] } });
    resources.defer(() => runtime.close());
    const token = crypto.randomUUID();
    const server = await listenHub({ origin, token, serve: port => runtime.serve(port) });
    resources.defer(() => server.close());
    const browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROME });
    resources.defer(() => browser.close());

    page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**/*", route => route.abort());
    const button = name => page.getByRole("button", { name, exact: true });
    const text = value => page.getByText(value, { exact: true });
    const message = page.getByLabel("Message", { exact: true });
    const settings = page.getByRole("dialog", { name: "Settings" });

    await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
    await page.getByText("Use a Hub on this computer").click();
    await page.getByLabel("Hub URL").fill(server.url);
    await page.getByLabel("Token").fill(token);
    await button("Connect").click();
    await page.locator("li", { hasText: "home" }).hover();
    await button("Download home").click();

    // The agent waits for an answer, and a message for its next step.
    await message.fill("Check the status");
    await button("Send").click();
    await button("Allow it").waitFor();
    await message.fill("Next idea");
    await message.press("Enter");
    await page.getByText(/^Queued · reaches the agent/).waitFor();
    assert.equal(await message.inputValue(), "");
    await button("Allow it").click();
    await text("Approved and read").waitFor();
    assert.equal(model.seen.length, 2);
    assert.match(JSON.stringify(model.seen[1]), /Next idea/);

    // Stop a waiting turn. Its question goes with it.
    await message.fill("Another idea");
    await button("Send").click();
    await button("Allow it").waitFor();
    await button("Stop").click();
    await button("Allow it").waitFor({ state: "hidden" });
    await message.fill("Still here");
    await page.waitForFunction(() => !document.querySelector('[aria-label="Send"]')?.disabled);
    assert.equal(model.seen.length, 3);

    // A turn cut short holds new messages until it's resumed.
    await button("Send").click();
    await button("Resume it").waitFor({ timeout: 40000 });
    await page.getByText("Resume the last turn or set it aside first.").waitFor();
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await button("Resume it").click();
    await text("Carried on").waitFor();
    await button("Resume it").waitFor({ state: "hidden" });

    // A schedule is held and let go on the Hub. Its command comes from the copy.
    await page.getByRole("tab", { name: "Schedules" }).click();
    const row = page.getByRole("group", { name: "yearly" });
    await row.getByRole("button", { name: "Pause" }).click();
    await row.getByRole("button", { name: "Resume" }).waitFor();
    assert.ok(await row.getByRole("button", { name: "Run now" }).isDisabled());
    await row.getByRole("button", { name: "Resume" }).click();
    await row.getByRole("button", { name: "Pause" }).waitFor();
    await row.getByRole("button", { name: "Run now" }).click();
    await page.getByRole("tab", { name: /^Files/ }).click();
    await button("ran.txt").waitFor();
    await page.getByRole("tab", { name: "Schedules" }).click();
    await page.getByRole("button", { name: /yearly/ }).first().click();
    await page.getByText(/echo ran/).first().waitFor();
    assert.equal(await page.getByLabel("Allow scheduled delegation").count(), 0);

    // Every session's background work, from Settings.
    await button("Settings").click();
    await settings.getByRole("tab", { name: "Hub" }).click();
    await button("Pause all background work").click();
    await button("Resume all background work").waitFor();
    await page.keyboard.press("Escape");
    await page.getByText(/All background work on the Hub is paused/).waitFor();
    assert.ok(await row.getByRole("button", { name: "Run now" }).isDisabled());
    await button("Settings").click();
    await settings.getByRole("tab", { name: "Hub" }).click();
    await button("Resume all background work").click();
    await button("Pause all background work").waitFor();

    // Forgetting takes the copies too, and leaves the Hub alone.
    await button("Forget Hub…").click();
    await settings.getByText(/also removes the downloaded session from this device/).waitFor();
    await button("Forget Hub").click();
    await page.getByText("Connect to a Studio Hub").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("agex-connected-hub") || null), null);
    assert.ok((await runtime.studio.hub.getRuns("home")).length >= 2);
    assert.deepEqual(errors, []);
    console.log("Approval, a held message, Stop, Resume, schedules, background pause and forgetting the Hub passed.");
} catch (error) {
    if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(0, 900));
    throw error;
} finally {
    await resources.disposeAsync();
}
