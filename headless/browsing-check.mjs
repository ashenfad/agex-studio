// The Hub's own browser, seen and used from Studio, on a desktop and on a
// phone: browsing there, sharing a tab with the agent, and doing the sign-in
// it asks for. The Hub's browser is a real one. A scripted model, loopback
// only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { connect as dial } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScriptedProvider } from "agex-ts";
import { createManagedBrowser } from "./browser/index.js";
import { step, use } from "./check/scripted.mjs";
import { chrome, download, shot, showSide, until, withStudio } from "./check/studio.mjs";

const SECRET = "correct-horse-battery";
const style = "<meta name='viewport' content='width=device-width'><style>body { margin: 0; font: 16px sans-serif; background: #eef } input, button, select, a { position: absolute; left: 20px; width: 220px; height: 36px } p { position: absolute; top: 300px; left: 20px }</style>";
const pages = {
    "/": `<title>Rooms</title>${style}<input id="where" placeholder="Where" style="top: 20px"><select id="guests" style="top: 70px"><option>1 guest<option>2 guests</select>
        <button id="go" style="top: 120px">Search</button><p>Rooms to let</p><div style="height: 3000px"></div>
        <script>go.onclick = () => { document.title = where.value + ", " + guests.value + ", " + innerWidth; }; onscroll = () => { if (scrollY > 200) document.title = "Scrolled"; };</script>`,
    "/account": `<title>Sign in</title>${style}<form><input id="user" style="top: 20px"><input id="pass" type="password" style="top: 70px"><button style="top: 120px">Sign in</button></form>
        <script>document.forms[0].onsubmit = (e) => { e.preventDefault(); document.title = pass.value === "${SECRET}" ? "Hello " + user.value : "Wrong"; document.body.append("Your bookings: 3"); pass.value = ""; };</script>`,
};
const root = mkdtempSync(join(tmpdir(), "browsing-check-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org", "-keyout", join(root, "key"), "-out", join(root, "cert")], { stdio: "ignore" });
const site = createServer({ key: readFileSync(join(root, "key")), cert: readFileSync(join(root, "cert")) }, (request, response) => {
    response.writeHead(200, { "content-type": "text/html" }).end(pages[request.url] ?? "Not here");
});
site.listen(0, "127.0.0.1");
await once(site, "listening");
const browser = createManagedBrowser({
    executablePath: chrome, args: ["--ignore-certificate-errors"], resolve: async () => {},
    dial: () => dial(site.address().port, "127.0.0.1"),
});

