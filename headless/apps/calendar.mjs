// Chromium uses the existing Calendar shell, OPFS worker and database
// replica. Only the trusted end of the exchange moves to Node.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { offlineFixture } from "../../scripts/offline.mjs";
import { attach } from "../../scripts/port-relay.mjs";
import { openHub } from "./fixture.mjs";

// The Node end of scripts/port-relay.mjs, for this trusted fixture only.
function pack(_, value) {
    if (value instanceof Map) return { $map: [...value] };
    if (value instanceof Set) return { $set: [...value] };
    if (value instanceof Uint8Array) return { $bytes: Buffer.from(value).toString("base64") };
    return value;
}
function unpack(_, value) {
    if (value?.$map) return new Map(value.$map);
    if (value?.$set) return new Set(value.$set);
    if (typeof value?.$bytes === "string") return new Uint8Array(Buffer.from(value.$bytes, "base64"));
    return value;
}

async function connect(page, hub, grant) {
    const { port1, port2 } = new MessageChannel();
    const stop = await hub.apps.serve(port1, grant);
    await page.exposeBinding("nodeDbSend", ({ frame }, { wire }) => {
        if (frame === page.mainFrame()) port2.postMessage(JSON.parse(wire, unpack));
    });
    let tail = Promise.resolve();
    port2.onmessage = ({ data }) => {
        tail = tail.then(() => page.evaluate(wire => window.nodeDb.deliver(wire), JSON.stringify(data, pack)));
    };
    await page.evaluate(attach, { id: "nodeDb", bind: "connectDb" });
    return async () => {
        port2.close();
        stop();
        await tail;
        await page.evaluate(() => window.nodeDb.close());
    };
}

const frame = page => page.frameLocator("#app");
async function launch(page) {
    await page.locator("#launch").click();
    await frame(page).getByText("Ready", { exact: true }).waitFor();
}

test("a cold offline Calendar and Node Hub exchange edits across restarts", { timeout: 120000 }, async () => {
    const fixture = await offlineFixture({ entry: "scripts/calendar-entry.svelte.js" });
    const root = await mkdtemp(join(tmpdir(), "calendar-hub-"));
    const session = "calendar";
    const dir = join(root, "hub");
    const profile = join(root, "phone");
    let context, hub;
    try {
        hub = await openHub(dir, true);
        await (await hub.store.open(session)).close();
        const db = await hub.apps.database(session);
        await db.query("CREATE TABLE events(id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, title TEXT NOT NULL)");
        const grant = { session, hubId: hub.hubId, databaseId: db.databaseId };
        context = await fixture.persistent(profile);
        const initial = await fixture.open(context);
        const pkg = await initial.evaluate(({ grant, schema }) => window.calendarOffer(grant, schema, "v1"),
            { grant, schema: (await db.info()).schemaVersion });
        async function install(page) {
            await page.evaluate(pkg => window.openCalendar(pkg), pkg);
            const disconnect = await connect(page, hub, grant);
            await page.locator("#install").click();
            await page.locator("#launch:enabled").waitFor();
            await disconnect();
        }
        await install(initial);
        await context.close();
        context = await fixture.persistent(profile, { offline: true });
        const phone = await fixture.open(context);
        await phone.evaluate(() => window.openCalendar());
        await launch(phone);
        const app = frame(phone);
        await app.getByLabel("Date").fill("2030-01-01");
        await app.getByLabel("Event").fill("Dentist");
        await app.getByRole("button", { name: "Add event" }).click();
        await app.getByText("2030-01-01 Dentist").waitFor();
        assert.equal((await phone.evaluate(() => window.showStatus())).confirmed, false);
        await db.query("INSERT INTO events VALUES ('b','2030-01-02','Birthday')");
        await hub.close();
        hub = await openHub(dir);
        await context.setOffline(false);
        const disconnect = await connect(phone, hub, grant);
        assert.equal((await phone.evaluate(() => window.app.sync())).state, "synced");
        await disconnect();
        await hub.close();
        hub = await openHub(dir);
        const rows = await (await hub.apps.database(session)).query("SELECT title FROM events ORDER BY day");
        assert.deepEqual(rows.rows.map(row => row.title), ["Dentist", "Birthday"]);
        const tablet = await fixture.open();
        await install(tablet);
        await launch(tablet);
        assert.deepEqual(await frame(tablet).locator("li").allTextContents(), ["2030-01-01 Dentist", "2030-01-02 Birthday"]);
    } finally {
        await context?.close();
        await fixture.close();
        await hub?.close();
        await rm(root, { recursive: true, force: true });
    }
});
