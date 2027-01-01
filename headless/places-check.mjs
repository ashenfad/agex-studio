// This browser's sessions and a Hub's on one page: connecting from the menu,
// switching while either works, what each says of the other, notifications
// that find their way back, and which place opens. Two sessions share a name,
// one in each. Loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { ScriptedProvider } from "agex-ts";
import { step } from "./check/scripted.mjs";
import { goTo, shot, until, withStudio } from "./check/studio.mjs";

/** Lets each turn go, in its place, once the check has looked. */
let [localTurn, hubTurn] = [Promise.withResolvers(), Promise.withResolvers()];
const model = new ScriptedProvider(async () => {
    await hubTurn.promise;
    return step({ text: "From the Hub" });
});

// The person's own model, for this browser's sessions.
const own = createServer(async (request, response) => {
    const headers = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (request.method !== "POST") return response.writeHead(200, headers).end("{}");
    request.resume();
    await localTurn.promise;
    response.writeHead(200, { ...headers, "Content-Type": "text/event-stream" });
    for (const [delta, finish_reason] of [[{ role: "assistant", content: "From this browser" }, null], [{}, "stop"]]) {
        response.write("data: " + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + "\n\n");
    }
    response.end("data: [DONE]\n\n");
});
own.listen(0, "127.0.0.1");
await once(own, "listening");
const baseUrl = "http://127.0.0.1:" + own.address().port + "/v1";

let delayNextConnection = false;
let waitingForRoster = false;
function serve(port, start) {
    if (delayNextConnection) {
        delayNextConnection = false;
        port.addEventListener("message", event => {
            if (event.data.method !== "replicaRoster") return;
            waitingForRoster = true;
            event.stopImmediatePropagation();
        });
    }
    return start(port);
}

