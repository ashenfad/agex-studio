// `test_app`: local Studio's own test, on a page of the Hub's browser.
// The app runs at the apps origin in a frame of it, as in a preview, on
// the public internet through the browser's proxy. What it asks of
// Studio (its database, the cache, an agent) comes here, and is answered
// only for the page itself: the app's frame can call `hubCall` too.
import { NO_HUB_KEYS } from "../../src/lib/app-fetch.js";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { hasApp, readApp } from "../../src/lib/app-files.js";
import { withCaptures } from "../../src/lib/test-app-captures.js";
import { listOf, notLive, testAppSpec } from "../../src/lib/test-app-spec.js";
import { Ahead, Pages } from "./ahead.mjs";
import { heldClock, pausePage } from "./pause.mjs";

// The apps page takes an app only from a Studio it knows. Nothing here
// reaches the real one: the page is served from this file.
const STUDIO = "https://agex.studio";
const PAGE = STUDIO + "/hub-test/";
const CALL_MS = 5 * 60_000;
const BUILD_MS = 2 * 60_000;
const ACTIONS_MAX = 200;

/** @typedef {import("playwright").BrowserContext} BrowserContext */
/** @typedef {import("@agex-ts/world").Workspace} Workspace */
/**
 * What an app under test may reach: a copy of its database, its agent
 * calls and its session's variables. `live` acts on the preview the person
 * has open instead, in a turn they started (`attended`). `data` says where the
 * database stands, and `running` whether the agent is at work: only then is a
 * page set up ahead for its next test.
 *
 * @typedef {{
 *   database(options: { empty: boolean }): Promise<import("../apps/databases.mjs").TestDatabase>,
 *   task(call: any, options: { signal: AbortSignal }): Promise<unknown>,
 *   model(call: any, options: { signal: AbortSignal, onEvent: (event: unknown) => void }): Promise<unknown>,
 *   variables(): Record<string, string> | Promise<Record<string, string>>,
 *   data?(): Promise<unknown>,
 *   running?(): boolean,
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
    const run = promisify(execFile);
    // The page's own settings, which say where apps run (`apps-origin.js`).
    const { PATH, HOME, VITE_APPS_ORIGIN, VITE_TEST_APPS_ORIGIN } = process.env;
    try {
        const { stdout } = await run(process.execPath, [fileURLToPath(new URL("page-build.mjs", import.meta.url))], {
            env: { PATH, HOME, VITE_APPS_ORIGIN, VITE_TEST_APPS_ORIGIN }, maxBuffer: 100_000_000, timeout: BUILD_MS,
        });
        return stdout;
    } catch (error) {
        console.warn("Hub: test_app's page wasn't built:", error.message);
        throw new Error("the Hub couldn't build the page tests run on: try again");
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

/** In the app's frame: tell the Hub what draws its WebGL, once, and of
 *  each canvas drawn on in 3D. */
function watchWebGL() {
    let told = false;
    const seen = new WeakSet();
    for (const { prototype } of [HTMLCanvasElement, OffscreenCanvas]) {
        const { getContext } = /** @type {any} */ (prototype);
        /** @type {any} */ (prototype).getContext = function (/** @type {unknown[]} */ ...args) {
            const made = getContext.apply(this, args);
            if (made && /webgl|webgpu/.test(String(args[0])) && !seen.has(made)) {
                seen.add(made);
                void /** @type {any} */ (window).hubCall?.({ kind: "canvas", args: [this.width, this.height] });
            }
            if (made && !told && String(args[0]).includes("webgl")) {
                told = true;
                const info = made.getExtension("WEBGL_debug_renderer_info");
                if (info) void /** @type {any} */ (window).hubCall?.({ kind: "webgl", args: made.getParameter(info.UNMASKED_RENDERER_WEBGL) });
            }
            return made;
        };
    }
}

