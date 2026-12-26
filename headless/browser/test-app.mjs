// `test_app`: local Studio's own test, on a page of the Hub's browser.
// The app runs at the apps origin in a frame of it, as in a preview, on
// the public internet through the browser's proxy. What it asks of
// Studio (its database, the cache, an agent) comes here, and is answered
// only for the page itself: the app's frame can call `hubCall` too.
import { NO_HUB_KEYS } from "../../src/lib/app-fetch.js";
import { build } from "vite";
import { fileURLToPath } from "node:url";
import { dataModule, ecosystemPackages } from "../../scripts/ecosystem.mjs";
import { hasApp, readApp } from "../../src/lib/app-files.js";
import { NO_STAND_INS, testAppSpec } from "../../src/lib/test-app-spec.js";

// The apps page takes an app only from a Studio it knows. Nothing here
// reaches the real one: the page is served from this file.
const STUDIO = "https://agex.studio";
const PAGE = STUDIO + "/hub-test/";
const CALL_MS = 5 * 60_000;
const ACTIONS_MAX = 200;

/** @typedef {import("playwright").BrowserContext} BrowserContext */
/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/**
 * What an app under test may reach: a copy of its database, its agent
 * calls and its session's variables. `live` acts on the preview the person
 * has open instead, in a turn they started (`attended`).
 *
 * @typedef {{
 *   database(options: { empty: boolean }): Promise<import("../apps/databases.mjs").TestDatabase>,
 *   task(call: any, options: { signal: AbortSignal }): Promise<unknown>,
 *   model(call: any, options: { signal: AbortSignal, onEvent: (event: unknown) => void }): Promise<unknown>,
 *   variables(): Record<string, string> | Promise<Record<string, string>>,
 *   live?(actions: unknown[], options: { signal?: AbortSignal }): Promise<import("@agex-ts/world").ToolOutput>,
 *   attended?(): boolean,
 * }} Reach
 */

/** @type {Promise<string> | undefined} */
let bundle;

/** The page's script, built once from the source local Studio is. */
function pageScript() {
    bundle ??= buildPage();
    bundle.catch(() => { bundle = undefined; });
    return bundle;
}

async function buildPage() {
    // Vite sets this for its whole process, which here is the Hub's.
    const { NODE_ENV } = process.env;
    const built = build({
        configFile: false, envDir: false, logLevel: "error",
        root: fileURLToPath(new URL("../..", import.meta.url)),
        plugins: [dataModule("virtual:ecosystem-packages", ecosystemPackages)],
        build: {
            write: false, target: "esnext", modulePreload: false,
            rollupOptions: {
                input: fileURLToPath(new URL("../../src/lib/hub/test-page.js", import.meta.url)),
                output: { format: "es", entryFileNames: "page.js", inlineDynamicImports: true },
            },
        },
    });
    try {
        // One output, which isn't watched.
        const { output } = /** @type {import("vite").Rollup.RollupOutput} */ (await built);
        return /** @type {import("vite").Rollup.OutputChunk} */ (output.find(({ fileName }) => fileName === "page.js")).code;
    } finally {
        if (NODE_ENV === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = NODE_ENV;
    }
}

/** An error as the page rebuilds it: a model's says whether to try
 *  again, and a transaction's which statement failed. @param {any} error */
function plain(error) {
    const { name = "Error", message = String(error), index, transient, description } = error ?? {};
    return { name: String(name), message: String(message), index, transient, description };
}

/** @param {BrowserContext} context */
async function serve(context) {
    const script = await pageScript();
    await context.route(STUDIO + "/**", (route) => {
        const url = route.request().url();
        if (url === PAGE) return route.fulfill({ contentType: "text/html", body: '<!doctype html><body><script type="module" src="page.js"></script>' });
        if (url === PAGE + "page.js") return route.fulfill({ contentType: "text/javascript", body: script });
        return route.abort();
    });
}

/** In the app's frame: tell the Hub what draws its WebGL, once. */
function watchWebGL() {
    let told = false;
    for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
        const { getContext } = /** @type {any} */ (prototype);
        /** @type {any} */ (prototype).getContext = function (/** @type {unknown[]} */ ...args) {
            const made = getContext.apply(this, args);
            if (made && !told && String(args[0]).includes("webgl")) {
                told = true;
                const info = made.getExtension("WEBGL_debug_renderer_info");
                if (info) void /** @type {any} */ (window).hubCall?.({ kind: "webgl", args: made.getParameter(info.UNMASKED_RENDERER_WEBGL) });
            }
            return made;
        };
    }
}

/** @param {string} renderer as WebGL names it */
const drawnBy = (renderer) => `WebGL was drawn by ${renderer}` + (/swiftshader|llvmpipe|software/i.test(renderer)
    ? ": in software, so how fast it ran says nothing of a device with a graphics chip" : "");

