// A tiny installed app that can start only if the shell, database worker,
// app origin and asset bridge are all available.
import { appDbs } from "../src/lib/app-db-clients.js";
import { mountApp } from "../src/lib/hub/offline-frame.js";

window.install = async () => {
    const db = await appDbs.dbFor("probe");
    await db.transaction([
        ["CREATE TABLE files (path TEXT PRIMARY KEY NOT NULL, contents TEXT)"],
        ["INSERT INTO files VALUES (?, ?)", ["index.html", `<!doctype html><body><script>
            fetch("agex-asset:0:").then(r => r.text()).then(text => document.body.textContent = text);
        </script>`]],
        ["INSERT INTO files VALUES (?, ?)", ["message", "Available offline"]],
    ]);
    await db.flush();
};
window.launch = async () => {
    const db = await appDbs.dbFor("probe");
    const { rows } = await db.query("SELECT path, contents FROM files ORDER BY path");
    const page = {
        html: rows[0].contents,
        assets: [{ type: "text/plain", bytes: new TextEncoder().encode(rows[1].contents) }],
    };
    mountApp(document.getElementById("app"), page);
};
