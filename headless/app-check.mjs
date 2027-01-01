// A Hub session's app, shown on a device from its
// copy: its data both ways, its tables, its model, offline and removal.
// A scripted model, loopback only.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { ScriptedProvider } from "agex-ts";
import { settleFork } from "../src/lib/store.js";
import { appsFile, serveAppsSite } from "./apps/apps-page.mjs";
import { step } from "./check/scripted.mjs";
import { download, goTo, shot, until, withStudio } from "./check/studio.mjs";

const app = title => `<h1>${title}</h1><ul id="notes"></ul><p id="out"></p><p id="visits"></p>
<button id="add">Add</button><button id="edit">Edit</button><button id="grow">Grow</button><button id="task">Task</button><button id="ask">Ask</button>
<button id="cache">Cache</button><button id="keep">Keep</button><button id="tell">Tell</button><button id="price">Price</button><button id="hum">Hum</button>
<script type="module">
const out = (value) => { document.querySelector("#out").textContent = value }
const on = (id, work) => { document.getElementById(id).onclick = () => { out("…"); work().then(out, (e) => out("Failed: " + e.message)) } }
async function show() {
    const { rows } = await agex.db.query("SELECT text FROM notes ORDER BY id")
    document.querySelector("#notes").innerHTML = rows.map((r) => "<li>" + r.text + "</li>").join("")
}
localStorage.setItem("visits", Number(localStorage.getItem("visits") ?? 0) + 1)
document.querySelector("#visits").textContent = "Visit " + localStorage.getItem("visits")
try {
    await agex.db.transaction(["CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY NOT NULL, text TEXT)", "CREATE INDEX IF NOT EXISTS by_text ON notes (text)"])
    await show()
    out("Ready")
} catch (e) { out("Failed: " + e.message) }
let n = 0
on("add", async () => { await agex.db.query("INSERT INTO notes (text) VALUES (?)", ["Mine " + ++n]); await show(); return "Added" })
on("edit", async () => { await agex.db.query("UPDATE notes SET text = 'Only here' WHERE id = 1"); return "Edited" })
on("grow", async () => { await agex.db.query("ALTER TABLE notes ADD COLUMN done INTEGER"); await agex.db.query("UPDATE notes SET done = 1"); return "Grown" })
on("task", async () => "Task: " + await agex.task({ name: "double", instructions: "Double n.", params: { n: { type: "number" } }, returns: { type: "number" } })({ n: 21 }))
on("ask", async () => {
    let text = ""
    for await (const event of agex.model().stream([{ id: "m", role: "user", parts: [{ kind: "text", text: "hi" }] }], [], {}, {})) if (event.kind === "TextDelta") text += event.text
    return "Model: " + text
})
on("tell", async () => "Shown: " + await notify("Dentist", "In ten minutes"))
on("price", async () => "Price: " + (await (await agex.fetch("https://shop.example/price", { headers: { Authorization: "Bearer ${'$'}{SHOP_KEY}" } })).json()).price)
// Writes on and on, as a game or a slider does.
let hum = 9
let humming
document.querySelector("#hum").onclick = () => {
    if (humming) { clearInterval(humming); humming = undefined; return out("Still") }
    humming = setInterval(async () => { const now = ++hum; await agex.db.query("UPDATE notes SET done = ? WHERE id = 1", [now]); if (humming) out(String(now)) }, 100)
}
on("cache", async () => "Cache: " + (await getCacheValue("total")).sum)
on("keep", async () => { const kv = agex.kvStore(); await kv.set("k", new Uint8Array([7])); return "Kept " + (await kv.get("k"))[0] })
</script>`;
// What an agent writes to show a chart and a table in its reply.
const plot = `const months = ['Jan', 'Feb', 'Mar'];
const s = { Northern: [-2, 0, 4], Southern: [23, 23, 21] };
ui.temps = { data: Object.entries(s).map(([name, y]) => ({ type: 'scatter', mode: 'lines+markers', name, x: months, y })),
    layout: { title: { text: 'Monthly temperature' } } };
ui.rows = [{ month: 'Jan', degrees: -2 }, { month: 'Feb', degrees: 0 }];`;
// A table placed in its text by a turn that then works on.
const placed = async messages => {
    const last = messages.at(-1)[1];
    if (last.includes("worked on")) return step({ text: "All placed" });
    if (!last.includes("ui artifacts:")) return step({ tool_calls: [{ name: "run_ts", args: { code: "ui.early = [{ city: 'Oslo' }]" } }] });
    return step({ text: "First this.\n\n![early](/workspace/ui/early.table.json)", tool_calls: [{ name: "run_ts", args: { code: "await new Promise(r => setTimeout(r, 4000)); console.log('worked on')" } }] });
};
// An agent that looks at the app's data at once.
const counted = messages => {
    const found = /found (\d+)/.exec(messages.at(-1)[1]);
    return step(found ? { text: "Counted " + found[1] } : { tool_calls: [{ name: "run_ts", args: { code: "const { rows } = await db.query('SELECT max(done) AS n FROM notes'); console.log('found ' + rows[0].n)" } }] });
};
const model = new ScriptedProvider(messages => JSON.stringify(messages).includes("Place it") ? placed(messages)
    : JSON.stringify(messages).includes("Plot it")
    ? JSON.stringify(messages).includes("ui artifacts:") ? step({ text: "Here they are" }) : step({ tool_calls: [{ name: "run_ts", args: { code: plot } }] })
    : JSON.stringify(messages).includes("Count it") ? counted(messages)
    : JSON.stringify(messages).includes("Double n.")
    ? step({ tool_calls: [{ name: "run_ts", args: { code: "await task.success(n * 2)" } }] })
    : step({ text: "Hello from the Hub" }));
