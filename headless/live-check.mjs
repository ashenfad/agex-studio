// The agent looks at, and acts in, the app its owner has open: on the
// device they used last, behind another tab, and on a phone showing the
// chat. A scripted model, loopback only.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ScriptedProvider } from "agex-ts";
import { appsFile, serveAppsSite } from "./apps/apps-page.mjs";
import { createManagedBrowser } from "./browser/index.js";
import { step, use } from "./check/scripted.mjs";
import { chrome, download, shot, until, withStudio } from "./check/studio.mjs";
import { settleFork } from "../src/lib/store.js";

const app = title => `<h1>${title}</h1><input id="name"><button onclick="document.querySelector('h1').textContent = 'Clicked'">Go</button>`;
const look = use("test_app", { live: true, actions: [
    { read: "#name", prop: "value" }, { eval: "innerWidth + 'x' + innerHeight", label: "size" }, { screenshot: true },
] });
const done = step({ text: "Seen" });
/** Held until the agent is to look. */
const looks = Promise.withResolvers();
const model = new ScriptedProvider([
    use("test_app", { live: true, actions: [
        { read: "#name", prop: "value" }, { startRecording: "h1", path: "shots/live.png" },
        { click: "button" }, { read: "h1" }, { wait: 400 }, { endRecording: true },
        { eval: "innerWidth + 'x' + innerHeight", label: "size" }, { screenshot: true, path: "shots/page.png" },
    ] }), done,
    look, done, look, done,
    use("file_write", { path: "app/index.html", content: app("After") }), looks.promise, done,
    look, done,
]);
async function seed(store) {
    const ws = await store.open("home");
    await ws.files.write("app/index.html", app("Before"));
    await settleFork(ws, { title: "home", createdAt: 1, updatedAt: 1 }, undefined, "test");
    await ws.close();
}
let origin = "";
const site = await serveAppsSite(path => appsFile(path, origin));
const browser = createManagedBrowser({ executablePath: chrome });

/** In the page: while `holding`, what a finished turn has the preview do
 *  in a moment waits for `letGo`. */
function heldReloads() {
    const { setTimeout: later, clearTimeout: clear } = window;
    const due = new Map();
    window.setTimeout = (fn, ms, ...rest) => {
        const id = later(window.holding && ms === 300 ? () => {} : fn, ms, ...rest);
        if (window.holding && ms === 300) due.set(id, fn);
        return id;
    };
    window.clearTimeout = (id) => { due.delete(id); clear(id); };
    window.letGo = () => { window.holding = false; for (const fn of due.values()) fn(); due.clear(); };
}

