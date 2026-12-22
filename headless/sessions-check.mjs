// Run after vite build. Two devices on one Hub: make a session, undo and
// redo a turn, rename, fork, then delete it from one and restore it from the
// other. Attach files on one and delete them from the other, refuse one too
// large, and cut an upload off. A scripted model, loopback only. SHOT=dir keeps screenshots.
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
import { MERMAID_URL } from "../src/lib/cdn.js";

/** A reply with a link to a file, and a diagram. */
const LINKED = "See [the trams](/workspace/uploads/trams.csv).\n\n```mermaid\nflowchart LR; Rossio-->Alfama\n```";
/** What the agent was asked last. */
let asked = "";
const model = new ScriptedProvider(sent => {
    asked = sent.at(-1)[1];
    const step = { kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0 };
    return asked === "List the prices"
        ? { ...step, tool_calls: [{ name: "request_secret", args: { name: "SHOP_KEY", origins: ["https://shop.example"], why: "to list its prices" } }] }
        : { ...step, text: asked === "Draw the route" ? LINKED : "Answer to " + (asked.startsWith("The person granted SHOP_KEY") ? "the key" : asked.replace(/^\[attached: .*\]\n/, "")) };
});
const runner = { worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } } };
const resources = new AsyncDisposableStack();
const pages = [];
const errors = [];
try {
    const root = await mkdtemp(join(tmpdir(), "sessions-check-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    resources.defer(() => vite.close());
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const storage = await openHubStore(join(root, "desk"), { init: true, name: "Desk" });
    resources.defer(() => storage.close());
    const runtime = await openRuntime({ ...storage, model, runner });
    resources.defer(() => runtime.close());
    const token = crypto.randomUUID();
    // Told of each part of an upload the Hub gets.
    let onPart = () => {};
    const server = await listenHub({ origin, token, serve(port) {
        const leave = runtime.serve(port);
        const { onmessage } = port;
        port.onmessage = event => { if (event.data?.method === "uploadPart") onPart(); return onmessage(event); };
        return leave;
    } });
    let serving = true;
    resources.defer(() => serving && server.close());
    const browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROME });
    resources.defer(() => browser.close());

    async function device() {
        const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: "dark" });
        // Notifications kept, not shown.
        await context.addInitScript(() => {
            window.shown = [];
            window.Notification = class {
                static permission = sessionStorage.getItem("allowed") ?? "default";
                static async requestPermission() { sessionStorage.setItem("allowed", "granted"); return (this.permission = "granted"); }
                constructor(title, { body }) { this.title = title; this.body = body; window.shown.push(this); }
                close() {}
            };
        });
        const page = await context.newPage();
        pages.push(page);
        page.setDefaultTimeout(15000);
        page.on("pageerror", error => errors.push(error.message));
        await page.route("https://**/*", route => route.abort());
        await page.route(MERMAID_URL, route => route.fulfill({
            contentType: "text/javascript", headers: { "access-control-allow-origin": "*" },
            body: "export default { initialize() {}, render: async (id, code) => ({ svg: `<svg role='img' aria-label='${code.trim()}'></svg>` }) };",
        }));
        await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
        await page.getByText("Use a Hub on this computer").click();
        await page.getByLabel("Hub URL").fill(server.url);
        await page.getByLabel("Token").fill(token);
        await page.getByRole("button", { name: "Connect", exact: true }).click();
        const button = name => page.getByRole("button", { name, exact: true });
        const row = title => page.locator("nav > ul > li").filter({ has: page.getByText(title, { exact: true }) });
        const tool = async (title, name) => {
            await row(title).hover();
            await row(title).getByRole("button", { name }).click();
        };
        await button("+ New session").waitFor();
        return {
            page, button, row, tool, dialog: page.getByRole("dialog"),
            message: page.getByLabel("Message", { exact: true }),
            current: title => page.locator("nav li.current", { hasText: title }).waitFor(),
            // As when the person comes back to the tab.
            look: () => page.evaluate(() => window.dispatchEvent(new Event("focus"))),
            answer: text => page.getByText("Answer to " + text, { exact: true }),
            shot: async name => { if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, name + ".png") }); },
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
    assert.equal(await a.message.inputValue(), "Add a museum");
    await a.button("Redo").waitFor();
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

    // A key its agent asks for is typed here, kept on the Hub, and taken
    // back in Settings.
    await a.message.fill("List the prices");
    await a.button("Send").click();
    await a.page.getByText("Your agent asks for a key for shop.example").waitFor();
    await a.button("Give it").click();
    await a.page.getByText("key: paste the key").waitFor();
    await a.page.getByLabel("Key", { exact: true }).fill("sk_shop_fake");
    await a.shot("key");
    await a.button("Give it").click();
    await a.answer("the key").waitFor();
    assert.equal(await a.page.getByText("sk_shop_fake").count(), 0);
    await a.button("Settings").click();
    await a.page.getByRole("tab", { name: "Keys" }).click();
    await a.dialog.getByText("Lisbon in May (fork): its agent · SHOP_KEY").waitFor();
    await a.shot("keys");
    await a.button("Take SHOP_KEY back from Lisbon in May (fork): its agent").click();
    await a.dialog.getByText("Nothing uses it now.").waitFor();
    await a.button("Delete shop.example").click();
    await a.button("Delete key").click();
    await a.dialog.getByText("No keys yet.").waitFor();
    await a.page.keyboard.press("Escape");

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
    // How full the context is needs the size it folds at, which this Hub has none of.
    assert.equal(await a.page.getByRole("button", { name: /^Context/ }).count(), 0);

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
    await a.page.getByRole("tab", { name: "Notifications" }).click();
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
    serving = false;
    await server.close();
    await upload;
    await b.page.getByText("The connection to the Hub was lost. Try again once it’s back.").waitFor();
    assert.equal(await b.message.inputValue(), "What’s in this?");
    assert.ok(!(await kept()).includes("uploads/cut-off.bin"));
    await b.page.waitForFunction(() => /** @type {HTMLButtonElement} */ (document.querySelector("button.new"))?.disabled);
    await b.answer("And a beach").waitFor();
    assert.equal(await b.button("Edit this message").count(), 0);
    assert.equal(await b.button("Attach files").count(), 0);
    await b.tool("Lisbon in May", /^More/);
    assert.equal(await b.button("Fork…").count(), 0);
    await b.shot("offline");

    assert.deepEqual(errors, []);
    console.log("New session, undo, redo, files, rename, forks, trash on two devices, restore, emptying and offline passed.");
} catch (error) {
    for (const page of pages) if (!page.isClosed()) console.error("----\n" + (await page.locator("body").innerText()).slice(0, 700));
    console.error("page errors", errors);
    throw error;
} finally {
    await resources.disposeAsync();
}