/** In the app's frame: tell the Hub of a shared worker. */
function watchShared() {
    window.SharedWorker = class extends SharedWorker {
        /** @param {ConstructorParameters<typeof SharedWorker>} args */
        constructor(...args) {
            void /** @type {any} */ (window).hubCall?.({ kind: "shared" });
            super(...args);
        }
    };
}

/** @param {string} renderer as WebGL names it */
const drawnBy = (renderer) => `WebGL was drawn by ${renderer}` + (/swiftshader|llvmpipe|software/i.test(renderer)
    ? ": in software, so how fast it ran says nothing of a device with a graphics chip" : "");

/** Requests that only read. Any other may change something out there. */
const READS = ["GET", "HEAD", "OPTIONS"];
const SOCKET = "opens a WebSocket";
/** How long a page that's closing has to finish being paused. */
const PAUSE_MS = 2000;

/** @returns {import("@agex-ts/world").ToolOutput} */
const failed = (/** @type {string} */ text) => ({ text, images: [], isError: true });

/** What the memory log says of a test (`../memory.mjs`).
 * @typedef {{ ahead: boolean, used: boolean, session?: string, canvases: number, largest: string }} About */
/** @typedef {(about: About) => Promise<BrowserContext>} NewContext */

/**
 * One test on a page of its own: it loads the app, runs the setup, and waits
 * there for the call's actions. One started `ahead` is paused meanwhile, and
 * ends rather than do more than read before a call has it.
 *
 * @typedef {ReturnType<typeof startTest>} Test
 * @param {{ newContext: NewContext, serveApps?: (context: BrowserContext) => Promise<void>, ws: Workspace, reach: Partial<Reach>, ahead?: boolean }} host
 * @param {Record<string, unknown>} args the call's, but for its actions
 * @param {import("./ahead.mjs").Given} given
 */
