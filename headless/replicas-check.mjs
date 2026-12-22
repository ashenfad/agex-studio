// Run after vite build. Use the shipped Studio route, the authenticated
// loopback transport and a persistent browser profile with a cold restart.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { preview } from "vite";
import { ScriptedProvider } from "agex-ts";
import { listenHub } from "./transport/server.mjs";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const root = await mkdtemp(join(tmpdir(), "studio-replicas-"));
const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
const step = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });
const write = word => step({ tool_calls: [{ name: "terminal", args: { command: "echo " + word + " > greeting.txt" } }] });
const model = new ScriptedProvider([
    write("first"), step({ text: "First reply" }), write("second"), step({ text: "Second reply" }),
]);
const runner = { worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } } };
let runtime, storage, server, token, context, page;
let interrupt = false, interrupted = false;
const transfers = [];

async function start(directory, init = false) {
    storage = await openHubStore(join(root, directory), { init, name: "My desktop" });
    if (init) for (const name of ["home", "other"]) await (await storage.store.open(name)).close();
    runtime = await openRuntime({ ...storage, model, runner });
    token = crypto.randomUUID();
    server = await listenHub({ origin, token, serve(port) {
        let pages = 0;
        port.addEventListener("message", ({ data }) => {
            if (data.method === "replicaChanges") {
                transfers.push(data.name);
                if (interrupt) pages = 2;
            }
            // Cut the connection after a block, before the end marker.
            if (pages && data.method === "replicaRead" && --pages === 0) {
                interrupted = true;
                interrupt = false;
                port.postMessage({ type: "disconnect" });
            }
        });
        return runtime.serve(port);
    } });
}

async function stop() {
    await server?.close();
    await runtime?.close();
    storage?.close();
    server = runtime = storage = null;
}

async function launch(offline) {
    context = await chromium.launchPersistentContext(join(root, "device"), {
        offline, chromiumSandbox: true, executablePath: process.env.CHROME,
        viewport: { width: offline ? 390 : 1150, height: 850 },
    });
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", error => console.error(error.message));
    await page.route("https://**/*", route => route.abort());
    const response = await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
    if (offline) assert.ok(response.fromServiceWorker());
}