await withStudio({ model, serve }, async ({ origin, storage, newPage, connect, token }) => {
    const page = await newPage();
    await page.addInitScript(baseUrl => {
        localStorage.setItem("agex-studio-settings", JSON.stringify({
            accessMode: "custom", wire: "openai", baseUrl, endpointModel: "own", endpointKey: "test", notifyOnFinish: true,
        }));
        window.shown = [];
        window.Notification = class {
            static permission = "granted";
            constructor(title) { window.shown.push(this); this.title = title; }
            close() {}
        };
    }, baseUrl);
    const button = name => page.getByRole("button", { name, exact: true });
    const message = page.getByLabel("Message", { exact: true });
    const send = async text => { await message.fill(text); await button("Send").click(); };
    const menu = page.getByTitle("Where these sessions run");
    const reply = words => page.locator("main").getByText(words, { exact: true });
    const click = () => page.evaluate(() => window.shown.at(-1).onclick());
    const notices = () => page.evaluate(() => window.shown.length);

    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await send("Ask here");
    await menu.getByText("This browser").waitFor();
    const name = await page.evaluate(() => localStorage.getItem("agex-studio-current"));
    assert.ok(name, "the session's name isn't kept where the check looks");

    // Connected from the menu while a turn runs here, and shown at once.
    await menu.click();
    await shot(page, "menu-first");
    await page.keyboard.press("Escape");
    await goTo(page, /Connect a Hub/);
    const dialog = page.getByRole("dialog", { name: "Connect a Hub" });
    await dialog.waitFor();
    await shot(page, "connect");
    await dialog.getByRole("button", { name: "Close" }).click();
    await dialog.waitFor({ state: "detached" });
    await (await storage.store.open(name)).close();
    await goTo(page, /Connect a Hub/);
    await dialog.getByText("Use a Hub on this computer").click();
    await connect(page);
    await dialog.waitFor({ state: "detached" });
    await menu.getByText("Desk").waitFor();
    await menu.getByLabel("This browser: Working").waitFor();
    await page.locator("nav li", { hasText: "New session" }).first().hover();
    await page.getByRole("button", { name: /^Download / }).first().click();
    await message.waitFor();
    assert.equal(await message.inputValue(), "");

    // Its turn ends out of sight: marked, and told, though both share a name.
    localTurn.resolve();
    await menu.getByLabel("This browser: Finished while you were away").waitFor();
    await until(async () => await notices() === 1, "no notification for this browser's turn");
    assert.equal(await page.locator("nav li.current").getByRole("img").count(), 0);
    await shot(page, "hub");
    await click();
    await menu.getByText("This browser").waitFor();
    await reply("From this browser").waitFor();
    await menu.click();
    await page.getByRole("dialog", { name: "Where sessions run" }).getByText("Connected").waitFor();
    assert.equal(await page.getByRole("dialog", { name: "Where sessions run" }).getByRole("img").count(), 0);
    await page.keyboard.press("Escape");

    // And the other way round.
    await goTo(page, /^Desk/);
    await send("Ask the Hub");
    await page.locator("nav li.current").getByLabel("Working").waitFor();
    await goTo(page, /^This browser/);
    await reply("From this browser").waitFor();
    await menu.getByLabel("Desk: Working").waitFor();
    hubTurn.resolve();
    await menu.getByLabel("Desk: Finished while you were away").waitFor({ timeout: 25000 });
    await until(async () => await notices() === 2, "no notification for the Hub's turn");
    await menu.click();
    await shot(page, "menu");
    await page.keyboard.press("Escape");
    await click();
    await reply("From the Hub").waitFor();
    assert.equal(await reply("From this browser").count(), 0);

    // Settings are those of the sessions that show.
    await button("Settings").click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByText("Connected", { exact: true }).waitFor();
    await settings.getByLabel(/Notify me when/).waitFor();
    assert.equal(await settings.getByRole("tab").count(), 0);
    // How long notes wait before they wake a session is the Hub's to keep.
    const mail = settings.getByLabel("Wake a session for notes that wait");
    assert.equal(await mail.inputValue(), "daily");
    await shot(page, "settings-hub");
    await mail.selectOption("Never");
    await until(async () => await mail.isEnabled(), "the choice wasn't kept");
    await page.keyboard.press("Escape");
    await button("Settings").click();
    await mail.waitFor();
    assert.equal(await mail.inputValue(), "off");
    await page.keyboard.press("Escape");
    await goTo(page, /^This browser/);
    await button("Settings").click();
    assert.deepEqual(await settings.getByRole("tab").allInnerTexts(), ["Model", "General", "Sharing", "Calls", "Browser"]);
    assert.equal(await settings.getByText("Forget Hub…").count(), 0);
    await shot(page, "settings-local");
    // The theme is the device's until one is chosen, at once and for good.
    const shown = () => page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]);
    const before = await shown();
    await settings.getByRole("tab", { name: "General" }).click();
    assert.ok(await settings.getByRole("radio", { name: "Auto" }).isChecked());
    await settings.getByText(before[0] === "dark" ? "Light" : "Dark", { exact: true }).click();
    const chosen = await shown();
    assert.notEqual(chosen[0], before[0]);
    assert.notEqual(chosen[1], before[1]);
    await shot(page, "settings-theme");
    await page.keyboard.press("Escape");
    await goTo(page, /^Desk/);

    // The place used last is the one that opens. A Hub's is no reason to
    // start this browser's own.
    await page.reload();
    await menu.getByText("Desk").waitFor();
    assert.deepEqual(await shown(), chosen);
    await reply("From the Hub").waitFor();
    await button("Settings").click();
    await settings.getByText("Connected", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(t => JSON.stringify(sessionStorage).includes(t) || JSON.stringify(localStorage).includes(t), token), false);

    // A second reload after authentication but before the roster arrives
    // can still hand off the new ticket.
    delayNextConnection = true;
    await page.reload();
    await until(() => waitingForRoster, "the reloading page never asked for the roster");
    await page.reload();
    await button("Settings").click();
    await settings.getByText("Connected", { exact: true }).waitFor();
    await page.keyboard.press("Escape");

    // A reload can rejoin a running turn. Neither the prompt nor the
    // draft is submitted again. Loopback also works without internet.
    hubTurn = Promise.withResolvers();
    const calls = model.seen.length;
    await send("Still here");
    await button("Stop").waitFor();
    await message.fill("Draft after reload");
    await until(() => model.seen.length === calls + 1, "the Hub didn't start the turn");
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { value: false }));
    await page.reload();
    await reply("Still here").waitFor();
    await page.locator("nav li.current").getByLabel("Working").waitFor();
    assert.equal(await message.inputValue(), "Draft after reload");
    hubTurn.resolve();
    await until(async () => await reply("From the Hub").count() === 2, "the resumed turn didn't finish");
    assert.equal(model.seen.length, calls + 1);

    // An opened copy of the tab inherits its storage but not a ticket.
    const next = page.waitForEvent("popup");
    await page.evaluate(() => { window.open(location.href); });
    const duplicate = await next;
    await duplicate.getByTitle("Where these sessions run").getByText("Offline").waitFor();
    await duplicate.close();
    await goTo(page, /^This browser/);
    await reply("From this browser").waitFor();
    await page.reload();
    await reply("From this browser").waitFor();
    await menu.getByText("This browser").waitFor();

    await page.setViewportSize({ width: 390, height: 780 });
    await button("Show the sessions").click();
    await menu.click();
    await page.getByRole("dialog", { name: "Where sessions run" }).getByText("Connected").waitFor();
    await shot(page, "phone");
    await page.getByRole("dialog", { name: "Where sessions run" }).getByRole("button", { name: /^Desk/ }).click();
    await page.setViewportSize({ width: 1200, height: 800 });
    await button("Settings").click();
    await button("Disconnect").click();
    await settings.getByText(/Offline\./).waitFor();
    await page.reload();
    await reply("From the Hub").first().waitFor();
    await button("Settings").click();
    await settings.getByText(/Offline\./).waitFor();
    assert.equal(await message.inputValue(), "Draft after reload");

    // Storage may not accept a ticket. Manual connection still works.
    await connect(page);
    await settings.getByText("Connected", { exact: true }).waitFor();
    await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
            if (this === sessionStorage) throw new DOMException("Denied", "SecurityError");
            set.call(this, key, value);
        };
    });
    await page.reload();
    await reply("From the Hub").first().waitFor();
    await button("Settings").click();
    await settings.getByText(/Offline\./).waitFor();

    // Forget in another tab also tears down a live local connection.
    await connect(page);
    await settings.getByText("Connected", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    const other = await page.context().newPage();
    await other.goto(origin);
    await other.getByRole("button", { name: "Settings", exact: true }).click();
    await other.getByRole("button", { name: "Forget Hub…", exact: true }).click();
    await other.getByRole("button", { name: "Forget Hub", exact: true }).click();
    await page.getByRole("heading", { name: "Connect to a Studio Hub" }).waitFor();
    await page.reload();
    await menu.getByText("This browser").waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("agex-hub-reload")), null);
    console.log("Connecting, switching, marks, notifications, Settings and where Studio opens passed.");
}).finally(() => { own.closeAllConnections(); own.close(); });
