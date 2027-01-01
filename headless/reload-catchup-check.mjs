// One tab reloads with a turn running, an unacknowledged edit and a draft.
// Stop the session download in the middle, reload once more and let it finish.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { settleFork } from "../src/lib/store.js";
import { appsFile, serveAppsSite } from "./apps/apps-page.mjs";
import { step, use } from "./check/scripted.mjs";
import { download, until, withStudio } from "./check/studio.mjs";

const finish = Promise.withResolvers();
let requests = 0;
const model = new ScriptedProvider(async () => {
    if (++requests === 1) return use("run_ts", { code: 'await fs.write("large.txt", "x".repeat(2500000))' });
    await finish.promise;
    return step({ text: "Report ready" });
});

async function seed(store) {
    const ws = await store.open("home");
    await ws.files.write("app/index.html", `<button id="add">Loading</button>
        <script type="module">
            const add = document.querySelector("#add")
            await agex.db.query("SELECT text FROM items")
            add.textContent = "Add"
            add.onclick = async () => {
                await agex.db.query("INSERT INTO items (text) VALUES (?)", ["one"])
                add.textContent = "Added"
            }
        </script>`);
    await settleFork(ws, { title: "home", createdAt: 1, updatedAt: 1 }, undefined, "test");
    await ws.close();
}

let blockEdits = false;
let heldEdit = false;
let pause = true;
let connections = 0;
let sends = 0;
function relay(port, serve) {
    const { port1, port2 } = new MessageChannel();
    const first = ++connections === 1;
    const apps = new Set();
    let pages = 0;
    port.onmessage = ({ data }) => {
        if (data.method === "appPort") apps.add(data.id);
        if (data.method === "send") sends++;
        if (first && blockEdits && data.type === "port" && apps.has(data.id) && data.part) {
            heldEdit = true;
            return;
        }
        port2.postMessage(data);
    };
    port2.onmessage = ({ data }) => {
        if (pause && data.value?.bytes?.length === 1024 * 1024 && ++pages === 2) return;
        port.postMessage(data);
    };
    const stop = serve(port1);
    return () => { stop(); port2.close(); };
}

let origin;
const apps = await serveAppsSite(async path => await appsFile(path, origin)
    ?? { status: 404, contentType: "text/html", body: "Not here" });
await withStudio({ model, seed, worker: true, serve: relay, args: apps.args }, async ({ runtime, newPage, open, origin: at }) => {
    origin = at;
    const data = await runtime.apps.database("home");
    await data.query("CREATE TABLE items (id INTEGER PRIMARY KEY NOT NULL, text TEXT)");
    const rows = async () => (await data.query("SELECT text FROM items")).rows.map(r => r.text);
    const page = await newPage({ allow: "https://apps.agex.studio" });
    await open(page);
    await download(page, "home");
    const frame = page.frameLocator('iframe[title="App preview"]');
    const draft = page.getByLabel("Message", { exact: true });
    const text = value => page.locator(".messages").getByText(value, { exact: true });
    const bar = page.locator("header").getByRole("progressbar", { name: /Updating session · \d+%/ });
    await frame.getByText("Add", { exact: true }).waitFor();
    await draft.fill("Prepare the report");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await until(() => requests === 2, "The Hub never reached the second model step");
    await draft.fill("Unsent draft");
    blockEdits = true;
    await frame.locator("#add").click();
    await frame.getByText("Added").waitFor();
    await until(() => heldEdit, "The app did not try to send the change");
    assert.deepEqual(await rows(), []);

    await page.reload();
    await bar.waitFor();
    const percent = Number(await bar.getAttribute("aria-valuenow"));
    assert.ok(percent > 0 && percent < 100);
    assert.equal(await draft.inputValue(), "Unsent draft");
    pause = false;
    await page.reload();
    await text("Prepare the report").waitFor();
    assert.equal(await draft.inputValue(), "Unsent draft");
    finish.resolve();
    await text("Report ready").waitFor();
    await until(async () => (await rows()).length, "The Hub never got the app edit");
    await bar.waitFor({ state: "hidden" });
    assert.deepEqual(await rows(), ["one"]);
    assert.equal(await draft.inputValue(), "Unsent draft");
    assert.equal(await text("Prepare the report").count(), 1);
    assert.equal(await text("Report ready").count(), 1);
    assert.equal(sends, 1);
    assert.equal(requests, 2);
}).finally(() => { finish.resolve(); return apps.close(); });
