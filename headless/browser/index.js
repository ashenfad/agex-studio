// Node-only Hub tools: `browser`, in the Hub's own browser
// (`own-browser.js`), and `test_app`, in a Chromium apart from it that
// keeps nothing. No Playwright binding or Hub credential is available
// inside a rendered document.
import { chromium } from "playwright";
import { browserSteps } from "../../src/lib/browser-steps.js";
import { Browser } from "../../src/lib/browser-tabs.js";
import { gridRenderer } from "../chromium/images.js";
import { BrowserPool } from "../browser-pool.mjs";
import { OwnBrowser } from "./own-browser.js";
import { openProxy } from "./proxy.js";
import { SessionTabs } from "./tabs.js";
import { Pages } from "./ahead.mjs";
import { testAppTool } from "./test-app.mjs";
import { BrowserViews } from "./views.js";

/** Who a tab's agent asks. @typedef {import("../approvals.mjs").SiteApprovals} SiteApprovals */
/** @typedef {ReturnType<typeof createManagedBrowser>} ManagedBrowser */

/**
 * The `browser` tool, local Studio's own, in these tabs. A step that
 * commits (book, pay, send) waits for the owner's yes from `asks`, or is
 * refused without anyone to ask.
 *
 * @param {string} name @param {SessionTabs} tabs @param {Pick<SiteApprovals, "confirm" | "handoff" | "heard"> | undefined} asks
 * @param {BrowserViews} views
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {ReturnType<typeof gridRenderer>} tile
 * @returns {import("@agex-ts/world").Tool}
 */
function browsing(name, tabs, asks, views, ws, tile) {
    const reads = new Map();
    const session = { name, ws, delegate: !asks };
    /** @param {AbortSignal} [signal] */
    const steps = (signal) => browserSteps(session, {
        browser: new Browser(tabs.port(signal)), reads, hub: true, tile,
        // A regular step waits for a taken tab. A recording never resumes.
        frames: new Browser(tabs.port(signal, false)),
        watch: (tab, interrupt) => views.recording(tab, interrupt),
        asks: {
            confirm: (_, question, stop) => tabs.keep(question.tab, () => asks.confirm(name, question, stop)),
            handoff: (_, question, stop) => tabs.keep(question.tab, () => views.asking(question.tab, () => asks.handoff(name, question, stop), () => asks.heard(name))),
        },
    });
    return {
        ...steps(),
        async call(args, { signal } = {}) {
            signal?.throwIfAborted();
            const result = await steps(signal).call(args, { signal });
            signal?.throwIfAborted();
            return result;
        },
    };
}

/** `directory` is the Hub's, where its browser's profile is kept, and
 * `window` whether that has a window for a person to sign in to sites in.
 * `dial`, `resolve`, `args`, `source`, `idle`, `away`, `lookMs` and `serveApps` are for tests.
 * @param {{
 *   log?: Pick<import("../memory.mjs").MemoryLog, "write">,
 *   away?: number,
 *   lookMs?: number,
 *   serveApps?: Parameters<typeof testAppTool>[0]["serveApps"],
 * } & ConstructorParameters<typeof OwnBrowser>[0] & ConstructorParameters<typeof SessionTabs>[3]} [options] */
export function createManagedBrowser({ directory, window, executablePath, adRules, dial, args = [], source, serveApps, away, lookMs, log, ...options } = {}) {
    const own = new OwnBrowser({ directory, window, executablePath, adRules, dial, args, source });
    /** Whose each agent's tabs are, by their key in the browser. @type {Map<string, string>} */
    const names = new Map();
    /** Each session's own tabs, a delegate's aside. @type {Map<string, SessionTabs>} */
    const sessions = new Map();
    const views = new BrowserViews(own, { sessions, nameOf: (key) => names.get(key), away });
    const pages = new Pages();
    /** @type {Awaited<ReturnType<typeof openProxy>> | undefined} */
    let proxy;
    const tests = new BrowserPool("tests", async () => {
        proxy ??= await openProxy(dial);
        return chromium.launch({
            executablePath, chromiumSandbox: true, env: { PATH: process.env.PATH },
            // Loopback too, which Chromium would otherwise reach directly.
            proxy: { server: proxy.url, bypass: "<-loopback>" },
            // No popups: one closed as it opens has already asked for
            // its page. Chrome blocks them unless told not to, and
            // the headless shell when told to.
            ignoreDefaultArgs: ["--disable-popup-blocking"],
            args: [
                "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--disable-quic",
                "--block-new-web-contents",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                // The headless shell draws WebGL in software unless told.
                ...(process.platform === "darwin" ? ["--use-angle=metal"] : []), ...args,
            ],
        });
    }, { log, each: true });
    /** @param {import("./test-app.mjs").About} about */
    async function newContext(about) {
        const context = await tests.newContext({ serviceWorkers: "block", acceptDownloads: false }, about);
        context.setDefaultTimeout(5000);
        // Only the single tab opened by the host belongs to this context.
        context.once("page", () => {
            context.on("page", (popup) => void popup.close().catch(() => {}));
        });
        return context;
    }
    return {
        /** `reach` is what an app under test may call (`test-app.mjs`), and
         *  `asks` asks the session's owner (`../approvals.mjs`). `tabs`
         *  keeps the session's, for its code (`browserOf` in `tabs.js`).
         *  @param {{
         *    ws: import("@agex-ts/world").Workspace, allowedSites?: () => string[],
         *    reach?: import("./test-app.mjs").Reach, asks?: SiteApprovals, tabs?: import("./tabs.js").Tabs,
         *  }} session */
        tools({ ws, allowedSites = () => [], reach, asks, tabs }) {
            const name = ws?.session ?? "";
            const mine = new SessionTabs(name, own, allowedSites, { ...options, free: (tab, signal) => views.free(tab, signal) });
            names.set(mine.key, name);
            if (asks) sessions.set(name, mine);
            tabs?.set(name, mine);
            return [testAppTool({ newContext: (about) => newContext(Object.assign(about, { session: name })), ws, reach, serveApps, pages, lookMs }), browsing(name, mine, asks, views, ws, gridRenderer(async () => tests))];
        },
        /** The owner's view of the browser, from a device.
         *  @param {MessagePort} port @param {string} device */
        view: (port, device) => { views.open(port, device); },
        /** The tests' browsers, by pid. */
        pids: tests.pids,
        async close() {
            views.close();
            await Promise.all([own.close(), tests.close()]);
            proxy?.close();
        },
    };
}