function startTest({ newContext, serveApps, ws, reach, ahead = false }, args, { app, variables }) {
    const began = performance.now();
    const ended = new AbortController();
    /** @type {PromiseWithResolvers<unknown[]>} */
    const actions = Promise.withResolvers();
    /** Whether the page is set up, once that's known. @type {PromiseWithResolvers<boolean>} */
    const settled = Promise.withResolvers();
    /** @type {Map<number, AbortController>} */
    const running = new Map();
    /** @type {ReturnType<Reach["database"]> | undefined} */
    let copy;
    /** @type {Promise<BrowserContext> | undefined} */
    let context;
    /** What lets it go on. @type {Promise<(() => Promise<void>) | undefined> | undefined} */
    let paused;
    let renderer = "";
    /** @type {About} */
    const about = { ahead, used: false, canvases: 0, largest: "" };
    let area = 0;
    const test = {
        settled: settled.promise,
        /** How long the page took to be set up. @type {number | null} */
        took: null,
        /** What its setup did that shouldn't be done unasked. */
        acted: "",
        /** Whether it read the session's cache. */
        cached: false,
        /** Where the database stood when it was copied. @type {Promise<unknown> | undefined} */
        data: undefined,
        get closed() { return ended.signal.aborted; },
        run, close,
    };
    /** The app does more than read. Whether that's refused, as no call has
     *  asked for it yet. @param {string} what */
    const refused = (what) => {
        if (ahead || test.took === null) test.acted ||= what;
        if (ahead) void close();
        return ahead;
    };
    const asksAgent = () => {
        if (refused("asks the app's agent")) throw new Error("Not before the test is asked for");
    };

    /** By kind, each taking what the page sent, which it checks.
     *  @type {Record<string, (args: any, options: { signal: AbortSignal, onEvent: (event: unknown) => void }) => unknown>} */
    const answers = {
        actions: () => {
            test.took = performance.now() - began;
            // The page waits on this answer alone.
            if (ahead) paused = pages.then(pausePage).catch(() => undefined);
            settled.resolve(true);
            return actions.promise;
        },
        db: async ({ op, args: given }) => {
            if (!["query", "transaction", "call"].includes(op)) throw new Error("Unknown database call");
            if (!copy) {
                const empty = args.fresh === true;
                if (!empty) await (test.data ??= Promise.resolve(reach.data?.()));
                copy ??= reach.database({ empty });
            }
            return (await copy)[/** @type {"query"} one of the three */ (op)](.../** @type {[any]} */ (given));
        },
        cache: (key) => {
            test.cached = true;
            return ws.cache.get(String(key));
        },
        task: (spec, options) => { asksAgent(); return reach.task(spec, options); },
        model: (spec, options) => { asksAgent(); return reach.model(spec, options); },
        fetch: () => Promise.reject(new Error(NO_HUB_KEYS)),
    };

    /** Its page, with nothing in it yet. */
    async function make() {
        context = newContext(about);
        const its = await context;
        ended.signal.throwIfAborted();
        await serve(its);
        await serveApps?.(its);
        const page = await its.newPage();
        // After the others, so it's asked first.
        await its.route("**/*", (route) => {
            const method = route.request().method();
            return !READS.includes(method) && refused(`sends a ${method} request`) ? route.abort() : route.fallback();
        });
        if (ahead) await its.routeWebSocket(/.*/, (socket) => { if (!refused(SOCKET)) socket.connectToServer(); });
        // A worker's can't be refused, only seen as it opens.
        page.on("websocket", () => void refused(SOCKET));
        // Room for the largest preset, so all of it is in view.
        await page.setViewportSize({ width: 1440, height: 1100 });
        await page.exposeBinding("hubCall", async ({ frame }, /** @type {any} */ { id, kind, args: given } = {}) => {
            // The app's own frame says this. It's only for the agent to read.
            if (kind === "webgl") return void (renderer = String(given).slice(0, 200));
            if (kind === "canvas") {
                about.canvases++;
                const [width, height] = [given?.[0], given?.[1]].map(Number);
                if (width * height > area) [area, about.largest] = [width * height, `${width}×${height}`];
                return;
            }
            // What it does can't be seen.
            if (kind === "shared") return void refused("starts a shared worker");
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
                const value = await answers[kind](given, { signal: AbortSignal.any([ended.signal, cancel.signal]), onEvent });
                await told;
                return { value };
            } catch (error) {
                return { error: plain(error) };
            } finally {
                running.delete(id);
            }
        });
        await its.addInitScript(watchWebGL);
        await its.addInitScript(watchShared);
        if (ahead) await its.addInitScript(heldClock);
        return page;
    }
    const made = make();
    const pages = made.then(async (page) => {
        ended.signal.throwIfAborted();
        await page.goto(PAGE, { waitUntil: "load" });
        return page;
    });
    const result = pages.then((page) => page.evaluate((call) => window.testApp(call), { args, app, variables }));
    // Ended before it asked for its actions, so it never will.
    result.then(() => settled.resolve(false), () => settled.resolve(false));

    /** The rest of the test, and what came of all of it. @param {unknown[]} steps @param {AbortSignal} [signal] */
    async function run(steps, signal) {
        const asked = performance.now();
        ahead = false;
        about.used = true;
        const timeout = AbortSignal.timeout(CALL_MS);
        const stop = AbortSignal.any([timeout, ...(signal ? [signal] : [])]);
        const halt = () => void close();
        stop.addEventListener("abort", halt, { once: true });
        if (stop.aborted) halt();
        try {
            await (await paused)?.();
            actions.resolve(steps);
            /** @type {import("@agex-ts/world").ToolOutput} */
            const out = await result;
            const lines = [out.text];
            if (listOf(args.setup).length && test.took !== null) {
                const before = Math.min(test.took, asked - began);
                lines.push(`setup took ${seconds(test.took)}${before >= 100 ? `, ${seconds(before)} of it before this call` : ""}`);
            }
            if (renderer) lines.push(drawnBy(renderer));
            return { ...out, text: lines.join("\n") };
        } catch (error) {
            signal?.throwIfAborted();
            if (timeout.aborted) return failed(`the test took over ${CALL_MS / 60_000} minutes and was stopped`);
            return failed(`the test couldn't run: ${String(error?.message ?? error).slice(0, 500)}`);
        } finally {
            stop.removeEventListener("abort", halt);
            await close();
        }
    }

    /** @type {Promise<void> | undefined} */
    let closing;
    function close() {
        return closing ??= (async () => {
            ended.abort(new Error("The test ended"));
            // Closed while a page is being made or paused, Playwright can
            // throw where nothing catches it, or never answer.
            await made.catch(() => {});
            await Promise.race([paused, new Promise((resolve) => setTimeout(resolve, PAUSE_MS).unref())]);
            await context?.then((its) => its.close()).catch(() => {});
            await copy?.then((db) => db.close()).catch((error) => console.warn("Hub: deleting a test's database failed", error));
        })();
    }
    // No setup runs for longer than a call may.
    if (ahead) {
        const late = setTimeout(() => { if (test.took === null) void close(); }, CALL_MS);
        late.unref();
        void settled.promise.then(() => clearTimeout(late));
    }
    return test;
}