const button = name => page.getByRole("button", { name, exact: true });
const text = value => page.getByText(value, { exact: true });
// Closed to start with, once this device has a session.
async function onHub() {
    const list = page.locator("details", { has: page.getByText(/^On Hub \(\d+\)$/) });
    if (!await list.evaluate(element => element.open)) await list.locator("summary").click();
}
const message = () => page.getByLabel("Message", { exact: true });
// The first time on the landing page, then from Settings.
async function connect() {
    if (await button("Settings").count()) {
        await button("Settings").click();
        await page.getByRole("tab", { name: "Hub" }).click();
    }
    const form = page.locator("details", { has: page.getByLabel("Hub URL") });
    if (!await form.evaluate(element => element.open)) await form.locator("summary").click();
    await page.getByLabel("Hub URL").fill(server.url);
    await page.getByLabel("Token").fill(token);
    await button("Connect").click();
}
// A phone shows the chat or the workbench, a wide window both.
const narrow = () => page.viewportSize().width < 769;
async function sessions() {
    if (narrow()) await button("Show the sessions").click();
}
async function settled() {
    await page.getByRole("dialog", { name: "Settings" }).getByText("Connected", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
}
// A row's tools show, and take clicks, once the pointer is over it.
async function download(title) {
    await page.locator("li", { hasText: title }).hover();
    await button("Download " + title).click();
}
async function remove(title) {
    await page.locator("li", { hasText: title }).hover();
    await button("More for " + title).click();
    await button("Delete…").click();
    await page.getByRole("dialog").getByText("This device only").click();
    await button("Remove from this device").click();
}
async function file(word) {
    if (narrow()) await button("Show the app, files and schedules").click();
    await page.getByRole("tab", { name: /^Files/ }).click();
    await button("greeting.txt").click();
    const dialog = page.getByRole("dialog", { name: "greeting.txt" });
    await dialog.waitFor();
    await dialog.locator("pre").waitFor();
    assert.equal((await dialog.locator("pre").innerText()).trim(), word);
    await page.keyboard.press("Escape");
    if (narrow()) await button("Show the chat").click();
}

try {
    await start("desktop", true);
    await launch(false);
    // A fresh installation starts pairing in Settings. A saved Hub
    // later appears in the host switcher, verified below.
    const local = await context.browser().newPage();
    await local.route("https://**/*", route => route.abort());
    await local.goto(origin + "/", { waitUntil: "domcontentloaded" });
    await local.getByRole("button", { name: "Settings", exact: true }).click();
    assert.equal(await local.getByLabel("Studio host").count(), 0);
    await local.getByRole("tab", { name: "Sync & sharing" }).click();
    await local.getByRole("button", { name: "Pair a Hub" }).click();
    await local.getByLabel("Device name", { exact: true }).fill("Phone");
    await local.getByLabel("GitHub token", { exact: true }).fill("test-only");
    assert.ok(await local.getByRole("button", { name: "Request pairing" }).isEnabled());
    await local.close();
    await connect();
    await button("Download home").waitFor();
    await button("Download other").waitFor();
    assert.deepEqual(transfers, []);
    await download("home");
    await message().fill("Write a greeting");
    await button("Send").click();
    await text("First reply").waitFor();
    await file("first");
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active?.state === "activated");
    assert.equal(await page.evaluate(t => [localStorage, sessionStorage].some(store => JSON.stringify(store).includes(t)), token), false);
    assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some(db => db.name === "agex-studio")), false);
    await context.close();

    // The browser and the agent go their separate ways.
    assert.equal((await runtime.send("home", "Change it", "owner")).type, "started");
    await launch(true);
    await text("First reply").waitFor();
    await file("first");
    await message().fill("Offline idea");
    assert.ok(await button("Send").isDisabled());
    await sessions();
    assert.equal(await button("Download other").isVisible(), false);
    await onHub();
    assert.ok(await button("Download other").isDisabled());
    await button("Close the sessions").click({ position: { x: 380, y: 400 } });
    for (let i = 0; i < 100 && (await runtime.studio.hub.getRuns("home")).length < 2; i++) await delay(50);
    assert.equal((await runtime.studio.hub.getRuns("home")).length, 2);
    await stop();
    await context.setOffline(false);

    await start("different", true);
    await connect();
    await page.getByRole("dialog", { name: "Settings" }).getByText(/Different Hub/).waitFor();
    await page.keyboard.press("Escape");
    await stop();
    await start("desktop");
    interrupt = true;
    await connect();
    await page.getByRole("dialog", { name: "Settings" }).getByText(/Connection lost/).waitFor();
    assert.equal(interrupted, true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await text("First reply").waitFor();
    assert.equal(await text("Second reply").count(), 0);
    await file("first");
    await connect();
    await settled();
    await text("Second reply").waitFor();
    assert.equal(await text("Second reply").count(), 1);
    assert.equal(await message().inputValue(), "Offline idea");
    assert.equal(model.seen.length, 4);
    await file("second");
    assert.deepEqual([...new Set(transfers)], ["home"]);

    // Hold the send acknowledgement until the original chat unmounts.
    const refusal = Promise.withResolvers();
    runtime.studio.hub.sendTracked = () => refusal.promise;
    await button("Send").click();
    await message().fill("Next thought");
    await sessions();
    await onHub();
    await download("other");
    await page.waitForFunction(() => document.querySelector("textarea")?.value === "");
    await message().fill("Other draft");
    refusal.resolve({ type: "not-sent", message: "Session busy" });
    const restored = "Offline idea\n\nNext thought";
    await page.waitForFunction(value => Object.values(sessionStorage).includes(value), restored, { timeout: 5000 });
    assert.equal(await message().inputValue(), "Other draft");
    await sessions();
    await page.getByRole("button", { name: /^Write a greeting/ }).click();
    assert.equal(await message().inputValue(), restored);
    assert.equal(model.seen.length, 4);

    await sessions();
    await remove("other");
    await onHub();
    await button("Download other").waitFor();
    await remove("Write a greeting");
    await button("Download Write a greeting").waitFor();
    assert.equal((await runtime.studio.hub.getRuns("home")).length, 2);
    await page.keyboard.press("Escape");
    await button("Settings").click();
    await page.getByRole("tab", { name: "Hub" }).click();
    await page.getByRole("link", { name: "Use this browser on its own" }).click();
    await page.waitForURL(origin + "/");
    await button("Show the sessions").click();
    await page.getByLabel("Studio host").selectOption("/hub/");
    await page.waitForURL(origin + "/hub/");
    await page.getByText(/^On Hub \(\d+\)$/).waitFor();
    await onHub();
    await button("Download Write a greeting").waitFor();
    assert.ok(await button("Download Write a greeting").isDisabled());
    console.log("Selective downloads, cold offline chat and files, draft, wrong Hub, interruption, retry and removal passed.");
} catch (error) {
    if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(0, 900));
    throw error;
} finally {
    await context?.close();
    await stop();
    await vite.close();
    await rm(root, { recursive: true, force: true });
}
