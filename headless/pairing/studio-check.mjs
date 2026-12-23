// A browser and the real Hub share a fake
// private GitHub mailbox. No provider, public STUN or GitHub access.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassThrough } from "node:stream";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { ScriptedProvider } from "agex-ts";
import { noWorker } from "../check/scripted.mjs";
import { githubFixture } from "../../scripts/github-fixture.mjs";
import { githubMailbox } from "../../src/lib/hub/pairing/github.js";
import { pairedCalendar } from "../apps/paired-calendar.mjs";
import { openHubStore } from "../store.mjs";
import { openRuntime } from "../runtime.mjs";
import { createResponder } from "./rtc.mjs";
import { openPairing } from "./owner.mjs";
import { appsPage } from "../apps/apps-page.mjs";
import { databaseGrants, listenOffers } from "./listener.mjs";

async function until(check, label) {
    for (let i = 0; i < 150; i++) {
        if (await check()) return;
        await delay(200);
    }
    throw new Error("Timed out waiting for " + label);
}

/** The renderer processes under this one: the phone's and the Hub's. */
async function renderers() {
    const { stdout } = await promisify(execFile)("ps", ["-axo", "pid=,ppid=,args="], { maxBuffer: 1 << 26 });
    const rows = stdout.split("\n").map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(row => row !== null);
    const parent = new Map(rows.map(([, pid, ppid]) => [Number(pid), Number(ppid)]));
    const ours = pid => pid === process.pid || (parent.has(pid) && ours(parent.get(pid)));
    return rows.filter(([, pid, , args]) => args.includes("--type=renderer") && ours(Number(pid))).map(([, pid]) => Number(pid));
}

/** Freeze processes while `work` runs, as a sleeping device is. */
async function asleep(pids, work) {
    const send = signal => {
        for (const pid of pids) try { process.kill(pid, signal); } catch { /* It ended. */ }
    };
    send("SIGSTOP");
    try {
        await work();
    } finally {
        send("SIGCONT");
    }
}

// The session's own app, shown from the downloaded copy.
const app = `<ul></ul><button>Add checkup</button><script type="module">
async function show() {
    const { rows } = await agex.db.query("SELECT title FROM events ORDER BY id")
    document.querySelector("ul").innerHTML = rows.map((r) => "<li>" + r.title + "</li>").join("")
    document.querySelector("ul").dataset.read = ""
}
document.querySelector("button").onclick = async () => {
    await agex.db.query("INSERT INTO events VALUES (?, '2030-02-02', 'Checkup')", [crypto.randomUUID()])
    await show()
}
await show()
</script>`;

