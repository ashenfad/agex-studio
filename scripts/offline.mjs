// Loopback-only deployment fixture for a Spoke and its separate apps
// origin. Both are static sites. No routes or workers in Studio's build.
import { readdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { build } from "vite";
import config from "../vite.config.js";

const scope = "/installed/v1/";

// The apps origin must ship this itself. Studio cannot register a service
// worker on its behalf. Pin one parent and the actual parent window. Keep
// the boot document in the worker script, outside app-writable CacheStorage.
function boot(parentOrigin) {
    if (parent === window) return;
    function init(event) {
        const data = event.data;
        if (event.source !== parent || event.origin !== parentOrigin ||
            data?.type !== "agex-host-init" || typeof data.html !== "string") return;
        window.removeEventListener("message", init);
        const urls = (data.assets ?? []).map((blob) => URL.createObjectURL(blob));
        window.__AGEX_PARENT_ORIGIN = parentOrigin;
        document.open();
        document.write(data.html.replace(/agex-asset:(\d+):/g, (token, index) => urls[index] ?? token));
        document.close();
    }
    window.addEventListener("message", init);
    parent.postMessage({ type: "agex-host-ready", assets: 1 }, parentOrigin);
}

function appsSite(origin) {
    const document = `<!doctype html><meta charset="utf-8"><script>(${boot})(${JSON.stringify(origin)})</script>`;
    return new Map([
        [scope, ["text/html", document]],
        [scope + "install", ["text/html", `<!doctype html><script type="module">
            await navigator.serviceWorker.register("./worker.js");
            await navigator.serviceWorker.ready;
            parent.postMessage("installed", ${JSON.stringify(origin)});
        </script>`]],
        [scope + "worker.js", ["text/javascript", `
            self.onfetch = event => {
                if (event.request.url === self.registration.scope && event.request.mode === "navigate")
                    event.respondWith(new Response(${JSON.stringify(document)}, { headers: { "Content-Type": "text/html" } }));
            };
        `]],
    ]);
}

async function shellSite(entry, appsOrigin) {
    // Use the same worker and asset pipeline as Studio, minus the hooks
    // that write docs and extension downloads into dist.
    const { output } = await build({
        ...config, configFile: false, publicDir: false, logLevel: "error",
        plugins: config.plugins.filter((p) => !["entry-points", "extension-download"].includes(p.name)),
        define: { ...config.define, "import.meta.env.VITE_APPS_ORIGIN": JSON.stringify(appsOrigin) },
        build: { write: false, minify: false, rollupOptions: { input: resolve(entry) } },
    });
    const files = new Map();
    for (const item of output) {
        const mime = item.fileName.endsWith(".wasm") ? "application/wasm" :
            item.fileName.endsWith(".css") ? "text/css" : "text/javascript";
        files.set("/" + item.fileName, [mime, item.type === "chunk" ? item.code : item.source]);
    }
    const main = output.find((item) => item.isEntry).fileName;
    const styles = [...files.keys()].filter(path => path.endsWith(".css"))
        .map(path => `<link rel="stylesheet" href="${path}">`).join("");
    files.set("/", ["text/html", `<!doctype html><meta charset="utf-8">${styles}
        <link rel="icon" href="data:,"><iframe id="app"></iframe>
        <script>
        window.__shellReady = (async () => {
            if (!navigator.serviceWorker.controller) {
                const installed = Promise.withResolvers();
                const installer = document.createElement("iframe");
                installer.hidden = true;
                window.addEventListener("message", function onReady(event) {
                    if (event.origin !== "${appsOrigin}" || event.source !== installer.contentWindow || event.data !== "installed") return;
                    window.removeEventListener("message", onReady);
                    installer.remove();
                    installed.resolve();
                });
                installer.src = "${appsOrigin}${scope}install";
                document.body.appendChild(installer);
                await installed.promise;
                await navigator.serviceWorker.register("/worker.js");
                await navigator.serviceWorker.ready;
            }
            await import("/${main}");
        })();
        </script>`]);
    files.set("/worker.js", ["text/javascript", `
        const files = ${JSON.stringify([...files.keys()])};
        self.oninstall = event => event.waitUntil(caches.open("spoke-v1").then(cache => cache.addAll(files)));
        self.onfetch = event => {
            const url = new URL(event.request.url);
            if (url.origin === location.origin && files.includes(url.pathname)) {
                event.respondWith(caches.open("spoke-v1").then(cache => cache.match(event.request)));
            }
        };
    `]);
    return files;
}

// Optional production shell for the paired Spoke. Serve only build files
// from a fixed list on the same origin as the installed app's parent.
async function hubSite() {
    const dist = config.build.outDir;
    const files = new Map([
        ["/hub/", ["text/html", await readFile(`${dist}/hub/index.html`)]],
        ["/hub/worker.js", ["text/javascript", await readFile(`${dist}/hub/worker.js`)]],
        ["/favicon.svg", ["image/svg+xml", await readFile(`${dist}/favicon.svg`)]],
    ]);
    for (const name of await readdir(`${dist}/hub`)) {
        if (name.startsWith("device-db-worker-")) files.set("/hub/" + name, ["text/javascript", await readFile(`${dist}/hub/${name}`)]);
    }
    for (const name of await readdir(`${dist}/assets`)) {
        if (!/\.(js|css|wasm)$/.test(name)) continue;
        const mime = name.endsWith(".wasm") ? "application/wasm" :
            name.endsWith(".css") ? "text/css" : "text/javascript";
        files.set("/assets/" + name, [mime, await readFile(`${dist}/assets/${name}`)]);
    }
    return files;
}

export async function offlineFixture({ entry, hub = false }) {
    const servers = [];
    const launch = { headless: true, executablePath: process.env.CHROME, chromiumSandbox: hub };
    let browser;
    async function site() {
        const files = new Map();
        const server = createServer((request, response) => {
            const resource = files.get(request.url);
            if (!resource) return response.writeHead(404).end();
            response.writeHead(200, { "Content-Type": resource[0], "Cache-Control": "no-store" }).end(resource[1]);
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        servers.push(server);
        return { origin: `http://127.0.0.1:${server.address().port}`, serve: (site) => site.forEach((v, k) => files.set(k, v)) };
    }
    async function stopServing() {
        await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
    }
    async function close() {
        await browser?.close();
        await stopServing();
    }
    try {
        const studio = await site();
        const apps = await site();
        apps.serve(appsSite(studio.origin));
        studio.serve(await shellSite(entry, apps.origin));
        if (hub) studio.serve(await hubSite());
        browser = await chromium.launch(launch);
        const context = await browser.newContext();
        async function open(ctx = context) {
            const page = await ctx.newPage();
            page.setDefaultTimeout(15000);
            page.on("pageerror", e => console.warn(e));
            await page.goto(studio.origin);
            await page.waitForFunction(async () => {
                if (!window.__shellReady) return false;
                await window.__shellReady;
                return true;
            });
            return page;
        }
        const persistent = (dir, options = {}) => chromium.launchPersistentContext(dir, { ...launch, ...options });
        return { browser, context, origin: studio.origin, appsOrigin: apps.origin, open, persistent, stopServing, close };
    } catch (error) {
        await close();
        throw error;
    }
}
