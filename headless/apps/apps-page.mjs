// For the browser checks, which reach no real site: a stand-in for the
// apps origin (the agex-studio-apps repo). APPS_SITE, a checkout of that
// repo, has its own files served instead.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

function host() {
    addEventListener("message", function init(event) {
        if (event.source !== parent || event.data?.type !== "agex-host-init") return;
        removeEventListener("message", init);
        window.__AGEX_PARENT_ORIGIN = event.origin;
        document.open();
        document.write(event.data.html);
        document.close();
    });
    parent.postMessage({ type: "agex-host-ready" }, "*");
}

/** Its root page. */
export const appsPage = `<!doctype html><script>(${host})()</script>`;

const saving = appsPage + `<script>navigator.serviceWorker.register("/installed/v1/worker.js").catch(() => {})</script>`;

const worker = `self.oninstall = () => self.skipWaiting();
self.onfetch = event => {
    if (event.request.mode === "navigate" && new URL(event.request.url).pathname === "/installed/v1/")
        event.respondWith(new Response(${JSON.stringify(appsPage)}, { headers: { "Content-Type": "text/html" } }));
};`;

/** What it draws a page's screenshot with: here, a blank one. */
const drawing = `export async function toCanvas(target) {
    const { width, height } = target.getBoundingClientRect();
    return Object.assign(document.createElement("canvas"), { width: Math.max(1, width), height: Math.max(1, height) });
}`;

const standIn = new Map([["/vendor/html-to-image.js", drawing], ["/", appsPage], ["/installed/v1/", saving], ["/installed/v1/worker.js", worker]]);

/** Its file at `path`, for a Studio at `parent`, or null.
 *  @param {string} path @param {string} parent */
export async function appsFile(path, parent) {
    const contentType = path.endsWith(".js") ? "text/javascript" : "text/html";
    const site = process.env.APPS_SITE;
    if (!site) return standIn.has(path) ? { contentType, body: standIn.get(path) } : null;
    const body = await readFile(join(site, path.endsWith("/") ? path + "index.html" : path), "utf8").catch(() => null);
    // The site takes apps from the Studios it knows.
    return body === null ? null : { contentType, body: body.replaceAll("http://localhost:5173", parent) };
}

/** Serve it to the Hub's own browser (`createManagedBrowser`'s
 *  `serveApps`), whose test page is at Studio's address. */
export const serveApps = (context) => context.route("https://apps.agex.studio/**", async (route) => {
    const file = await appsFile(new URL(route.request().url()).pathname, "https://agex.studio");
    return file ? route.fulfill(file) : route.fulfill({ status: 404, body: "" });
});
