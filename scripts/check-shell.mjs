// Studio's page, kept by its service worker, opens offline, and online
// is the one the site has now. Needs a build.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";

const dir = await mkdtemp(join(tmpdir(), "studio-hub-shell-"));
const launch = { executablePath: process.env.CHROME, chromiumSandbox: true };
let server, context;
try {
    server = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    const origin = "http://127.0.0.1:" + server.httpServer.address().port;
    const url = origin + "/";

    context = await chromium.launchPersistentContext(dir, launch);
    const warm = await context.newPage();
    await warm.goto(url, { waitUntil: "domcontentloaded" });
    await warm.waitForFunction(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        return registration?.active?.state === "activated";
    });
    assert.equal(await warm.evaluate(async () => (await navigator.serviceWorker.ready).scope), url);
    // Kept or not, the page is the site's own while there's a network.
    server.middlewares.stack.unshift({ route: "", handle: (request, response, next) =>
        request.url === "/" ? response.setHeader("Content-Type", "text/html").end("<title>Deployed since</title>") : next() });
    await warm.reload();
    assert.equal(await warm.title(), "Deployed since");
    await context.close();
    await server.close();
    server = undefined;

    context = await chromium.launchPersistentContext(dir, { ...launch, offline: true });
    const cold = await context.newPage();
    const navigation = await cold.goto(url);
    assert.ok(navigation.fromServiceWorker());
    await cold.waitForFunction(() => document.querySelector("#app").innerText.trim().length > 0);
    const { paths, misses } = await cold.evaluate(async () => {
        const key = (await caches.keys()).find(name => name.startsWith("agex-shell-"));
        const cache = await caches.open(key);
        const paths = (await cache.keys()).map(request => request.url.slice(location.origin.length));
        await cache.put("/favicon.svg", new Response("untrusted"));
        const misses = await Promise.allSettled([
            fetch("/gallery.json"), fetch("/?other"), fetch("/", { headers: { Authorization: "test" } }),
            fetch("/favicon.svg", { cache: "no-store" }),
        ]);
        return { paths, misses: misses.map(result => result.status) };
    });
    assert.ok(paths.includes("/") && paths.includes("/hub/") && paths.some(path => path.endsWith(".js")));
    assert.ok(paths.every(path => /^\/(|hub\/|favicon\.svg|assets\/[^/?]+\.(js|css|wasm))$/.test(path)));
    assert.deepEqual(misses, ["rejected", "rejected", "rejected", "rejected"]);
    console.log("The production page reopened offline and served only its static assets.");
} finally {
    await context?.close();
    await server?.close();
    await rm(dir, { recursive: true, force: true });
}