/**
 * @param {{ newContext: () => Promise<BrowserContext>, ws: Workspace, reach?: Partial<Reach>, serveApps?: (context: BrowserContext) => Promise<void> }} options
 * @returns {import("@agex-ts/world").Tool}
 */
export function testAppTool({ newContext, ws, reach = {}, serveApps }) {
    return {
        ...testAppSpec({ hub: true }),
        async call(args, { signal } = {}) {
            signal?.throwIfAborted();
            const failed = (/** @type {string} */ text) => ({ text, images: [], isError: true });
            if (!Array.isArray(args.actions) || args.actions.length > ACTIONS_MAX) return failed(`actions: a list of up to ${ACTIONS_MAX}`);
            if (args.live) {
                if (!reach.live) return failed("live acts on the preview of the session that asked you, not on your app: test without live");
                if (!reach.attended?.()) return failed("live: the person didn't start this turn, and may be using the app: test without live");
                if (Array.isArray(args.standIns) && args.standIns.length) return failed(NO_STAND_INS);
                return reach.live(args.actions, { signal });
            }
            const app = await readApp(ws);
            if (!hasApp(app)) return failed("there is no app yet: write /workspace/app/index.html (or app/main.js) first");
            const variables = await reach.variables?.() ?? {};

            const ended = new AbortController();
            const timeout = AbortSignal.timeout(CALL_MS);
            const stop = AbortSignal.any([ended.signal, timeout, ...(signal ? [signal] : [])]);
            /** @type {Map<number, AbortController>} */
            const running = new Map();
            /** @type {ReturnType<Reach["database"]> | undefined} */
            let copy;
            /** By kind, each taking what the page sent, which it checks.
             *  @type {Record<string, (args: any, options: { signal: AbortSignal, onEvent: (event: unknown) => void }) => unknown>} */
            const answers = {
                db: async ({ op, args: given }) => {
                    if (!["query", "transaction", "call"].includes(op)) throw new Error("Unknown database call");
                    copy ??= reach.database({ empty: args.fresh === true });
                    return (await copy)[/** @type {"query"} one of the three */ (op)](.../** @type {[any]} */ (given));
                },
                cache: (key) => ws.cache.get(String(key)),
                task: (spec, options) => reach.task(spec, options),
                model: (spec, options) => reach.model(spec, options),
                fetch: () => Promise.reject(new Error(NO_HUB_KEYS)),
            };
            const context = await newContext();
            let renderer = "";
            const halt = () => void context.close().catch(() => {});
            stop.addEventListener("abort", halt, { once: true });
            try {
                stop.throwIfAborted();
                await serve(context);
                await serveApps?.(context);
                const page = await context.newPage();
                // Room for the largest preset, so all of it is in view.
                await page.setViewportSize({ width: 1440, height: 1100 });
                await page.exposeBinding("hubCall", async ({ frame }, /** @type {any} */ { id, kind, args: given } = {}) => {
                    // The app's own frame says this. It's only for the agent to read.
                    if (kind === "webgl") return void (renderer = String(given).slice(0, 200));
                    if (frame !== page.mainFrame() || frame.url() !== PAGE) return { error: { name: "Error", message: "Refused" } };
                    if (kind === "cancel") return void running.get(id)?.abort();
                    if (!Object.hasOwn(answers, kind)) return { error: { name: "Error", message: "Unknown call" } };
                    const cancel = new AbortController();
                    running.set(id, cancel);
                    try {
                        // In order: each is on its way before the next, and before the answer.
                        /** @type {Promise<unknown>} */
                        let told = Promise.resolve();
                        const onEvent = (/** @type {unknown} */ event) => {
                            told = told.then(() => page.evaluate(([id, event]) => window.hubEvent(id, event), /** @type {[number, unknown]} */ ([id, event])));
                            told.catch(() => {});
                        };
                        const value = await answers[kind](given, { signal: AbortSignal.any([stop, cancel.signal]), onEvent });
                        await told;
                        return { value };
                    } catch (error) {
                        return { error: plain(error) };
                    } finally {
                        running.delete(id);
                    }
                });
                await context.addInitScript(watchWebGL);
                await page.goto(PAGE, { waitUntil: "load" });
                const result = await page.evaluate((call) => window.testApp(call), { args, app, variables });
                return renderer ? { ...result, text: `${result.text}\n${drawnBy(renderer)}` } : result;
            } catch (error) {
                signal?.throwIfAborted();
                if (timeout.aborted) return failed(`the test took over ${CALL_MS / 60_000} minutes and was stopped`);
                return failed(`the test couldn't run: ${String(error?.message ?? error).slice(0, 500)}`);
            } finally {
                stop.removeEventListener("abort", halt);
                ended.abort(new Error("The test ended"));
                await context.close().catch(() => {});
                await copy?.then((db) => db.close()).catch((error) => console.warn("Hub: deleting a test's database failed", error));
            }
        },
    };
}