// The apps site as it was before it had a page that works offline,
// then with it. A server of its own, since full Chrome fetches a
// service worker past Playwright's routes.
let offlinePage = false;
let internet = true;
let origin = "";
const asked = [];
const apps = await serveAppsSite(async (path) => {
    if (!internet) return null;
    asked.push(path);
    const file = path === "/" || offlinePage ? await appsFile(path, origin) : null;
    return file ?? { status: 404, contentType: "text/html", body: "Not here" };
});
async function seed(store) {
    for (const [name, source] of [["home", undefined], ["found", { kind: "bundle", name: "found" }]]) {
        const ws = await store.open(name);
        await ws.files.write("app/index.html", app(name === "home" ? "Notes" : "Found"));
        await ws.files.write("app/agex.json", JSON.stringify({ needs: { secrets: [{ name: "SHOP_KEY", origins: ["https://shop.example"], in: "header:Authorization", why: "to show prices" }] } }));
        await settleFork(ws, { title: name, createdAt: 1, updatedAt: 1 }, source, "test");
        await ws.close();
    }
}

// Hold a reconnect until the device has switched away from its preview.
let hold = false;
let resume;
function serve(port, start) {
    if (!hold) return start(port);
    let stop;
    resume = () => { stop = start(port); };
    return () => stop?.();
}