await withStudio({ model, seed, hub: { browser }, args: site.args }, async ({ runtime, newPage, open, origin: at }) => {
    origin = at;
    const runs = () => runtime.studio.hub.getRuns("home");
    /** What the agent's look gave, once the turn ended. */
    async function results(count) {
        await until(async () => { const all = await runs(); return all.length === count && all.at(-1).status === "completed"; }, "The turn never ended");
        return (await runs()).at(-1).messages.flatMap(({ parts }) => parts).filter(({ kind }) => kind === "tool_result");
    }
    /** The size the app said it had, and its picture's width. */
    function sizes(result) {
        const [, width, height] = /\[size\] → "?(\d+)x(\d+)/.exec(result.content) ?? assert.fail(result.content);
        assert.equal(result.images.length, 1, result.content);
        const bytes = Buffer.from(result.images[0].data, "base64");
        // A PNG's width, or a WebP's.
        const picture = bytes.toString("latin1", 1, 4) === "PNG" ? bytes.readUInt32BE(16) : bytes.readUInt16LE(26) & 0x3fff;
        if (process.env.SHOT) writeFileSync(join(process.env.SHOT, `live-agent-${width}x${height}.png`), bytes);
        return { width: Number(width), height: Number(height), picture };
    }
    async function device(viewport) {
        const page = await newPage({ viewport, allow: "https://apps.agex.studio" });
        await page.addInitScript(heldReloads);
        await open(page);
        await download(page, "home");
        const frame = page.frameLocator('iframe[title="App preview"]');
        return {
            page, frame,
            async ask() {
                await page.getByLabel("Message", { exact: true }).fill("Look at this");
                await page.getByRole("button", { name: "Send", exact: true }).click();
            },
        };
    }

    // What they typed is there, and the click shows on their screen.
    const desk = await device();
    await desk.frame.locator("#name").fill("Ada");
    await desk.ask();
    const [first] = await results(1);
    assert.ok(!first.isError, first.content);
    assert.match(first.content, /^The preview is \d+×\d+\./);
    assert.match(first.content, /read #name → Ada/);
    assert.match(first.content, /read h1 → Clicked/);
    await desk.frame.getByRole("heading", { name: "Clicked" }).waitFor();
    assert.match(first.content, /grid recording: \d+ frames .*ms/);
    assert.equal(first.images.length, 2);
    for (const name of ["live", "page"]) {
        assert.ok(first.content.includes("saved /workspace/shots/" + name + ".png"), first.content);
        const png = await runtime.studio.opened("home").ws.files.read("shots/" + name + ".png");
        assert.equal(Buffer.from(png).toString("latin1", 1, 4), "PNG");
    }
    const open1 = sizes({ ...first, images: first.images.slice(0, 1) });
    assert.ok(open1.picture > 300, "The picture was blank");
    await shot(desk.page, "live-desk");

    // Behind the files it has its size, and stays out of sight.
    const iframe = desk.page.locator('iframe[title="App preview"]');
    await desk.page.getByRole("tab", { name: /^Files/ }).click();
    await iframe.waitFor({ state: "hidden" });
    await desk.ask();
    const [behind] = await results(2);
    const open2 = sizes(behind);
    assert.equal(open2.width, open1.width);
    assert.ok(Math.abs(open2.height - open1.height) < 8, `${open2.height} for ${open1.height}`);
    assert.match(behind.content, /read #name → Ada/);
    assert.ok(await iframe.isHidden());

    // On a phone, from the chat, where only one of them shows.
    await desk.page.evaluate(() => { window.holding = true; });
    const phone = await device({ width: 390, height: 844 });
    await phone.page.getByLabel("Message", { exact: true }).waitFor();
    await phone.page.getByRole("button", { name: "Show the app, files and schedules" }).click();
    await phone.frame.locator("#name").fill("Grace");
    await phone.page.getByRole("button", { name: "Show the chat" }).click();
    await phone.ask();
    const [small] = await results(3);
    assert.match(small.content, /read #name → Grace/);
    const open3 = sizes(small);
    assert.equal(open3.width, 390);
    assert.ok(open3.height > 500 && open3.picture > 300, JSON.stringify(open3));
    await shot(phone.page, "live-phone");
    await phone.page.context().close();

    // What the turn itself changed isn't there yet, and the agent is told:
    // not even when it's in the copy here (coming back to the page syncs),
    // and the preview was still to go on with the turn before.
    await desk.ask();
    await desk.page.getByText("Wrote").waitFor();
    await desk.page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await desk.page.waitForTimeout(1000);
    await desk.page.evaluate(() => window.letGo());
    await desk.page.waitForTimeout(500);
    looks.resolve(look);
    const [, stale] = await results(4);
    assert.match(stale.content, /read #name → Ada/);
    assert.match(stale.content, /doesn't have your latest changes/);
    await desk.page.getByRole("tab", { name: "App" }).click();
    await desk.frame.getByRole("heading", { name: "After" }).waitFor();

    // A turn nobody started leaves it alone.
    const chat = runtime.studio.opened("home");
    await chat.session.inbox.putSchedule("Look", { origin: "probe", fire: "look", final: true });
    await chat.checkWake();
    const [refused] = await results(5);
    assert.ok(refused.isError);
    assert.match(refused.content, /didn't start this turn/);
    console.log("An agent saw and used the open app, behind the files, on a phone's chat, and not in a turn of its own.");
}).finally(() => Promise.all([site.close(), browser.close()]));
