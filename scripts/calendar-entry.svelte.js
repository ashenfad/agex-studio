// The Playwright driver can hand this test shell one approved package
// and a trusted port. No workspace or model lives on a Spoke.
import { followDatabase } from "../src/lib/hub/follow.js";
import { mount } from "svelte";
import InstalledApp from "../src/lib/hub/InstalledApp.svelte";
import { installedApps } from "../src/lib/app-catalog.js";
import { installation } from "../src/lib/hub/installation.js";

const calendar = `<!doctype html><html><head><title>Calendar</title></head><body>
<h1>Calendar</h1>
<form><input type="date" aria-label="Date" required><input aria-label="Event" required>
<button>Add event</button></form><ul></ul><output></output>
<script>
    const [date, title] = document.querySelectorAll("input");
    async function list() {
        const { rows } = await agex.db.query("SELECT day, title FROM events ORDER BY day, title");
        document.querySelector("ul").replaceChildren(...rows.map(row => {
            const item = document.createElement("li");
            item.textContent = row.day + " " + row.title;
            return item;
        }));
        document.querySelector("output").textContent = "Ready";
    }
    document.querySelector("form").onsubmit = async event => {
        event.preventDefault();
        await agex.db.query("INSERT INTO events VALUES (?,?,?)", [crypto.randomUUID(), date.value, title.value]);
        title.value = "";
        await list();
    };
    list();
</script></body></html>`;

window.calendarOffer = async (grant, schemaVersion, revision) => {
    const { buildAppPackage } = await import("../src/lib/hub/app-package.js");
    return {
        schemaVersion,
        ...await buildAppPackage({
            ...grant, appId: "calendar", revision, title: "Calendar",
        }, { files: { "app/index.html": revision === "v2"
            ? calendar.replace("SELECT day, title FROM", "SELECT day, subject AS title FROM")
            : calendar } }),
    };
};

window.startHub = async () => {
    const { openStore } = await import("../src/lib/store.js");
    const { appDbs } = await import("../src/lib/app-db-clients.js");
    const { hubIdentity } = await import("../src/lib/hub/identity.js");
    const { hostSessionDatabase } = await import("../src/lib/hub/app-host.js");
    const session = "calendar";
    const store = await openStore();
    await (await store.open(session)).close();
    const db = await appDbs.dbFor(session);
    await db.query("CREATE TABLE events(id TEXT PRIMARY KEY NOT NULL, day TEXT NOT NULL, title TEXT NOT NULL)");
    const grant = { session, hubId: (await hubIdentity()).id, databaseId: await appDbs.idOf(session) };
    window.serveDb = port => hostSessionDatabase(port, grant);
    window.hostQuery = (...args) => db.query(...args);
    window.publish = async revision => window.calendarOffer(grant, (await db.info()).schemaVersion, revision);
    return window.publish("v1");
};

window.openCalendar = async (identity) => {
    const app = await installation(identity ?? (await installedApps.list())[0]);
    document.getElementById("app").remove();
    let connected = $state(false);
    let offer = $state.raw(identity);
    // Count requests on a test-only model port. No credential or
    // provider is used. The database port goes to the actual host.
    window.calls = 0;
    function callsPort() {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = ({ data }) => {
            if (data.type === "disconnect") return port1.close();
            if (data.type !== "agex-task") return;
            window.calls++;
            port1.postMessage({ type: "end", serial: data.serial, value: "Received", error: null });
        };
        return port2;
    }
    const panel = mount(InstalledApp, {
        target: document.body,
        props: { app, callsPort, get offer() { return offer; }, get connected() { return connected; } },
    });
    window.connectDb = (port) => {
        const leave = window.follow ? followDatabase(app, port, result => {
            window.changes.push(result.state);
            void panel.refresh();
        }, error => { window.syncError = error.message; }) : app.connect(port);
        connected = true;
        return () => {
            leave();
            connected = false;
        };
    };
    window.offer = (pkg) => { offer = pkg; };
    window.app = app;
    window.showStatus = async () => {
        await panel.refresh();
        return app.status();
    };
    window.recover = async (id) => {
        const bytes = await app.exportDatabase(id);
        const { MemoryDirectory, openDatabase } = await import("@agex-ts/kvsql");
        const file = await openDatabase(new MemoryDirectory(new Map([["saved.db", bytes]])), "saved.db");
        try {
            return file.db.selectValues("SELECT title FROM events ORDER BY day");
        } finally {
            file.close();
        }
    };
};
