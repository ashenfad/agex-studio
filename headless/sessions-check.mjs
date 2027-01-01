// Two devices on one Hub: make a session, undo and
// redo a turn, rename, fork, then delete it from one and restore it from the
// other. Attach files on one and delete them from the other, refuse one too
// large, and cut an upload off. Publish one, and open its link in a browser
// that has no Hub. A scripted model, loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { appsFile, serveAppsSite } from "./apps/apps-page.mjs";
import { fakeGitHub } from "./check/github.mjs";
import { step } from "./check/scripted.mjs";
import { shot, showSide, withStudio } from "./check/studio.mjs";
import { readBundleHeader } from "../src/lib/bundle.js";
import { base64ToBytes } from "../src/lib/bytes.js";
import { MERMAID_URL } from "../src/lib/cdn.js";

/** A reply with a link to a file, and a diagram. */
const LINKED = "See [the trams](/workspace/uploads/trams.csv).\n\n```mermaid\nflowchart LR; Rossio-->Alfama\n```";
/** What the agent was asked last. */
let asked = "";
/** Whether the model leaves what it's asked unanswered. */
let silent = false;
const model = new ScriptedProvider(sent => {
    if (silent) return new Promise(() => {});
    asked = sent.at(-1)[1];
    return step({ text: asked === "Draw the route" ? LINKED : "Answer to " + asked.replace(/^\[attached: .*\]\n/, "") });
});
// Told of each part of an upload the Hub gets.
let onPart = () => {};
function serve(port, next) {
    const leave = next(port);
    const { onmessage } = port;
    port.onmessage = event => { if (event.data?.method === "uploadPart") onPart(); return onmessage(event); };
    return leave;
}

