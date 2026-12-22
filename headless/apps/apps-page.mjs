// For the browser checks, which reach no real site: a stand-in for the
// apps origin (the agex-studio-apps repo). APPS_SITE, a checkout of that
// repo, has its own files served instead.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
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
 *  `serveApps`), whose test page is at Studio's address.
 *  @param {import("playwright").BrowserContext} context */
export const serveApps = (context) => context.route("https://apps.agex.studio/**", async (route) => {
    const file = await appsFile(new URL(route.request().url()).pathname, "https://agex.studio");
    return file ? route.fulfill(file) : route.fulfill({ status: 404, body: "" });
});

/** Serve it to a browser of a check's own, over HTTPS on this machine.
 *  `answer` gives a path's file, or null to hang up; `args` are what the
 *  browser is launched with to come here for it.
 *  @param {(path: string) => Promise<{ status?: number, contentType: string, body: string } | null>} answer */
export async function serveAppsSite(answer) {
    const root = await mkdtemp(join(tmpdir(), "apps-site-"));
    const [key, cert] = [join(root, "key"), join(root, "cert")];
    /** @type {import("node:https").Server} */
    let server;
    try {
        execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=apps.agex.studio", "-keyout", key, "-out", cert], { stdio: "ignore" });
        server = createServer({ key: await readFile(key), cert: await readFile(cert) }, async (request, response) => {
            const file = await answer(new URL(request.url, "https://apps.agex.studio").pathname).catch(() => null);
            if (!file) return request.socket.destroy();
            response.writeHead(file.status ?? 200, { "content-type": file.contentType, "cache-control": "no-store" }).end(file.body);
        });
    } finally {
        await rm(root, { recursive: true, force: true });
    }
    await /** @type {Promise<void>} */ (new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve)));
    const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
    return {
        args: [`--host-resolver-rules=MAP apps.agex.studio:443 127.0.0.1:${port}`, "--ignore-certificate-errors"],
        close: () => /** @type {Promise<void>} */ (new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); })),
    };
}
