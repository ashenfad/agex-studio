// Run after vite build. In the shipped Studio connected to a Hub: a
// delegate, an agent task, a call going on in the background, and
// messages sent while a turn runs.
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
import { createChromiumRunner } from "./chromium/index.js";

const step = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });
const use = (name, args) => step({ tool_calls: [{ name, args }] });
const TASK = "const say = agex.task({ name: 'say', instructions: 'Say it', params: {}, returns: { type: 'string' } })\nconsole.log('task said ' + await say({}))";
const NAP = "await new Promise(r => setTimeout(r, 6000))\nawait fs.writeFile('nap.txt', 'slept well')\nconsole.log('slept')";
/** Lets the delegate answer. */
const gate = Promise.withResolvers();
const seen = [];
const model = new ScriptedProvider(async sent => {
    const told = sent.filter(([r]) => r !== "system"), text = told.map(([, t]) => t).join("\n"), last = told.at(-1)[1];
    seen.push(last);
    if (sent.some(([r, t]) => r === "user" && t.includes("you are a delegate of"))) { await gate.promise; return step({ text: "Three red ones." }); }
    if (text.includes("Say it") && !text.includes("Use a task")) return use("run_ts", { code: "await task.success('hi there')" });
    if (last.includes("delegate home.scout")) return step({ text: "The scout found three." });
    if (last.includes("Ask the scout")) return use("terminal", { command: "ws-sessions ask --name scout 'Count them'" });
    if (last.includes("Use a task")) return use("run_ts", { code: TASK });
    if (last.includes("task said")) return step({ text: "Task: " + last.match(/task said .*/)[0] });
    if (last.includes("What takes so long")) return step({ text: "Still napping." });
    if (last.includes("Take a nap")) return use("run_ts", { code: NAP });
    if (last.includes("slept well")) return step({ text: "It slept." });
    if (last.includes("slept")) return use("terminal", { command: "cat nap.txt; ws-ps" });
    if (last.includes("Hold")) { await new Promise(r => setTimeout(r, 4000)); return step({ text: "Held." }); }
    return step({ text: "ok: " + last.slice(0, 60) });
});
const launch = process.env.CHROME ? { executablePath: process.env.CHROME } : {};
const resources = new AsyncDisposableStack();
let page;
try {
    const root = await mkdtemp(join(tmpdir(), "deleg-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    resources.defer(() => vite.close());
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const storage = await openHubStore(join(root, "desk"), { init: true, name: "Desk" });
    resources.defer(() => storage.close());
    const home = await storage.store.open("home"); await home.commit({}); await home.close();
    const runner = createChromiumRunner(launch);
    resources.defer(() => runner.close());
    const runtime = await openRuntime({ ...storage, model, runner });
    resources.defer(() => runtime.close());
    const token = crypto.randomUUID();
    const server = await listenHub({ origin, token, serve: port => runtime.serve(port) });
    resources.defer(() => server.close());
    const browser = await chromium.launch({ chromiumSandbox: true, ...launch });
    resources.defer(() => browser.close());
    page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
    page.setDefaultTimeout(15000);
    const errors = []; page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const say = async text => { await page.getByLabel("Message", { exact: true }).fill(text); await button("Send").click(); };
    await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
    await page.getByText("Use a Hub on this computer").click();
    await page.getByLabel("Hub URL").fill(server.url); await page.getByLabel("Token").fill(token);
    await button("Connect").click();
    await page.locator("li", { hasText: "home" }).hover();
    await button("Download home").click();

    // A delegate at work, followed live, then its answer waking the chat.
    await say("Ask the scout");
    const card = page.locator(".strip .card", { hasText: "scout" });
    await card.waitFor();
    await card.click();
    await page.getByText("A delegate: working, read-only").waitFor();
    await page.getByText("Count them").first().waitFor();
    gate.resolve();
    await page.getByText("Three red ones.").waitFor();
    await page.getByText("A delegate: its transcript, read-only").waitFor();
    await page.getByRole("button", { name: /back to/ }).click();
    await page.getByText("The scout found three.").waitFor();

    // An agent task, run by code the Hub's browser runs.
    await say("Use a task");
    await page.getByText("Task: task said hi there").waitFor();

    // A call left running once the person speaks over it.
    await say("Take a nap");
    await button("Stop").waitFor(); await page.waitForTimeout(700);
    await say("What takes so long");
    await page.getByText(/Queued · reaches/).waitFor();
    await page.getByText("in the background: 1 running").waitFor();
    await page.getByText("Still napping.").waitFor();
    await page.getByText("It slept.").waitFor({ timeout: 20000 });
    await page.getByText("in the background: 1 running").waitFor({ state: "hidden" });

    // A message taken back before the turn reached it.
    await say("Hold"); await button("Stop").waitFor(); await say("Not this");
    await button("Take it back").click();
    await page.waitForFunction(() => document.querySelector("textarea").value === "Not this");
    await page.getByText("Held.").waitFor();
    assert.ok(!seen.some(t => t.includes("Not this")));
    assert.deepEqual(errors, []);
    console.log("A delegate, a task, a background call and a withdrawn message passed.");
} catch (error) {
    if (page && process.env.SHOT) await page.screenshot({ path: process.env.SHOT }).catch(() => {});
    console.log("The model last saw", seen.slice(-4));
    throw error;
} finally {
    await resources.disposeAsync();
}