const github = fakeGitHub();
let site = "";
const apps = await serveAppsSite(path => appsFile(path, site));
await withStudio({ model, serve, args: apps.args, hub: { fetch: github.fetch, gistToken: async () => "gh-token" } }, async ({ origin, storage, runtime, newPage, open, hangUp }) => {
    site = origin;
    async function device() {
        // Notifications kept, not shown.
        const before = context => context.addInitScript(() => {
            if (window !== top) return;
            window.shown = [];
            window.Notification = class {
                static permission = sessionStorage.getItem("allowed") ?? "default";
                static async requestPermission() { sessionStorage.setItem("allowed", "granted"); return (this.permission = "granted"); }
                constructor(title, { body }) { this.title = title; this.body = body; window.shown.push(this); }
                close() {}
            };
        });
        const page = await newPage({ viewport: { width: 1200, height: 800 }, before });
        await page.route(MERMAID_URL, route => route.fulfill({
            contentType: "text/javascript", headers: { "access-control-allow-origin": "*" },
            body: "export default { initialize() {}, render: async (id, code) => ({ svg: `<svg role='img' aria-label='${code.trim()}'></svg>` }) };",
        }));
        await open(page);
        const button = name => page.getByRole("button", { name, exact: true });
        const row = title => page.locator("nav > ul > li").filter({ has: page.getByText(title, { exact: true }) });
        // It shows while its row is under the pointer, which a session
        // that comes in above moves away.
        const tool = async (title, name) => {
            for (let tries = 0; ; tries++) {
                await row(title).hover();
                try { return await row(title).getByRole("button", { name }).click({ timeout: 2000 }); }
                catch (error) { if (tries === 4) throw error; }
            }
        };
        await button("+ New session").waitFor();
        return {
            page, button, row, tool, dialog: page.getByRole("dialog"),
            message: page.getByLabel("Message", { exact: true }),
            current: title => page.locator("nav li.current", { hasText: title }).waitFor(),
            // As when the person comes back to the tab.
            look: () => page.evaluate(() => window.dispatchEvent(new Event("focus"))),
            answer: text => page.getByText("Answer to " + text, { exact: true }),
            shot: name => shot(page, name),
        };
    }
    const [a, b] = await Promise.all([device(), device()]);

    // A new session opens ready to use, and a turn in it can be taken back.
    await a.button("+ New session").click();
    await a.current("New session");
    await a.message.fill("Plan a trip");
    await a.button("Send").click();
    await a.answer("Plan a trip").waitFor();
    await a.current("Plan a trip");
    await a.message.fill("Add a museum");
    await a.button("Send").click();
    await a.answer("Add a museum").waitFor();
    await a.page.getByText("Add a museum", { exact: true }).first().hover();
    await a.button("Edit this message").last().click();
    await a.answer("Add a museum").waitFor({ state: "hidden" });
    // A refreshed copy can hide the answer before undo returns to the editor.
    await a.button("Redo").waitFor();
    assert.equal(await a.message.inputValue(), "Add a museum");
    await a.shot("undone");
    await a.button("Redo").click();
    await a.answer("Add a museum").waitFor();
    await a.button("Redo").waitFor({ state: "hidden" });
    await a.message.fill("");

    // Its name, from the row and from the dialog.
    await a.row("Plan a trip").locator("button.row").dblclick();
    await a.page.getByLabel("Session name").fill("Lisbon");
    await a.page.keyboard.press("Enter");
    await a.current("Lisbon");
    await a.tool("Lisbon", /^More/);
    await a.dialog.getByLabel("Name", { exact: true }).fill("Lisbon in May");
    await a.page.keyboard.press("Enter");
    await a.row("Lisbon in May").waitFor();
    await a.shot("details");
    await a.button("Fork…").click();
    await a.shot("fork");
    await a.dialog.getByText("Files only").click();
    await a.button("Create fork").click();
    await a.current("Lisbon in May (files)");
    assert.equal(await a.answer("Plan a trip").count(), 0);
    await a.tool("Lisbon in May", /^Fork/);
    await a.current("Lisbon in May (fork)");
    await a.answer("Add a museum").waitFor();

    // Its variables, from the dialog.
    await a.tool("Lisbon in May (fork)", /^More/);
    await a.dialog.getByText("Variables", { exact: true }).click();
    await a.dialog.getByLabel("New variable's name").fill("API_URL");
    await a.dialog.getByLabel("New variable's value").fill("https://api.example.com");
    await a.button("Add").click();
    assert.equal(await a.dialog.getByLabel("Value of API_URL").inputValue(), "https://api.example.com");
    await a.shot("variables");
    await a.dialog.getByLabel("New variable's name").fill("2nd");
    await a.button("Add").click();
    await a.dialog.getByText(/^2nd: a name is letters/).waitFor();
    await a.page.keyboard.press("Escape");

    // Published from the Hub: its links, then the same ones updated.
    const published = async (label, only) => {
        await a.tool("Lisbon in May (fork)", /^More/);
        await a.button("Publish…").click();
        if (only) await a.dialog.getByText(only, { exact: true }).click();
        const go = a.button(label);
        await go.waitFor();
        assert.ok(await go.isDisabled());
        await a.dialog.getByRole("checkbox", { name: /I understand that anyone/ }).check();
        await a.shot("publish " + (only ?? label));
        await go.click();
        await a.dialog.getByRole("heading", { name: "Session published" }).waitFor();
        const links = await a.dialog.locator("code").allInnerTexts();
        await a.shot("published " + (only ?? label));
        await a.button("Done").click();
        return links;
    };
    const { ws } = runtime.studio.opened((await runtime.studio.hub.listSessions()).find(({ title }) => title === "Lisbon in May (fork)").name);
    await ws.files.write("/workspace/app/index.html", "<h1>Tram times</h1>");
    const links = await published("Publish");
    assert.deepEqual(await published("Update link"), links);
    const [id] = github.gists.keys();
    assert.deepEqual(links, ["&play=1", ""].map(end => `${origin}/run/?gist=ada/${id}/lisbon-in-may-fork${end}`));
    assert.equal(github.gists.get(id).revisions.length, 2);
    // The app alone has a link of its own.
    const appOnly = await published("Publish", "App only");
    const [, appId] = github.gists.keys();
    assert.deepEqual(appOnly, [`${origin}/run/?gist=ada/${appId}/lisbon-in-may-fork&play=1`]);
    assert.deepEqual(await published("Update link", "App only"), appOnly);
    assert.deepEqual(await published("Update link"), links);
    await a.button("Settings").click();
    await a.dialog.getByText("Sessions you publish become secret gists of ada on GitHub.").waitFor();
    await a.shot("publishing settings");
    await a.page.keyboard.press("Escape");

    const visitor = await newPage({ allow: "https://apps.agex.studio", before: context => context.route(/^https:\/\/(gist\.githubusercontent|api\.github)\.com\//, route => {
        const headers = { "access-control-allow-origin": "*" };
        if (route.request().url().startsWith("https://gist.")) return route.fulfill({ headers, body: github.raw(route.request().url().split("/")[4]) });
        return route.fulfill({ headers, json: { history: github.gists.get(id).revisions.map(version => ({ version })) } });
    }) });
    await visitor.goto(links[1], { waitUntil: "domcontentloaded" });
    await visitor.getByText("Answer to Add a museum", { exact: true }).waitFor();
    await visitor.locator("nav li.current", { hasText: "Lisbon in May (fork)" }).waitFor();
    await shot(visitor, "visitor");
    const play = await visitor.context().newPage();
    await play.goto(links[0], { waitUntil: "domcontentloaded" });
    await play.frameLocator("iframe").getByRole("heading", { name: "Tram times" }).waitFor();
    await shot(play, "visitor-app");
    await play.getByRole("button", { name: "agex studio · how it was made" }).waitFor();
    await play.goto(appOnly[0], { waitUntil: "domcontentloaded" });
    await play.frameLocator("iframe").getByRole("heading", { name: "Tram times" }).waitFor();
    await play.getByRole("button", { name: "agex studio", exact: true }).click();
    await play.locator("nav li.current", { hasText: "Lisbon in May (fork)" }).waitFor();
    assert.equal(await play.getByText("Answer to Add a museum", { exact: true }).count(), 0);
    await shot(play, "visitor-app-only");
    await play.close();

    // Theirs to publish too, from the browser, with a token of their own.
    await visitor.evaluate(() => localStorage.setItem("agex-studio-settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("agex-studio-settings")), publishToken: "gh-token" })));
    await visitor.route(/^https:\/\/api\.github\.com\/gists/, async route => {
        const request = route.request();
        if (!["POST", "PATCH"].includes(request.method())) return route.fallback();
        const answer = await github.fetch(request.url(), { method: request.method(), headers: { Authorization: request.headers().authorization }, body: request.postData() });
        return route.fulfill({ status: answer.status, headers: { "access-control-allow-origin": "*" }, json: await answer.json() });
    });
    await visitor.goto(origin, { waitUntil: "domcontentloaded" });
    for (const [label, count, only] of [["Publish", 3], ["Update link", 3], ["Publish", 4, "App only"], ["Update link", 4, "App only"]]) {
        const row = visitor.locator("nav li.current");
        await row.hover();
        await row.getByRole("button", { name: /^More/ }).click();
        await visitor.getByRole("button", { name: "Publish…", exact: true }).click();
        if (only) await visitor.getByText(only, { exact: true }).click();
        await visitor.getByRole("checkbox", { name: /I understand that anyone/ }).check();
        await visitor.getByRole("button", { name: label, exact: true }).click();
        await visitor.getByRole("heading", { name: "Session published" }).waitFor();
        assert.equal(github.gists.size, count);
        await visitor.getByRole("button", { name: "Done", exact: true }).click();
    }
    const { header } = readBundleHeader(base64ToBytes(github.raw([...github.gists.keys()].at(-1))));
    assert.equal(header.shape, "app");
    await visitor.context().close();

    // Another device has it open when it's deleted.
    await b.look();
    // With nothing on it yet, the device shows what it could download.
    await b.page.getByText("On Hub (3)").waitFor();
    await b.page.locator("details li").filter({ has: b.page.getByText("Lisbon in May", { exact: true }) }).hover();
    await b.button("Download Lisbon in May").click();
    await b.current("Lisbon in May");
    await b.answer("Add a museum").waitFor();

    // Files picked, dropped and pasted go with the message, and the other
    // device has them too.
    const bytes = text => ({ mimeType: "text/plain", buffer: Buffer.from(text) });
    const transfer = (page, name, text) => page.evaluateHandle(([name, text]) => {
        const data = new DataTransfer();
        data.items.add(new File([text], name, { type: "text/plain" }));
        return data;
    }, [name, text]);
    const picker = page => page.locator(".card input[type=file]");
    const chip = (page, name) => page.locator(".bubble").getByRole("button", { name });
    const kept = async () => (await storage.store.resolve(lisbon)).files.list("/workspace", { recursive: true });
    const { name: lisbon } = (await runtime.studio.hub.listSessions()).find(s => s.title === "Lisbon in May");
    await a.row("Lisbon in May").locator("button.row").click();
    await a.message.fill("Read these");
    await a.button("Attach files").click();
    const chooser = a.page.waitForEvent("filechooser");
    await a.page.getByRole("menuitem", { name: "Upload from this device" }).click();
    await (await chooser).setFiles([{ name: "trams.csv", ...bytes("line,stops\n28,34\n") }, { name: "notes.md", ...bytes("# Notes") }]);
    await a.button("Don't attach trams.csv").waitFor();
    const dropped = await transfer(a.page, "menu.txt", "sardines");
    for (const type of ["dragover", "drop"]) await a.page.locator(".chat .messages").dispatchEvent(type, { dataTransfer: dropped });
    await a.button("Don't attach menu.txt").waitFor();
    const pasted = await transfer(a.page, "pasted.txt", "a clipping");
    await a.message.evaluate((box, clipboardData) => box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })), pasted);
    await a.button("Don't attach pasted.txt").waitFor();
    await a.button("Don't attach notes.md").click();
    await a.shot("attached");
    await a.button("Send").click();
    await a.answer("Read these").waitFor();
    assert.equal(asked, '[attached: ["/workspace/uploads/trams.csv","/workspace/uploads/menu.txt","/workspace/uploads/pasted.txt"]]\nRead these');
    assert.equal(new TextDecoder().decode(await runtime.studio.opened(lisbon).ws.files.read("/workspace/uploads/trams.csv")), "line,stops\n28,34\n");
    // The turn's place in the chat goes to its saved run, with what was opened from it.
    await a.button("Edit this message").nth(2).waitFor({ state: "attached" });
    await chip(a.page, "trams.csv").click();
    await a.dialog.getByText("line,stops").waitFor();
    await a.shot("attachment-open");
    await a.page.keyboard.press("Escape");
    // A reply's link opens the file, and its diagram is drawn.
    await a.message.fill("Draw the route");
    await a.button("Send").click();
    await a.page.getByRole("img", { name: "flowchart LR; Rossio-->Alfama" }).waitFor();
    await a.page.getByRole("link", { name: "the trams" }).click();
    await a.dialog.getByText("line,stops").waitFor();
    await a.shot("link-open");
    await a.page.keyboard.press("Escape");
    // This Hub folds only when asked. Stopped, that folds nothing.
    const context = a.page.getByRole("button", { name: /^Context: [\d.]+k? tokens$/ });
    await context.click();
    await a.page.getByText("Automatic folding is off.").waitFor();
    silent = true;
    await a.button("Fold now").click();
    await a.page.getByRole("img", { name: "Folding…" }).waitFor();
    await a.shot("folding");
    await a.button("Stop").click();
    await context.click();
    assert.ok(await a.button("Fold now").isEnabled());
    assert.equal(await a.page.getByText("is folded into a summary").count(), 0);
    silent = false;
    await a.page.keyboard.press("Escape");

    // Too large is refused before it's sent, and the draft stays.
    await a.message.fill("And this film");
    await a.message.evaluate((box) => {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([new Uint8Array(51 * 1024 * 1024)], "film.mp4"));
        box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    });
    await a.page.getByText("“film.mp4” is 51.0 MB. A Hub takes up to 50 MB at a time.").waitFor();
    assert.equal(await a.message.inputValue(), "And this film");
    await a.shot("too-large");
    // One of several parts arrives whole.
    await picker(a.page).setInputFiles({ name: "photo.bin", mimeType: "", buffer: Buffer.alloc(5 * 1024 * 1024 + 7, 3) });
    await a.button("Don't attach photo.bin").click();
    const photo = await runtime.studio.opened(lisbon).ws.files.read("/workspace/uploads/photo.bin");
    assert.ok(photo.length === 5 * 1024 * 1024 + 7 && photo.every(byte => byte === 3));
    await a.message.fill("");

    // Deleted on one device, it goes from the other.
    const files = d => d.page.getByRole("tab", { name: /^Files/ });
    await b.look();
    await chip(b.page, "trams.csv").waitFor();
    for (const d of [a, b]) {
        await showSide(d.page);
        await files(d).click();
        await d.page.locator(".files").getByText("trams.csv").waitFor();
    }
    await a.shot("files");
    await b.page.locator(".files").getByText("trams.csv").click();
    await b.button("Delete…").click();
    await b.shot("delete-file");
    await b.button("Delete it").click();
    await b.dialog.waitFor({ state: "detached" });
    await b.page.locator(".files").getByText("trams.csv").waitFor({ state: "detached" });
    assert.ok(!(await kept()).includes("uploads/trams.csv"));
    await a.look();
    await a.page.locator(".files").getByText("trams.csv").waitFor({ state: "detached" });
    await a.page.locator(".files").getByText("menu.txt").waitFor();
    await a.row("Lisbon in May (fork)").locator("button.row").click();

    // A turn that ends in one the person isn't looking at marks its row,
    // and tells them once they've asked for that.
    await a.button("Settings").click();
    await a.page.getByLabel(/Notify me when/).check();
    await a.page.getByText("Your apps can show their own, even with this off.").waitFor();
    await a.shot("notifications");
    await a.page.keyboard.press("Escape");
    await b.message.fill("Add a tram ride");
    await b.button("Send").click();
    await b.answer("Add a tram ride").waitFor();
    await a.look();
    await a.row("Lisbon in May").getByLabel("Finished while you were away").waitFor();
    assert.deepEqual(await a.page.evaluate(() => window.shown.map(({ title, body }) => [title, body])), [["Lisbon in May", "Answer to Add a tram ride"]]);
    await a.page.evaluate(() => window.shown[0].onclick());
    await a.current("Lisbon in May");
    await a.row("Lisbon in May").getByLabel("Finished while you were away").waitFor({ state: "detached" });
    assert.equal(await b.page.evaluate(() => window.shown.length), 0);
    await a.row("Lisbon in May (fork)").locator("button.row").click();

    await a.tool("Lisbon in May", /^More/);
    await a.button("Delete…").click();
    assert.ok(await a.button("Delete session").isDisabled());
    await a.dialog.getByText("All devices").click();
    await a.shot("delete");
    await a.button("Move to trash").click();
    await a.row("Lisbon in May").waitFor({ state: "detached" });
    await a.page.getByText("Trash (1)").waitFor();
    await b.look();
    await b.page.getByText("“Lisbon in May” was deleted from another device.").waitFor();
    assert.equal(await b.row("Lisbon in May").count(), 0);
    await b.shot("deleted-elsewhere");

    // It comes back whole, to the device that asks.
    await b.page.getByText("Trash (1)").click();
    await b.button("Restore").click();
    await b.current("Lisbon in May");
    await b.answer("Add a museum").waitFor();
    await b.page.getByText(/^Trash/).waitFor({ state: "detached" });
    await b.message.fill("And a beach");
    await b.button("Send").click();
    await b.answer("And a beach").waitFor();
    await a.look();
    await a.page.getByText(/^Trash/).waitFor({ state: "detached" });

    // For good, once asked twice. This device only leaves the Hub's alone.
    await a.tool("Lisbon in May (files)", /^More/);
    await a.button("Delete…").click();
    await a.dialog.getByText("This device only").click();
    await a.button("Remove from this device").click();
    await a.row("Lisbon in May (files)").waitFor({ state: "detached" });
    await a.page.getByText(/^On Hub \(2\)/).waitFor();
    await a.tool("Lisbon in May (fork)", /^More/);
    await a.button("Delete…").click();
    await a.dialog.getByText("All devices").click();
    await a.button("Move to trash").click();
    await a.page.getByText("Trash (1)").click();
    await a.button("Empty the trash…").click();
    await a.shot("trash");
    await a.button("Empty the trash").click();
    await a.page.getByText(/^Trash/).waitFor({ state: "detached" });
    assert.deepEqual((await runtime.studio.hub.listSessions()).map(s => s.title).sort(), ["Lisbon in May", "Lisbon in May (files)"]);

    // Offline, the copies stay readable and what needs the Hub is off.
    await b.look();
    // An upload the Hub goes in the middle of leaves no file and the draft.
    await b.message.fill("What’s in this?");
    let parts = 0;
    const midway = Promise.withResolvers();
    onPart = () => { if (++parts === 3) midway.resolve(); };
    const upload = picker(b.page).setInputFiles({ name: "cut-off.bin", mimeType: "", buffer: Buffer.alloc(40 * 1024 * 1024) });
    await midway.promise;
    await hangUp();
    await upload;
    await b.page.getByText("The connection to the Hub was lost. Try again once it’s back.").waitFor();
    assert.equal(await b.message.inputValue(), "What’s in this?");
    assert.ok(!(await kept()).includes("uploads/cut-off.bin"));
    await b.page.waitForFunction(() => /** @type {HTMLButtonElement} */ (document.querySelector("button.new"))?.disabled);
    await b.answer("And a beach").waitFor();
    assert.equal(await b.button("Edit this message").count(), 0);
    assert.ok(await b.button("Attach files").isDisabled());
    await b.tool("Lisbon in May", /^More/);
    assert.equal(await b.button("Fork…").count(), 0);
    await b.shot("offline");

    console.log("New session, undo, redo, files, rename, forks, trash on two devices, restore, emptying and offline passed.");
}).finally(() => apps.close());
