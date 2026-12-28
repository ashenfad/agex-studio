// WorkerHandle for @agex-ts/world. Only the browser process is shared.
// A new context for each run keeps even storage and outstanding timers
// from crossing calls on the same (reused) kernel handle.
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { z } from "zod";
import { bundle } from "./esbuild.js";
import { compactForRecord, fitForModel, shrinking } from "./images.js";
import { speechToOpus } from "./opus.js";
import { ESM, createPackages } from "./packages.js";
import { openPdf } from "./pdf.js";

/** @typedef {import("playwright").Browser} Browser */
/** @typedef {import("./packages.js").Packages} Packages */
/** @typedef {import("@agex-ts/world").Host2Worker} Host2Worker */
/** @typedef {import("@agex-ts/world").Worker2Host} Worker2Host */
/** @typedef {Extract<Host2Worker, { type: "run" }>} Run */
/** A run in its page, once it has one.
 * @typedef {{ id: number, context?: import("playwright").BrowserContext, page?: import("playwright").Page }} Current */
/** @typedef {ReturnType<typeof createChromiumRunner>} Runner */

const entry = import.meta.resolve("@agex-ts/world/worker");
const origin = "https://run-ts.invalid";
const policy = {
    page: "default-src 'none'; worker-src 'self'",
    // The world constructs an AsyncFunction from the prepared TS body.
    worker: "default-src 'none'; script-src 'self' 'unsafe-eval' https://esm.sh; worker-src 'none'; connect-src 'none'",
};

// No real listener. Only the bootstrap document, the installed worker
// package's JS chunks and npm packages can be loaded, including from
// dynamic imports.
/** @param {import("playwright").Route} route @param {Packages} packages */
async function routeWorker(route, packages) {
    const url = route.request().url();
    if (url.startsWith(ESM + "/") && route.request().method() === "GET") {
        const file = await packages(url).catch(() => null);
        if (!file) return route.abort();
        const { status, contentType, body } = file;
        return route.fulfill({ status, contentType, body, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (url === origin + "/") {
        return route.fulfill({ contentType: "text/html", body: "<!doctype html>", headers: { "Content-Security-Policy": policy.page } });
    }
    const match = /^https:\/\/run-ts\.invalid\/(worker|chunk-[A-Za-z0-9_-]+)\.js$/.exec(url);
    if (!match) return route.abort();
    const file = new URL(match[1] + ".js", entry);
    const body = await readFile(file).catch(() => null);
    if (!body) return route.abort();
    return route.fulfill({ contentType: "text/javascript", body, headers: { "Content-Security-Policy": policy.worker } });
}

// Code can call postMessage itself. Accept only the world's protocol for
// the active run. The kernel checks methods, arguments and capabilities.
const id = z.number().int();
const str = z.string();
const error = z.object({ name: str, message: str, stack: str.optional(), code: str.optional() });
const ui = z.object({
    notes: z.array(str),
    entries: z.array(z.union([
        z.object({ name: str, pointer: str }),
        z.object({ name: str, ext: str, data: z.union([str, z.instanceof(Uint8Array)]) }),
    ])),
});
const envelope = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("call"), runId: id, callId: id,
        target: z.enum(["fs", "cache", "host", "resolve", "import"]),
        subject: str.optional(), method: str, args: z.array(z.unknown()),
    }),
    z.object({
        type: z.literal("output"), runId: id,
        part: z.discriminatedUnion("type", [
            z.object({ type: z.literal("text"), stream: z.enum(["stdout", "stderr"]), text: str }),
            z.object({ type: z.literal("image"), format: z.enum(["jpeg", "webp", "png"]), data: str }),
        ]),
    }),
    z.object({
        type: z.literal("done"), runId: id, value: str.nullable(), error: error.nullable(), ui: ui.optional(),
        response: z.object({ status: id, type: str, body: z.instanceof(Uint8Array) }).optional(),
    }),
]);

// This is the only script in the trusted page. Never evaluate a worker
// message or expose a Playwright object in the worker.
/** @param {Run} run */
function boot(run) {
    const worker = new Worker("/worker.js", { type: "module" });
    window.reply = (message) => worker.postMessage(message);
    worker.onerror = worker.onmessageerror = () => window.failWorker();
    worker.onmessage = ({ data }) => {
        if (data?.type !== "ready") return window.failWorker();
        worker.onmessage = ({ data }) => window.fromWorker(data);
        worker.postMessage(run);
    };
}

