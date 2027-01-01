// Stop two downloads between pages. The first chat should update before
// the second finishes, and the second survive a disconnect. Loopback only.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { step } from "./check/scripted.mjs";
import { download, shot, until, withStudio } from "./check/studio.mjs";

const model = new ScriptedProvider(() => step({ text: "A response" }));
let pause = false;
let release;
const pulls = [];
function relay(port, serve) {
    const { port1, port2 } = new MessageChannel();
    let pages = 0;
    port.onmessage = ({ data }) => {
        if (data.method === "replicaChanges") pulls.push(data.name);
        port2.postMessage(data);
    };
    port2.onmessage = ({ data }) => {
        const send = () => port.postMessage(data);
        if (pause && data.value?.bytes?.length === 1024 * 1024 && ++pages % 2 === 0) release = send;
        else send();
    };
    const stop = serve(port1);
    return () => { stop(); port2.close(); };
}

await withStudio({ model, serve: relay }, async ({ runtime, newPage, open, connect, listen, hangUp }) => {
    const { port1, port2 } = new MessageChannel();
    runtime.serve(port1);
    const other = new RemoteHub();
    await other.connect(port2);
    async function write(name, message) {
        await other.openSession(name);
        const ended = Promise.withResolvers();
        const leave = other.watch(name, ({ type }) => { if (type === "ended") ended.resolve(); });
        assert.equal((await other.send(name, message)).type, "started");
        await ended.promise;
        leave();
    }
    const first = await other.createSession();
    const second = await other.createSession();
    await write(first, "First chat");
    await write(second, "Second chat");
    const page = await newPage();
    const text = value => page.locator(".messages").getByText(value, { exact: true });
    const draft = page.getByLabel("Message", { exact: true });
    const progress = page.locator("header").getByRole("progressbar", { name: /Updating session · \d+%/ });
    const row = page.locator("nav").getByRole("progressbar");
    async function reconnect() {
        await listen();
        await connect(page);
        await page.keyboard.press("Escape");
    }
    await open(page);
    await download(page, "Second chat");
    await text("Second chat").waitFor();
    await download(page, "First chat");
    await text("First chat").waitFor();
    await draft.fill("Keep this draft");
    await hangUp();
    await page.locator("nav").getByText("Offline", { exact: true }).waitFor();

    // The newest comes first in a scan.
    for (const [name, message] of [[second, "Second update"], [first, "First update"]]) {
        const { ws } = runtime.studio.opened(name);
        await ws.files.write("data.txt", "x".repeat(2_500_000));
        await ws.commit({});
        await write(name, message);
    }
    pulls.length = 0;
    pause = true;
    await reconnect();
    await progress.waitFor();
    await row.waitFor();
    assert.deepEqual(pulls, [first]);
    const amount = Number(await progress.getAttribute("aria-valuenow"));
    assert.ok(amount > 0 && amount < 100);
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("button", { name: "Show the sessions" }).waitFor();
    await progress.waitFor();
    assert.equal(await draft.inputValue(), "Keep this draft");
    await text("First chat").waitFor();
    assert.equal(await text("First update").count(), 0);
    await shot(page, "updating");
    release();
    await text("First update").waitFor();
    assert.equal(await draft.inputValue(), "Keep this draft");
    await page.setViewportSize({ width: 1200, height: 850 });
    await row.waitFor();
    await page.locator("nav li button").filter({ hasText: "Second chat" }).first().click();
    await progress.waitFor();
    assert.deepEqual(pulls, [first, second]);
    await hangUp();
    await page.getByText("Copy may be behind").waitFor();
    await text("Second chat").waitFor();
    assert.equal(await text("Second update").count(), 0);
    pause = false;
    await reconnect();
    await text("Second update").waitFor();
    assert.deepEqual(pulls, [first, second, second]);
    await until(async () => !await progress.count(), "Progress remained after the chat caught up");
    other.disconnect();
});
