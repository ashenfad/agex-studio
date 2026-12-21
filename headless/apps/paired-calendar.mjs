// Trusted test fixture. Only installation uses the Playwright relay in
// pairedCalendar. The production Studio tab manages its own connection.
import { offlineFixture } from "../../scripts/offline.mjs";
import { attach } from "../../scripts/port-relay.mjs";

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

export async function connect(page, hub, grant) {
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
export async function launch(page) {
    await page.locator("#launch").click();
    await frame(page).getByText("Ready", { exact: true }).waitFor();
}

export async function install(page, hub, grant) {
    const db = await hub.apps.database(grant.session);
    const pkg = await page.evaluate(({ grant, schema }) => window.calendarOffer(grant, schema, "v1"),
        { grant, schema: (await db.info()).schemaVersion });
    await page.evaluate(pkg => window.openCalendar(pkg), pkg);
    const disconnect = await connect(page, hub, grant);
    try {
        await page.locator("#install").click();
        await page.locator("#launch:enabled").waitFor();
    } finally {
        await disconnect();
    }
}

export async function addDentist(page) {
    const app = frame(page);
    await app.getByLabel("Date").fill("2030-01-01");
    await app.getByLabel("Event").fill("Dentist");
    await app.getByRole("button", { name: "Add event" }).click();
    await app.getByText("2030-01-01 Dentist", { exact: true }).waitFor();
}

export async function pairedCalendar({ runtime, grant }) {
    const fixture = await offlineFixture({ entry: "scripts/calendar-entry.svelte.js", hub: true });
    try {
        const phone = await fixture.open();
        await install(phone, runtime, grant);
        await phone.getByText("Offline", { exact: true }).waitFor();
        await launch(phone);
        const { context, origin, close } = fixture;
        return { context, origin, close, edit: () => addDentist(phone) };
    } catch (error) {
        await fixture.close();
        throw error;
    }
}
