// The setup the browser checks share: the built Studio, a Hub with a
// scripted model on this computer, and Chromium to look at it with.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { createChromiumRunner } from "../chromium/index.js";
import { openRuntime } from "../runtime.mjs";
import { openHubStore } from "../store.mjs";
import { listenHub } from "../transport/server.mjs";
import { noWorker } from "./scripted.mjs";

/** The browser to use: the one CHROME names, else Playwright's. */
export const chrome = process.env.CHROME || chromium.executablePath();

/** Serves the built Studio. */
export async function servedStudio() {
    const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    const address = /** @type {import("node:net").AddressInfo} */ (vite.httpServer.address());
    return { origin: "http://127.0.0.1:" + address.port, close: () => vite.close() };
}

/** Keeps a picture in the folder SHOT names, when it names one, in the light
 * theme with THEME=light.
 *  @param {import("playwright").Page} page @param {string} name */
export async function shot(page, name) {
    if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, name + ".png") });
}

/** @param {() => any} work @param {string} message */
export async function until(work, message) {
    for (let tries = 0; !await work(); tries++) {
        assert.ok(tries < 100, message);
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

/** In the page. @param {any} element a `details` */
const isOpen = element => element.open;

/** The "On Hub" list, which closes once the device has a session.
 *  @param {import("playwright").Page} page */
export async function openHubList(page) {
    const list = page.locator("details", { has: page.getByText(/^On Hub \(\d+\)$/) });
    if (await list.count() && !await list.evaluate(isOpen)) await list.locator("summary").click();
}

/** Shows the sessions of a place, by its name in the menu above them.
 *  @param {import("playwright").Page} page @param {string | RegExp} name */
export async function goTo(page, name) {
    await page.locator("nav").getByTitle("Where these sessions run").click();
    await page.getByRole("dialog", { name: "Where sessions run" }).getByRole("button", { name }).click();
}

/** Shows what sits beside the chat, which starts alone in a session with
 *  no app. @param {import("playwright").Page} page */
export async function showSide(page) {
    await page.getByLabel("Message", { exact: true }).waitFor();
    // Whether it has one is known once its copy is read.
    await page.waitForTimeout(300);
    const show = page.getByRole("button", { name: "Show the app, files and schedules" });
    if (await show.count()) await show.click();
}

/** @param {import("playwright").Page} page @param {string} title */
export async function download(page, title) {
    await openHubList(page);
    await page.getByRole("button", { name: "Download " + title, exact: true }).click();
}

/** Connects a page to a Hub: on the landing page the first time, then in Settings.
 *  @param {import("playwright").Page} page @param {string} url @param {string} token */
export async function connectTo(page, url, token) {
    const button = name => page.getByRole("button", { name, exact: true });
    const form = page.locator("details", { has: page.getByLabel("Hub URL") });
    if (!await form.count() && await button("Settings").count()) await button("Settings").click();
    if (!await form.evaluate(isOpen)) await form.locator("summary").click();
    await page.getByLabel("Hub URL").fill(url);
    await page.getByLabel("Token").fill(token);
    await button("Connect").click();
}

/**
 * Runs `check` against a Hub and the built Studio, and takes both down
 * after. It fails for an error on any page, and says what each page
 * showed when it fails.
 *
 * @param {{
 *   model: any,
 *   worker?: boolean,
 *   hub?: object,
 *   seed?: (store: any) => Promise<void>,
 *   serve?: (port: MessagePort, serve: (port: MessagePort) => () => void) => () => void,
 *   args?: string[],
 * }} options `worker` runs the agent's
 *   code for real, `hub` adds to what the runtime opens with, `seed` fills the
 *   store before it opens, `serve` sees each connection's port first, and
 *   `args` go to Chromium.
 * @param {(studio: {
 *   origin: string, token: string, storage: any, runtime: any,
 *   listen(): Promise<void>, hangUp(): Promise<void>,
 *   newPage(options?: { viewport?: object, allow?: string, before?: (context: import("playwright").BrowserContext) => any }): Promise<import("playwright").Page>,
 *   open(page: import("playwright").Page): Promise<void>,
 *   connect(page: import("playwright").Page): Promise<void>,
 * }) => Promise<void>} check
 */
export async function withStudio({ model, worker = false, hub = {}, seed, serve, args = [] }, check) {
    const resources = new AsyncDisposableStack();
    const pages = [];
    const errors = [];
    /** What the pages warned of, told when the check fails. */
    const warnings = [];
    try {
        const root = await mkdtemp(join(tmpdir(), "studio-check-"));
        resources.defer(() => rm(root, { recursive: true, force: true }));
        const site = await servedStudio();
        resources.defer(site.close);
        const storage = await openHubStore(join(root, "desk"), { init: true, name: "Desk" });
        resources.defer(() => storage.close());
        await seed?.(storage.store);
        const runner = worker ? createChromiumRunner({ executablePath: chrome }) : noWorker;
        if (worker) resources.defer(() => runner.close());
        const runtime = await openRuntime({ ...storage, model, runner, browser: { tools: () => [] }, ...hub });
        resources.defer(() => runtime.close());
        const token = crypto.randomUUID();
        let server = null;
        const listen = async () => {
            server = await listenHub({ origin: site.origin, token, serve: port => serve ? serve(port, runtime.serve) : runtime.serve(port) });
        };
        const hangUp = async () => {
            await server?.close();
            server = null;
        };
        await listen();
        resources.defer(hangUp);
        const browser = await chromium.launch({ chromiumSandbox: true, executablePath: chrome, args });
        resources.defer(() => browser.close());

        const connect = page => connectTo(page, server.url, token);
        await check({
            origin: site.origin, token, storage, runtime, listen, hangUp, connect,
            async newPage({ viewport = { width: 1200, height: 850 }, allow, before } = {}) {
                const context = await browser.newContext({ viewport, colorScheme: process.env.THEME === "light" ? "light" : "dark" });
                // Nothing here may reach the internet.
                await context.route(url => url.protocol === "https:" && url.origin !== allow, route => route.abort());
                await before?.(context);
                const page = await context.newPage();
                page.setDefaultTimeout(15000);
                page.on("pageerror", error => errors.push(error.message));
                page.on("console", line => {
                    if (process.env.VERBOSE) console.log("·", line.text());
                    else if (line.type() === "warning") warnings.push(line.text());
                });
                pages.push(page);
                return page;
            },
            async open(page) {
                await page.goto(site.origin + "/hub/", { waitUntil: "domcontentloaded" });
                await connect(page);
            },
        });
        assert.deepEqual(errors, []);
    } catch (error) {
        console.error(error); // first, since what follows can hang on the same cause
        for (const page of pages.filter(page => !page.isClosed())) {
            console.error("----\n" + (await page.locator("body").innerText({ timeout: 2000 }).catch(String)).slice(0, 900));
            for (const frame of page.frames().slice(1)) {
                console.error("in a frame:", (await frame.locator("body").innerText({ timeout: 2000 }).catch(String)).slice(0, 300));
            }
            await shot(page, "failed-" + pages.indexOf(page)).catch(() => {});
        }
        if (errors.length) console.error("page errors", errors);
        if (warnings.length) console.error("page warnings", warnings.slice(-20));
        throw error;
    } finally {
        await resources.disposeAsync();
    }
}