/** The tab the message names. */
const shared = (turns) => Number(/\[shared tab (\d+)/.exec(JSON.stringify(turns))[1]);
const model = new ScriptedProvider((turns) => {
    const said = JSON.stringify(turns);
    const last = JSON.stringify(turns.at(-1));
    if (last.includes("bookings do I have")) return use("browser", { actions: [{ open: "https://example.org/account" }, { handoff: "Sign in to example.org" }, { read: true }] });
    if (last.includes("this page")) return use("browser", { tab: shared(turns), actions: [
        { read: true }, { screenshot: true, path: "shots/view.jpeg" },
        { screenshot: true, grid: "rooms", label: "first", path: "shots/rooms.jpg" },
        { wait: 25 }, { screenshot: true, grid: "rooms", label: "second" },
        { startRecording: true, path: "shots/flow.jpg" }, { wait: 750 }, { endRecording: true },
    ] });
    return step({ text: said.includes("Your bookings: 3") ? "You have 3 bookings." : "It lists rooms to let." });
});

/** The page's own pixel at a point of the picture on the canvas. */
const spot = async (canvas, x, y, width) => {
    const box = await canvas.boundingBox();
    const by = box.width / width;
    return [box.x + x * by, box.y + y * by];
};

try {
    await withStudio({ model, hub: { browser, allowedSites: ["example.org"] }, seed: async (store) => { const home = await store.open("home"); await home.commit({}); await home.close(); } }, async ({ storage, newPage, open, runtime }) => {
        const desk = await newPage();
        await open(desk);
        await download(desk, "home");
        const on = (page) => ({
            button: (name) => page.getByRole("button", { name, exact: true }),
            pane: page.locator(".browser"),
            canvas: page.locator(".browser canvas"),
            address: page.getByLabel("Address"),
            /** The Hub's tab as Studio names it. */
            titled: (title) => page.locator(".browser .tabs").getByRole("button", { name: title }).first(),
            message: page.getByLabel("Message", { exact: true }),
        });
        const d = on(desk);

        // With no app yet the chat is alone, and the rest a click away.
        assert.equal(await desk.getByRole("tab", { name: "Browser" }).count(), 0);
        await showSide(desk);
        // Browse there.
        await desk.getByRole("tab", { name: "Browser" }).click();
        await desk.getByRole("heading", { name: "The Hub’s browser" }).waitFor();
        await shot(desk, "start");
        await d.address.fill("example.org");
        await d.address.press("Enter");
        await d.canvas.waitFor();
        const wide = Math.round((await desk.locator(".browser .stage").boundingBox()).width);
        await desk.mouse.click(...await spot(d.canvas, 100, 38, wide));
        await desk.keyboard.type("Lisbon");
        await desk.mouse.click(...await spot(d.canvas, 100, 88, wide));
        await desk.getByRole("button", { name: "2 guests" }).click();
        await desk.mouse.click(...await spot(d.canvas, 100, 138, wide));
        await d.titled(`Lisbon, 2 guests, ${wide}`).waitFor();
        await shot(desk, "driving");
        await desk.mouse.wheel(0, 600);
        await d.titled("Scrolled").waitFor();

        // It fills the window too, under the chat's button. The page keeps Esc.
        const stage = desk.locator(".browser .stage");
        await d.button("Full screen").click();
        await until(async () => (await stage.boundingBox()).width === 1200, "the browser never filled the window");
        await desk.mouse.click(600, 500);
        await desk.keyboard.press("Escape");
        await d.button("Show the chat").click();
        await d.message.waitFor();
        await shot(desk, "full-screen");
        await d.button("Exit full screen").click();
        await until(async () => Math.round((await stage.boundingBox()).width) === wide, "the browser never went back");

        // Ask about the page.
        await d.button("Share").click();
        await shot(desk, "share");
        await d.button("Read").click();
        // The Hub answers before the message can name the tab.
        await desk.getByText("tab: Scrolled · read only").waitFor();
        await d.message.fill("What is on this page?");
        await shot(desk, "shared");
        await d.button("Send").click();
        await desk.getByText("It lists rooms to let.").waitFor();
        assert.match(JSON.stringify(model.seen), /Rooms to let/);
        assert.match(JSON.stringify(model.seen), /grid rooms: 2 frames/);
        assert.match(JSON.stringify(model.seen), /grid recording: \d+ frames .*ms/);
        for (const file of ["view.jpeg", "rooms.jpg", "flow.jpg"]) {
            const bytes = await runtime.studio.opened("home").ws.files.read("shots/" + file);
            assert.deepEqual([...bytes.slice(0, 3)], [255, 216, 255]);
        }

        // From a phone, do the sign-in the agent asks for.
        const { page: phone, close } = await touchPage(desk);
        const p = on(phone);
        await open(phone);
        await download(phone, "What is on this page?");
        await p.message.fill("How many bookings do I have?");
        await p.button("Send").click();
        await p.button("Open the tab").waitFor();
        await shot(phone, "phone-card");
        await p.button("Open the tab").click();
        await p.canvas.waitFor();
        const size = await phone.locator(".browser .stage").boundingBox();
        await until(async () => Math.abs((await p.canvas.boundingBox()).height - size.height) < 2, "the tab never took the phone's size");
        await shot(phone, "phone-login");
        const tap = async (x, y) => phone.touchscreen.tap(...await spot(p.canvas, x, y, Math.round(size.width)));
        const keys = phone.locator(".browser .keys");
        await tap(100, 38);
        await phone.waitForFunction(() => document.activeElement?.classList.contains("keys"));
        await phone.keyboard.insertText("Ann");
        await tap(100, 88);
        await until(async () => await keys.getAttribute("type") === "password", "the password field was never focused");
        await phone.keyboard.insertText(SECRET);
        await shot(phone, "phone-typed");
        await tap(100, 138);
        await p.titled("Hello Ann").waitFor();
        await phone.locator(".browser").getByRole("button", { name: "Done", exact: true }).click();
        await phone.getByRole("button", { name: "Show the chat" }).click();
        await phone.getByText("You have 3 bookings.").waitFor();
        await shot(phone, "phone-done");

        // The agent's tab is the agent's again, on the desktop too.
        await d.titled("Hello Ann").click();
        await desk.getByText("Watching the agent.").waitFor();
        await d.canvas.waitFor();
        await shot(desk, "watching");
        // Another session has tabs of its own, and a way to these.
        const strip = desk.locator(".browser .tabs .tab");
        await d.button("+ New session").click();
        await desk.getByText("What shall we make?").waitFor();
        await showSide(desk);
        await desk.getByRole("tab", { name: "Browser" }).click();
        await desk.getByRole("heading", { name: "The Hub’s browser" }).waitFor();
        assert.equal(await strip.count(), 0);
        await d.address.fill("example.org");
        await d.address.press("Enter");
        await d.titled("Rooms").waitFor();
        assert.equal(await strip.count(), 1);
        await d.button("2 elsewhere").click();
        await desk.getByText("What is on this page? · agent").waitFor();
        await shot(desk, "elsewhere-tabs");
        await desk.keyboard.press("Escape");
        await desk.locator("aside, nav, .drawer").getByText("What is on this page?").first().click();
        await desk.getByText("You have 3 bookings.").waitFor();
        await desk.getByRole("tab", { name: "Browser" }).click();
        await d.titled("Hello Ann").waitFor();
        await until(async () => await strip.count() === 2 && await strip.nth(1).getAttribute("class").then((c) => c.includes(" on")), "the session's own tabs didn't come back");
        await d.button("1 elsewhere").waitFor();
        // What was typed is nowhere but in the page.
        assert.doesNotMatch(JSON.stringify(model.seen), new RegExp(SECRET));
        assert.throws(() => execFileSync("grep", ["-rqa", SECRET, storage.directory]), "the password was kept on the Hub");
        await close();
    });
} finally {
    await browser.close();
    site.closeAllConnections();
    site.close();
    rmSync(root, { recursive: true, force: true });
}

/** A phone's page beside `page`, in the same browser. */
async function touchPage(page) {
    const context = await page.context().browser().newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: "dark" });
    const phone = await context.newPage();
    phone.setDefaultTimeout(15000);
    return { page: phone, close: () => context.close() };
}