/** @param {Browser} browser @param {Packages} packages @returns {import("@agex-ts/world").WorkerHandle} */
function handle(browser, packages) {
    /** @type {Set<(message: Worker2Host) => void>} */
    const messages = new Set();
    /** @type {Set<(error: { message: string }) => void>} */
    const errors = new Set();
    let stopped = false;
    let ready = false;
    /** @type {Current | undefined} */
    let current;

    function dispose() {
        const prior = current;
        current = undefined;
        if (prior) void prior.context?.close().catch(() => {});
    }

    function terminate() {
        stopped = true;
        dispose();
    }

    /** @param {string} reason */
    function fail(reason) {
        if (stopped) return;
        terminate();
        for (const listener of errors) listener({ message: reason });
    }

    /** @param {Current} call @param {Run} run */
    async function start(call, run) {
        const context = await browser.newContext({ offline: true, serviceWorkers: "block", acceptDownloads: false });
        if (current !== call) return context.close();
        call.context = context;
        const lost = () => {
            if (current === call) fail("Chromium worker stopped");
        };
        context.on("close", lost);
        await context.route("**/*", (route) => routeWorker(route, packages).catch(() => {}));
        const page = await context.newPage();
        page.on("crash", lost);
        page.on("close", lost);
        page.on("pageerror", lost);
        await page.exposeFunction("failWorker", lost);
        await page.exposeFunction("fromWorker", (/** @type {unknown} */ data) => {
            if (current !== call) return;
            const parsed = envelope.safeParse(data);
            if (!parsed.success || parsed.data.runId !== call.id) return fail("invalid Chromium worker message");
            const message = /** @type {Exclude<Worker2Host, { type: "ready" }>} */ (parsed.data);
            if (message.type === "call" && message.target === "host" &&
                !run.hostObjects.some(({ name, methods }) => name === message.subject && methods.includes(message.method))) {
                return fail("undeclared host capability");
            }
            if (message.type === "done") dispose();
            for (const listener of messages) listener(message);
        });
        await page.goto(origin);
        call.page = page;
        await page.evaluate(boot, run);
    }

    return {
        addMessageListener(callback) {
            messages.add(callback);
            // The transport is ready. Each real worker's ready message
            // gates delivery of its run inside boot().
            if (!ready) {
                ready = true;
                queueMicrotask(() => {
                    if (!stopped) callback({ type: "ready" });
                });
            }
            return () => messages.delete(callback);
        },
        addErrorListener(callback) {
            errors.add(callback);
            return () => errors.delete(callback);
        },
        postMessage(message) {
            if (stopped) return;
            if (message.type === "run") {
                if (current) throw new Error("Chromium worker is busy");
                /** @type {Current} */
                const call = { id: message.runId };
                current = call;
                start(call, message).catch(() => {
                    if (current === call) fail("Chromium worker launch failed");
                });
            } else if (message.type === "reply" && current?.id === message.runId) {
                const call = current;
                call.page.evaluate((reply) => window.reply(reply), message).catch(() => {
                    if (current === call) fail("Chromium worker reply failed");
                });
            }
        },
        terminate,
    };
}

/** `packages` is for tests. @param {{ executablePath?: string, packages?: Packages }} [options] */
export function createChromiumRunner({ executablePath, packages = createPackages() } = {}) {
    /** @type {Promise<Browser> | undefined} */
    let opening;
    let closed = false;

    async function launched() {
        if (closed) throw new Error("Chromium runner closed");
        opening ??= chromium.launch({ executablePath, chromiumSandbox: true, headless: true, env: {} }).then((browser) => {
            browser.once("disconnected", () => { opening = undefined; });
            return browser;
        }, (error) => {
            opening = undefined;
            throw error;
        });
        const browser = await opening;
        if (closed) throw new Error("Chromium runner closed");
        return browser;
    }

    /** @type {import("@agex-ts/world").WorkerHandleFactory} */
    async function factory(url, target) {
        if (target !== "browser" || String(url) !== entry) throw new Error("expected the world browser worker");
        return handle(await launched(), packages);
    }

    return {
        worker: { target: /** @type {const} */ ("browser"), url: entry, factory },
        /** For `pdfHost`. @param {Uint8Array} data */
        openPdf: async (data) => openPdf(await launched(), packages, data),
        /** For `mediaHost`. @type {typeof import("../../src/lib/ogg-opus.js").speechToOpus} */
        opus: async (pcm, rate, channels) => speechToOpus(await launched(), pcm, rate, channels),
        /** For `createRegistry`. @param {import("./images.js").Img} image */
        fitImage: (image) => fitForModel(launched, image),
        /** For the session's record. @param {import("./images.js").Img} image */
        compactImage: (image) => compactForRecord(launched, image),
        /** For `publishSessions`. @type {<T>(run: Parameters<typeof shrinking<T>>[1]) => Promise<T>} */
        shrinking: (run) => shrinking(launched, run),
        /** For `esbuildCommand`. @type {typeof import("../../src/lib/esbuild-bridge.js").runEsbuild} */
        bundle: async (args) => bundle(await launched(), packages, args),
        async close() {
            closed = true;
            const browser = await opening;
            await browser?.close();
        },
    };
}
