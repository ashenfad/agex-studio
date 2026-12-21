// Chromium uses the existing Calendar shell, OPFS worker and database
// replica. Only the trusted end of the exchange moves to Node.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { offlineFixture } from "../../scripts/offline.mjs";
import { addDentist, connect, install, launch } from "./paired-calendar.mjs";
import { openHub } from "./fixture.mjs";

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
        await install(await fixture.open(context), hub, grant);
        await context.close();
        context = await fixture.persistent(profile, { offline: true });
        const phone = await fixture.open(context);
        await phone.evaluate(() => window.openCalendar());
        await launch(phone);
        await addDentist(phone);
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
        await install(tablet, hub, grant);
        await launch(tablet);
        assert.deepEqual(await tablet.frameLocator("#app").locator("li").allTextContents(), ["2030-01-01 Dentist", "2030-01-02 Birthday"]);
    } finally {
        await context?.close();
        await fixture.close();
        await hub?.close();
        await rm(root, { recursive: true, force: true });
    }
});
