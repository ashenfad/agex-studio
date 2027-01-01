// An app full screen: nothing of the studio's over it but a button, which
// drags, says how the turn goes and opens the chat over the app; and Esc,
// typed in the app. A scripted model, loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { appsFile, serveAppsSite } from "./apps/apps-page.mjs";
import { step } from "./check/scripted.mjs";
import { download, shot, until, withStudio } from "./check/studio.mjs";
import { settleFork } from "../src/lib/store.js";

const app = `<style>body{margin:0;font:16px sans-serif;color:#eee;background:#16324f}main{padding:2rem}</style>
<main><h1>Tides</h1><input id="name"><button onclick="document.querySelector('dialog').showModal()">Open</button>
<button id="mine" onkeydown="if (event.key === 'Escape') event.preventDefault()">Mine</button><dialog>A dialog</dialog></main>`;
const turns = [Promise.withResolvers(), Promise.withResolvers()];
const model = new ScriptedProvider(turns.map(({ promise }) => promise));
async function seed(store) {
    const ws = await store.open("home");
    await ws.files.write("app/index.html", app);
    await settleFork(ws, { title: "home", createdAt: 1, updatedAt: 1 }, undefined, "test");
    await ws.close();
}
let origin = "";
const site = await serveAppsSite(path => appsFile(path, origin));