test("approve once, work without GitHub, reconnect and revoke", { timeout: 240000 }, async () => {
    const resources = new AsyncDisposableStack();
    let page;
    try {
        const root = await mkdtemp(join(tmpdir(), "studio-paired-"));
        resources.defer(() => rm(root, { recursive: true, force: true }));
        const hub = await openHubStore(join(root, "home"), { init: true, name: "Desktop" });
        resources.defer(() => hub.close());
        const session = "calendar";
        const ws = await hub.store.open(session);
        await ws.files.write("app/index.html", app);
        await ws.commit({});
        await ws.close();
        const model = new ScriptedProvider([{
            kind: "model", text: "Direct reply", thinking: "", tool_calls: [], fail: "", input_tokens: 0,
        }]);
        const runtime = await openRuntime({ ...hub, model, runner: noWorker });
        resources.defer(() => runtime.close());
        const db = await runtime.apps.database(session);
        await db.query("CREATE TABLE events(id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, title TEXT NOT NULL)");
        const grants = await databaseGrants(hub, [session]);
        const calendar = await pairedCalendar({ runtime, grant: grants.get(db.databaseId) });
        resources.defer(calendar.close);
        const fixture = githubFixture();
        const mailbox = githubMailbox({ repo: "owner/pairing", token: "server", fetch: fixture.fetch });
        const responder = await createResponder({ executablePath: process.env.CHROME });
        resources.defer(() => responder.close());
        const owner = await openPairing(hub.directory);
        resources.defer(() => owner.close());
        const input = new PassThrough();
        const output = new PassThrough();
        let terminal = "";
        output.on("data", bytes => { terminal += bytes; });
        owner.terminal(input, output);
        let admitted = 0;
        const start = authority => listenOffers({
            mailbox, responder, owner: authority, identity: hub.identity, grants, stun: [], interval: 250,
            runtime: { apps: runtime.apps, serve(port) { admitted++; return runtime.serve(port); } },
        });
        let stop = start(owner);
        resources.defer(() => stop());
        await until(() => fixture.requests.some(r => r.method === "PUT"), "discovery");

        page = await calendar.context.newPage();
        page.setDefaultTimeout(30000);
        page.on("pageerror", error => console.error(error.message));
        await page.route("https://**/*", route => route.abort());
        await page.route("https://apps.agex.studio/**", route => route.fulfill({ contentType: "text/html", body: appsPage }));
        await page.route("https://api.github.com/**", fixture.route);
        await page.route("https://api.github.com/graphql", route => route.fulfill({
            headers: { "access-control-allow-origin": "*" },
            json: { data: { viewer: { repositories: { nodes: [{
                nameWithOwner: "owner/pairing", isPrivate: true, viewerPermission: "WRITE", defaultBranchRef: { name: "main" },
            }] } } } },
        }));
        await page.addInitScript(() => {
            window.RTCPeerConnection = class extends RTCPeerConnection {
                constructor() {
                    super({ iceServers: [] });
                }
                createDataChannel(...args) {
                    const channel = super.createDataChannel(...args);
                    window.dropTransport = () => channel.close();
                    return channel;
                }
            };
        });
        const button = name => page.getByRole("button", { name, exact: true });
        // The Hub's Settings say how the connection stands.
        const settings = page.getByRole("dialog", { name: "Settings" });
        const connected = settings.getByText("Connected", { exact: true });
        const openHub = async () => {
            await button("Settings").click();
        };
        await page.goto(calendar.origin + "/hub/");
        await button("Pair with GitHub").click();
        await page.getByLabel("Device name").fill("Phone");
        await page.getByLabel("GitHub token").fill("phone-test-token");
        const before = fixture.requests.length;
        const began = Date.now();
        await button("Request pairing").click();
        const code = await page.getByLabel("Pairing code").innerText();
        await until(() => terminal.includes("approve 1 " + code), "matching terminal code");
        console.log("Loopback to code with 250 ms Hub polling:", Date.now() - began, "ms,", fixture.requests.length - before, "mock REST calls");
        assert.equal(admitted, 0);
        assert.equal(model.seen.length, 0);
        assert.equal(await button("Download calendar").count(), 0);
        await button("Codes match").click();
        // The code stays up beside where to go with it.
        await page.getByText(/Now approve this device in the Hub’s terminal/).waitFor();
        assert.equal(await page.getByLabel("Pairing code").innerText(), code);
        await page.getByText(/^[12]:\d\d left to approve$/).waitFor();
        if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, "pairing.png") });
        input.write("approve 1 " + code + "\n");
        await button("Download calendar").waitFor();
        await openHub();
        await connected.waitFor();
        await page.keyboard.press("Escape");
        assert.equal(admitted, 1);
        fixture.offline = true;
        await page.locator("li", { hasText: "calendar" }).hover();
        await button("Download calendar").click();
        await page.getByLabel("Message", { exact: true }).fill("Can we talk?");
        await button("Send").click();
        await page.getByText("Direct reply", { exact: true }).waitFor();
        // The same database, in the session's preview, which has read it: the
        // installed app's edit shows there, and an edit there reaches the Hub.
        const preview = page.frameLocator('iframe[title="App preview"]');
        await preview.locator("ul[data-read]").waitFor({ state: "attached" });
        await calendar.edit();
        await until(async () => (await db.query("SELECT title FROM events")).rows[0]?.title === "Dentist", "Calendar sync");
        const checkups = async () => (await db.query("SELECT title FROM events WHERE title = 'Checkup'")).rows.length;
        await preview.getByText("Dentist", { exact: true }).waitFor();
        await preview.getByRole("button", { name: "Add checkup" }).click();
        await until(async () => await checkups() === 1, "the preview's edit");
        fixture.offline = false;
        await openHub();
        await page.evaluate(() => window.dropTransport());
        await until(() => admitted === 2, "automatic reconnection");
        await connected.waitFor();
        assert.equal(model.seen.length, 1);
        assert.equal(terminal.match(/Pair request/g)?.length, 1);
        await page.keyboard.press("Escape");
        await preview.getByRole("button", { name: "Add checkup" }).click();
        await until(async () => await checkups() === 2, "the preview's edit after reconnecting");

        // A short sleep: the same connection picks up again.
        const cdp = await page.context().browser().newBrowserCDPSession();
        const phone = (await cdp.send("SystemInfo.getProcessInfo")).processInfo.filter(p => p.type === "renderer").map(p => p.id);
        await asleep(phone, () => delay(10000));
        const woke = Date.now();
        await preview.getByRole("button", { name: "Add checkup" }).click();
        await until(async () => await checkups() === 3, "the preview's edit after a sleep");
        console.log("Back after a sleep in", Date.now() - woke, "ms");
        assert.equal(admitted, 2);
        // One whose connection didn't survive: nothing says so, and the page
        // finds a new one by itself.
        const hubs = (await renderers()).filter(pid => !phone.includes(pid));
        assert.ok(hubs.length);
        await asleep(hubs, async () => {
            const lost = Date.now();
            await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
            await until(() => admitted === 3, "a new connection beside a silent one");
            await openHub();
            await connected.waitFor();
            console.log("Replaced a silent connection in", Date.now() - lost, "ms");
        });
        await settings.getByText(/^Connected in [\d.]+ s: GitHub/).waitFor();
        if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, "settings-connected.png") });

        // Keep the UUID and mailbox. A different Hub key must fail before
        // a new approval request or access to the downloaded library.
        await stop();
        const replacement = await openPairing(root);
        resources.defer(() => replacement.close());
        stop = start(replacement);
        await settings.getByText(/Hub key changed/).waitFor();
        assert.equal(admitted, 3);
        await stop();
        stop = start(owner);
        await button("Reconnect").click();
        await connected.waitFor();
        assert.equal(admitted, 4);
        const atRevoke = fixture.requests.length;
        input.write("revoke 1\n");
        await connected.waitFor({ state: "hidden" });
        await until(() => fixture.requests.slice(atRevoke).filter(r => r.method === "PUT").length >= 2, "fresh signaling");
        await settings.getByText(/Waiting to reconnect…$/).waitFor();
        assert.equal(admitted, 4);
        assert.equal(terminal.match(/Pair request/g)?.length, 1);
        await page.keyboard.press("Escape");
        assert.ok(await button("Send").isDisabled());
    } catch (error) {
        if (page && !page.isClosed()) console.error((await page.locator("body").innerText()).slice(0, 800));
        throw error;
    } finally {
        await resources.disposeAsync();
    }
});