await withStudio({ model, worker: true, seed, serve, args: apps.args }, async ({ runtime, newPage, open, connect: connectPage, listen, hangUp, origin: at }) => {
    origin = at;
    const data = await runtime.apps.database("home");
    await data.query("CREATE TABLE notes (id INTEGER PRIMARY KEY NOT NULL, text TEXT)");
    await data.query("CREATE INDEX by_text ON notes (text)");
    await data.query("INSERT INTO notes (text) VALUES ('From the Hub')");
    const page = await newPage({ allow: "https://apps.agex.studio" });
    // Notifications kept, not shown.
    await page.addInitScript(() => {
        window.shown = [];
        window.Notification = class {
            static permission = "default";
            static async requestPermission() { return (this.permission = "granted"); }
            constructor(title, { body }) { window.shown.push(`${title}: ${body}`); }
        };
    });
    async function connected(yes) {
        internet = yes;
        await page.context().setOffline(!yes);
    }
    const button = name => page.getByRole("button", { name, exact: true });
    const frame = page.frameLocator('iframe[title="App preview"]');
    const out = value => frame.locator("#out").getByText(value, { exact: true }).waitFor();
    const note = value => frame.locator("#notes").getByText(value, { exact: true }).waitFor();
    const click = id => frame.locator("#" + id).click();
    const rows = async (db = data) => (await db.query("SELECT text FROM notes ORDER BY id")).rows.map(row => row.text);
    const connect = () => connectPage(page);

    // It opens at the app, with the Hub's data in it.
    await open(page);
    await download(page, "home");
    await frame.getByRole("heading", { name: "Notes" }).waitFor();
    await out("Ready");
    await note("From the Hub");
    assert.deepEqual(asked, ["/installed/v1/", "/"]);
    await shot(page, "app");

    // Data goes both ways.
    await click("add");
    await note("Mine 1");
    await until(async () => (await rows()).includes("Mine 1"), "The Hub never got the row");
    await data.query("INSERT INTO notes (text) VALUES ('Later')");
    await note("Later");
    await out("Ready");

    // A change to the tables is made on the Hub, then used here.
    await click("grow");
    await out("Grown");
    await until(async () => (await data.query("SELECT count(*) AS n FROM notes WHERE done = 1")).rows[0].n === 3, "The new column never filled");
    await click("keep");
    await out("Kept 7");
    // A notification, once the browser allows them.
    await click("tell");
    await out("Shown: false");
    await button("Settings").click();
    await page.getByLabel(/Notify me when/).check();
    await page.keyboard.press("Escape");
    // A click as the dialog closes can miss on a busy machine.
    await until(async () => {
        await click("tell");
        return frame.locator("#out").getByText("Shown: true", { exact: true }).waitFor({ timeout: 2000 }).then(() => true, () => false);
    }, "The app never got to notify");
    assert.equal((await page.evaluate(() => window.shown))[0], "Dentist: In ten minutes");

    // What only the Hub has: its cache, its model and a task's own world.
    await runtime.studio.hub.openSession("home");
    const { ws } = runtime.studio.opened("home");
    await ws.cache.set("total", { sum: 42 });
    await click("cache");
    await out("Cache: 42");
    await click("ask");
    await out("Model: Hello from the Hub");
    await click("task");
    await out("Task: 42");

    // A Hub has no keys for an app's requests.
    await click("price");
    await out("Failed: agex.fetch: this app is on a Hub, which keeps no keys for services");

    // An app that never pauses still sends what it writes, and a message
    // takes the last of it along.
    await click("hum");
    await until(async () => (await data.query("SELECT max(done) AS n FROM notes")).rows[0].n >= 10, "The Hub heard nothing of an app that kept writing");
    await page.getByLabel("Message", { exact: true }).fill("Count it");
    const before = Number(await frame.locator("#out").innerText());
    await button("Send").click();
    const reply = await page.getByText(/^Counted \d+$/).innerText();
    assert.ok(before >= 10 && Number(reply.split(" ")[1]) >= before, `${reply}, when the app had written ${before}`);
    await click("hum");
    await out("Still");

    // A chart and a table made in code show in the reply.
    await page.getByLabel("Message", { exact: true }).fill("Plot it");
    await button("Send").click();
    await page.getByText("Here they are", { exact: true }).waitFor();
    await page.locator(".artifact").getByRole("cell", { name: "Feb", exact: true }).waitFor();
    assert.equal(await page.locator(".artifact").count(), 2);
    assert.equal(await page.locator(".artifact").getByText(/isn't in the workspace/).count(), 0);
    if (process.env.SHOT) await page.waitForTimeout(3000);
    await shot(page, "ui");

    // One the agent places in its text shows while its turn still runs.
    await page.getByLabel("Message", { exact: true }).fill("Place it");
    await button("Send").click();
    await page.locator(".artifact").getByRole("cell", { name: "Oslo", exact: true }).waitFor();
    assert.equal(await page.getByText("All placed", { exact: true }).count(), 0);
    assert.ok(await button("Stop").isVisible());
    await page.getByText("All placed", { exact: true }).waitFor();
    await button("Stop").waitFor({ state: "hidden" });

    // A new revision shows by itself. Its saved settings stay.
    await ws.files.write("app/index.html", app("Notes 2"));
    await ws.commit({});
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await frame.getByRole("heading", { name: "Notes 2" }).waitFor();
    await out("Ready");
    assert.notEqual(await frame.locator("#visits").innerText(), "Visit 1");

    // With no internet, and the apps site's page never saved here.
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await connected(false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText(/can’t open without a connection yet/).waitFor();
    await shot(page, "offline");
    // It opens by itself once there is, and is saved for the next time.
    offlinePage = true;
    await connected(true);
    await out("Ready");
    const saved = () => page.frames().find(f => f.url().startsWith("https://apps.agex.studio/"))
        .evaluate(async () => (await navigator.serviceWorker.getRegistration("/installed/v1/"))?.active?.state);
    await until(async () => await saved() === "activated", "The apps site's page was never saved");

    // Without the Hub or any network, from a page opened anew.
    await hangUp();
    await connected(false);
    asked.length = 0;
    await page.reload({ waitUntil: "domcontentloaded" });
    await out("Ready");
    await note("Later");
    await click("add");
    await out("Added");
    await click("ask");
    await out("Failed: The Hub is offline. Reconnect to use the model.");
    await click("grow");
    await out("Failed: Changing the app’s tables needs the Hub. Reconnect and try again.");
    assert.equal((await rows()).length, 3);
    // It isn't removed while the Hub lacks some of it.
    async function remove(name) {
        await page.locator("li", { hasText: name }).first().hover();
        await button("More for " + name).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("button", { name: /^(Delete|Remove from this device)…$/ }).click();
        const here = dialog.getByText("This device only");
        if (await here.count()) await here.click();
        await button("Remove from this device").click();
    }
    await remove("home");
    await page.getByText(/changes here that the Hub doesn’t have/).waitFor();
    // The app saw to its own data. Nothing came from the apps site.
    assert.deepEqual(asked, []);
    await connected(true);
    await listen();
    await connect();
    await until(async () => (await rows()).length === 4, "What was written offline never reached the Hub");
    await page.keyboard.press("Escape");

    // One from elsewhere, whose tables aren't there yet, asks first.
    await download(page, "found");
    await frame.getByRole("heading", { name: "Found" }).waitFor();
    await out("Ready");
    await click("add");
    await until(async () => (await rows(await runtime.apps.database("found"))).length === 1, "The new database stayed empty");
    await click("ask");
    await page.getByText(/came from elsewhere/).waitFor();
    await shot(page, "ask");
    await button("Not now").click();
    await page.getByText("This app’s model calls are stopped.").waitFor();
    await button("Let them go on").click();
    // The app moves up as this goes: a click meanwhile can miss.
    await page.getByText("This app’s model calls are stopped.").waitFor({ state: "hidden" });
    await click("ask");
    await out("Model: Hello from the Hub");

    // Both apps write offline. Switch places before the connection is
    // ready, leaving home selected, with no preview to send its edits.
    await hangUp();
    await page.locator("nav").getByText("Offline", { exact: true }).waitFor();
    await click("add");
    await out("Added");
    await page.locator("nav li button").filter({ hasText: "home" }).first().click();
    await frame.getByRole("heading", { name: "Notes 2" }).waitFor();
    await out("Ready");
    await click("add");
    await out("Added");
    const found = await runtime.apps.database("found");
    assert.equal((await rows(found)).length, 1);
    assert.equal((await rows()).length, 4);
    hold = true;
    await listen();
    await connect();
    await page.keyboard.press("Escape");
    await goTo(page, /^This browser/);
    await page.locator('iframe[title="App preview"]').waitFor({ state: "detached" });
    await until(() => resume, "The reconnect didn't start");
    hold = false;
    resume();
    await until(async () => (await rows(found)).length === 2, "The other app never sent its edit");
    await until(async () => (await rows()).length === 5, "The selected app never sent its edit");
    await goTo(page, /^Desk/);
    await out("Ready");

    // Removing the copy takes its data too, and leaves the Hub's.
    const kept = () => page.evaluate(async () => ({
        databases: (await indexedDB.databases()).filter(({ name }) => name.startsWith("agex-replica-")).length,
        saved: Object.keys(localStorage).filter(key => key.startsWith("agex-hub-db:") || key.startsWith("agex-app:")).length,
    }));
    assert.equal((await kept()).databases, 2);
    await remove("found");
    await remove("home");
    await until(async () => { const left = await kept(); return !left.databases && !left.saved; }, "The app's data stayed on the device");
    assert.equal((await rows()).length, 5);
    assert.equal((await rows(found)).length, 2);

    // Conflicting edits leave a recovery copy, even across a reconnect.
    await download(page, "home");
    await out("Ready");
    await hangUp();
    await page.locator("nav").getByText("Offline", { exact: true }).waitFor();
    await click("edit");
    await out("Edited");
    await data.query("UPDATE notes SET text = 'Only there' WHERE id = 1");
    await listen();
    await connect();
    await page.keyboard.press("Escape");
    const saving = page.waitForEvent("download");
    await button("Download this device’s data").click();
    const recovery = await saving;
    assert.ok((await readFile(await recovery.path())).includes("Only here"));
    assert.equal((await rows())[0], "Only there");
    await button("Go on with the Hub’s copy").click();
    await note("Only there");

    // Forgetting the Hub says what would be lost.
    await hangUp();
    await page.getByText(/^Offline/).first().waitFor({ state: "attached" });
    await click("add");
    await out("Added");
    await button("Settings").click();
    await button("Forget Hub…").click();
    await page.getByText(/changes the Hub doesn’t have yet/).waitFor();
    await button("Forget Hub").click();
    await until(async () => { const left = await kept(); return !left.databases && !left.saved; }, "Forgetting the Hub left its apps' data");
    console.log("An app's data, tables, cache, model, tasks, new revisions, removal, and use with no network passed.");
}).finally(() => apps.close());