await withStudio({ model, seed, args: site.args }, async ({ newPage, open, origin: at }) => {
    origin = at;
    async function device(name, viewport, turn) {
        const page = await newPage({ viewport, allow: "https://apps.agex.studio" });
        await open(page);
        const narrow = viewport.width <= 768;
        // with no session there's no app to show, and on a phone the list is the page
        const drawer = page.locator("header .icon.app");
        await page.locator("aside").getByText("On Hub (1)").waitFor();
        if (narrow) {
            assert.equal((await page.locator("aside").boundingBox()).width, viewport.width);
            assert.ok(await drawer.isHidden() && await page.locator("main").isHidden());
            await shot(page, "home-phone");
        } else assert.ok(await drawer.isDisabled());
        // Restore the desktop chat folded, so the composer mounts without a layout.
        if (!narrow) await page.evaluate(() => localStorage.setItem("agex-chat-folded", "1"));
        await download(page, "home");
        const button = label => page.getByRole("button", { name: label });
        const app = page.frameLocator('iframe[title="App preview"]');
        const iframe = page.locator('iframe[title="App preview"]');
        const chat = page.getByLabel("Message", { exact: true });
        const dock = page.locator(".dock");

        // the drawer's is the last thing in the header
        const right = await page.locator("header button").last().getAttribute("aria-label");
        assert.match(right, /app, files and schedules$/);
        if (narrow) {
            // the session's name has the studio's place, and Settings the help
            await chat.waitFor();
            assert.ok(await page.locator("header .brand").isHidden() && await page.locator("header .help").isHidden());
            await shot(page, "chat-phone");
            await button("Settings").click();
            await page.getByRole("dialog").getByRole("link", { name: /^Help/ }).waitFor();
            await page.keyboard.press("Escape");
            await button("Show the app, files and schedules").click();
        } else {
            await button(/^Show the chat$/).click();
            const height = () => chat.evaluate(el => el.clientHeight);
            const oneLine = await chat.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
            assert.ok(await height() >= oneLine, "Reopening the chat clipped the placeholder");
            await chat.fill("A draft that wraps in the split pane. ".repeat(4));
            const wrapped = await height();
            assert.ok(wrapped > oneLine * 2);
            await page.setViewportSize({ ...viewport, width: 1800 });
            await until(async () => await height() < wrapped, "Widening the pane left empty lines");
            await page.setViewportSize(viewport);
            await until(async () => await height() === wrapped, "Narrowing the pane clipped the draft");
            await chat.fill("");
        }
        await app.locator("#name").fill("Ada");
        await button("Full screen").click();
        await dock.waitFor();

        const box = await iframe.boundingBox();
        assert.deepEqual(box, { x: 0, y: 0, ...viewport });
        assert.equal(await app.locator("#name").inputValue(), "Ada", "The app reloaded");
        assert.ok(await chat.isHidden());
        await shot(page, `full-${name}`);

        // the chat over it, the app still there
        await button(/^Show the chat/).click();
        await chat.waitFor();
        assert.ok(await dock.isHidden());
        assert.deepEqual(await iframe.boundingBox(), box);
        await button("Rebuild").waitFor();
        await shot(page, `full-${name}-chat`);
        await chat.fill(`Make it blue on the ${name}`);
        await button("Send").click();
        await button("Stop").waitFor();
        await button("Hide the chat").click();
        await button("Show the chat: the agent is working").waitFor();
        await shot(page, `full-${name}-working`);
        turn.resolve(step({ text: `Blue on the ${name}.` }));
        await button("Show the chat: the agent has finished").waitFor();
        await shot(page, `full-${name}-finished`);

        // drags to the other side, over the app, and stays there
        const from = await button(/^Show the chat/).boundingBox();
        await page.mouse.move(from.x + 20, from.y + 20);
        await page.mouse.down();
        await page.mouse.move(viewport.width / 2, 300, { steps: 5 });
        await page.mouse.move(60, 200, { steps: 5 });
        await page.mouse.up();
        const to = await button(/^Show the chat/).boundingBox();
        assert.ok(to.x < 20 && Math.abs(to.y + to.height / 2 - 200) < 3, JSON.stringify(to));
        assert.ok(await chat.isHidden(), "The drag opened the chat");
        await button(/^Show the chat/).click();
        await page.getByText(`Blue on the ${name}.`).waitFor();
        await shot(page, `full-${name}-left`);

        // Esc closes a menu, then the chat, then full screen; in the app, only once it has no use for it
        await button(/^Context: /).click();
        await page.getByRole("button", { name: "Fold now" }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Fold now" }).waitFor({ state: "hidden" });
        assert.ok(await chat.isVisible(), "The menu's Esc closed the chat");
        await page.keyboard.press("Escape");
        await chat.waitFor({ state: "hidden" });
        await app.getByRole("button", { name: "Open" }).click();
        await page.keyboard.press("Escape");
        await app.locator("dialog").waitFor({ state: "hidden" });
        await app.locator("#name").press("Escape");
        await app.locator("#mine").press("Escape");
        await page.waitForTimeout(300);
        assert.ok(await dock.isVisible(), "Esc left full screen while the app had a use for it");
        await app.locator("h1").click();
        await page.keyboard.press("Escape");
        await dock.waitFor({ state: "hidden" });
        await button("Full screen").waitFor();

        // the button is where it was left, and the chat's bar has the way out too
        await button("Full screen").click();
        assert.ok((await button(/^Show the chat/).boundingBox()).x < 20);
        await button(/^Show the chat/).click();
        await button("Exit full screen").click();
        await button("Full screen").waitFor();
        await page.locator(narrow ? ".bar" : "header").waitFor();
        // the studio's own font everywhere, buttons too
        const fonts = await page.locator("button:visible, input:visible, textarea:visible").evaluateAll(all => [...new Set(all.map(e => getComputedStyle(e).fontFamily.split(",")[0]))]);
        assert.deepEqual(fonts, ['"Public Sans"']);
        // on a phone the app's pane is alone now: its session going brings the header back
        if (narrow) {
            assert.ok(await page.locator("header").isHidden());
            const other = await newPage({ allow: "https://apps.agex.studio" });
            await open(other);
            await download(other, "home");
            const press = name => other.getByRole("button", { name }).click();
            await other.locator("nav li.current").hover();
            await press("More for home");
            await press("Delete…");
            await other.getByText("All devices").click();
            await press("Move to trash");
            await other.getByText("Trash (1)").waitFor();
            await page.evaluate(() => window.dispatchEvent(new Event("focus")));
            await page.locator("header").waitFor();
            assert.equal((await page.locator("aside").boundingBox()).width, viewport.width);
            await page.getByText("“home” was deleted from another device.").waitFor();
        }
        await page.context().close();
    }
    await device("desk", { width: 1280, height: 800 }, turns[0]);
    await device("phone", { width: 390, height: 844 }, turns[1]);
    console.log("An app filled the window, its button dragged and said how the turn went, the chat opened over it, and Esc worked inside it.");
}).finally(() => site.close());