const seconds = (/** @type {number} */ ms) => `${(ms / 1000).toFixed(1)}s`;

/**
 * @param {{ newContext: NewContext, ws: Workspace, reach?: Partial<Reach>, serveApps?: (context: BrowserContext) => Promise<void>, pages?: Pages, lookMs?: number }} options
 * @returns {import("@agex-ts/world").Tool}
 */
export function testAppTool({ newContext, ws, reach = {}, serveApps, pages = new Pages(), lookMs }) {
    const host = { newContext, serveApps, ws, reach };
    // The head first: a change made while the rest is read is then seen later.
    const read = async () => ({ head: ws.head, app: await readApp(ws), variables: await reach.variables?.() ?? {} });
    const ahead = new Ahead({
        start: (wanted, given) => startTest({ ...host, ahead: true }, wanted, given),
        read, running: () => reach.running?.() ?? false, head: () => ws.head, data: async () => reach.data?.(),
    }, pages, { lookMs });
    return {
        ...testAppSpec({ hub: true }),
        async call(args, { signal } = {}) {
            signal?.throwIfAborted();
            for (const name of ["actions", "setup"]) {
                const steps = args[name];
                if ((steps !== undefined || name === "actions") && (!Array.isArray(steps) || steps.length > ACTIONS_MAX)) return failed(`${name}: a list of up to ${ACTIONS_MAX}`);
            }
            return withCaptures(ws, args, () => run(args, signal), signal);
        },
    };

    /** @param {Record<string, unknown>} args @param {AbortSignal} [signal] */
    async function run(args, signal) {
        const actions = listOf(args.actions);
        if (args.live) {
            if (!reach.live) return failed("live acts on the preview of the session that asked you, not on your app: test without live");
            if (!reach.attended?.()) return failed("live: the person didn't start this turn, and may be using the app: test without live");
            const refused = notLive(args);
            return refused ? failed(refused) : reach.live(actions, { signal });
        }
        const given = await read();
        if (!hasApp(given.app)) return failed("there is no app yet: write /workspace/app/index.html (or app/main.js) first");
        const { setup, viewport, fresh, standIns } = args;
        const wanted = { setup, viewport, fresh, standIns };
        const test = await ahead.take(wanted, given) ?? startTest(host, wanted, given);
        const out = await test.run(actions, signal);
        if (!listOf(setup).length || test.took === null) return out;
        if (test.acted) return { ...out, text: `${out.text}\nThe next test's page isn't set up ahead, since getting there ${test.acted}` };
        ahead.prepare(wanted, given);
        return out;
    }
}
