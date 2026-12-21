import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offlineFixture } from "./offline.mjs";
import { relay } from "./port-relay.mjs";

const fixture = await offlineFixture({ entry: "scripts/calendar-entry.svelte.js" });
const dir = await mkdtemp(join(tmpdir(), "studio-phone-"));
let profile;
const frame = page => page.frameLocator("#app");
const launch = async page => {
    await page.locator("#launch").click();
    await frame(page).getByText("Ready", { exact: true }).waitFor();
};
const sync = page => page.evaluate(async () => {
    try { return await window.app.sync(); }
    finally { await window.showStatus(); }
});
const status = page => page.evaluate(() => window.showStatus());
const titles = page => frame(page).locator("li").allTextContents();
async function add(page, day, title) {
    const app = frame(page);
    await app.getByLabel("Date").fill(day);
    await app.getByLabel("Event").fill(title);
    await app.getByRole("button", { name: "Add event" }).click();
    await app.getByText(day + " " + title, { exact: true }).waitFor();
}

try {
    const host = await fixture.open();
    const pkg = await host.evaluate(() => window.startHub());
    async function install(page) {
        await page.evaluate(pkg => window.openCalendar(pkg), pkg);
        const disconnect = await relay(host, page);
        await page.locator("#install").click();
        await page.locator("#launch:enabled").waitFor();
        await disconnect();
    }

    profile = await fixture.persistent(dir);
    await install(await fixture.open(profile));
    await profile.close();
    profile = await fixture.persistent(dir, { offline: true });
    const phone = await fixture.open(profile);
    phone.on("console", msg => { if (msg.type() === "error") console.warn(msg.text().slice(0, 240)); });
    await phone.evaluate(() => window.openCalendar());
    await launch(phone);
    await add(phone, "2030-01-01", "Dentist");
    assert.equal((await status(phone)).confirmed, false);
    await host.evaluate(() => hostQuery("INSERT INTO events VALUES ('b','2030-01-02','Birthday')"));
    const ask = () => frame(phone).locator("body").evaluate(() => window.agex.task({})({}));
    await assert.rejects(ask(), /offline/);
    await frame(phone).getByLabel("Event").fill("Draft");
    await profile.setOffline(false);
    await relay(host, phone, { dropAck: true });
    await assert.rejects(sync(phone), /disconnect/);
    assert.equal((await status(phone)).confirmed, false);
    const disconnect = await relay(host, phone);
    assert.equal(await frame(phone).getByLabel("Event").inputValue(), "Draft");
    assert.equal(await ask(), "Received");
    assert.equal(await phone.evaluate(() => window.calls), 1);
    assert.equal((await sync(phone)).state, "synced");
    assert.equal((await status(phone)).confirmed, true);
    const tablet = await fixture.open(await fixture.browser.newContext());
    await install(tablet);
    await launch(tablet);
    assert.deepEqual(await titles(tablet), ["2030-01-01 Dentist", "2030-01-02 Birthday"]);
    console.log("Cold Calendar install, offline edit, lost acknowledgement and tablet passed.");

    await disconnect();
    await tablet.evaluate(() => {
        window.changes = [];
        window.follow = true;
    });
    const stop = await relay(host, tablet);
    await tablet.waitForFunction(() => window.changes.length === 1);
    await launch(phone);
    const edit = (page, title) => frame(page).locator("body").evaluate(
        (_, title) => window.agex.db.query("UPDATE events SET title=? WHERE id='b'", [title]), title);
    await edit(phone, "Phone edit");
    await host.evaluate(() => hostQuery("UPDATE events SET title='Hub edit' WHERE id='b'"));
    await tablet.waitForFunction(() => window.changes.length > 1 || window.syncError);
    assert.deepEqual(await tablet.evaluate(() => window.changes), ["synced", "synced"]);
    await launch(tablet);
    assert.deepEqual(await titles(tablet), ["2030-01-01 Dentist", "2030-01-02 Hub edit"]);
    await stop();
    const leave = await relay(host, phone);
    const conflict = await sync(phone);
    assert.equal(conflict.state, "rejected");
    assert.deepEqual(await phone.evaluate(id => recover(id), conflict.checkpoint.id), ["Dentist", "Phone edit"]);
    const recovery = phone.getByRole("button", { name: /Download checkpoint/ }).first();
    await recovery.waitFor();
    const [download] = await Promise.all([phone.waitForEvent("download"), recovery.click()]);
    assert.equal(await download.failure(), null);
    await launch(phone);
    assert.deepEqual(await titles(phone), ["2030-01-01 Dentist", "2030-01-02 Hub edit"]);
    await leave();
    await add(phone, "2030-01-03", "Old schema");
    await host.evaluate(() => hostQuery("ALTER TABLE events RENAME COLUMN title TO subject"));
    const close = await relay(host, phone);
    const stale = await sync(phone);
    assert.equal(stale.state, "rejected");
    assert.equal((await status(phone)).upgradeRequired, true);
    assert.ok((await phone.evaluate(id => recover(id), stale.checkpoint.id)).includes("Old schema"));
    await phone.getByText("Update required to use this database.").waitFor();
    assert.ok(await phone.locator("#launch").isDisabled());
    const next = await host.evaluate(() => window.publish("v2"));
    await phone.evaluate(pkg => window.offer(pkg), next);
    assert.equal((await status(phone)).installed.revision, "v1");
    await phone.getByRole("button", { name: "Update" }).click();
    await phone.locator("#launch:enabled").waitFor();
    await launch(phone);
    assert.equal((await status(phone)).installed.revision, "v2");
    assert.deepEqual(await titles(phone), ["2030-01-01 Dentist", "2030-01-02 Hub edit"]);
    await close();
    console.log("Conflict and schema recovery passed.");
} finally {
    await profile?.close();
    await fixture.close();
    await rm(dir, { recursive: true, force: true });
}
