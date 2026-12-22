// Node-only Hub tools. No extension, browser profile, Playwright binding
// or Hub credentials are available inside a rendered document.
import { chromium } from "playwright";
import { browserSteps } from "../../src/lib/browser-steps.js";
import { Browser } from "../../src/lib/browser-tabs.js";
import { Pages } from "./pages.js";
import { openProxy } from "./proxy.js";
import { testAppTool } from "./test-app.mjs";

/** Who a tab's agent asks. @typedef {import("../approvals.mjs").SiteApprovals} SiteApprovals */
/** @typedef {ReturnType<typeof createManagedBrowser>} ManagedBrowser */

/**
 * The `browser` tool, local Studio's own, in these tabs. A step that
 * commits (book, pay, send) waits for the owner's yes from `asks`, or is
 * refused without anyone to ask.
 *
 * @param {string} name @param {Pages} pages @param {Pick<SiteApprovals, "confirm">} [asks]
 * @returns {import("@agex-ts/world").Tool}
 */
function browsing(name, pages, asks) {
    const reads = new Map();
    const session = { name, delegate: !asks };
    /** @param {AbortSignal} [signal] */
    const steps = (signal) => browserSteps(session, {
        browser: new Browser(pages.port(signal)), reads, hub: true,
        asks: { confirm: (_, question, stop) => pages.keep(question.tab, () => asks.confirm(name, question, stop)) },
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

/** `dial`, `resolve`, `args`, `idle` and `serveApps` are for tests.
 * @param {{
 *   executablePath?: string, dial?: import("./proxy.js").Dial, args?: string[],
 *   serveApps?: Parameters<typeof testAppTool>[0]["serveApps"],
 * } & ConstructorParameters<typeof Pages>[2]} [options] */
export function createManagedBrowser({ executablePath, dial, args = [], serveApps, ...options } = {}) {
    /** @type {Promise<import("playwright").Browser> | null | undefined} */
    let boot;
    /** @type {Awaited<ReturnType<typeof openProxy>> | undefined} */
    let proxy;
    let closed = false;
    async function newContext() {
        if (closed) throw new Error("managed browser is closed");
        if (!boot) {
            boot = (async () => {
                proxy ??= await openProxy(dial);
                const browser = await chromium.launch({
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
                browser.once("disconnected", () => { boot = null; });
                return browser;
            })();
            boot.catch(() => { boot = null; });
        }
        const browser = await boot;
        const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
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
         *  keeps the session's, for its code (`browserOf` in `pages.js`).
         *  @param {{
         *    ws: import("@agex-ts/world").Workspace, allowedSites?: () => string[],
         *    reach?: import("./test-app.mjs").Reach, asks?: SiteApprovals, tabs?: import("./pages.js").Tabs,
         *  }} session */
        tools({ ws, allowedSites = () => [], reach, asks, tabs }) {
            const name = ws?.session ?? "";
            const pages = new Pages(newContext, allowedSites, options);
            tabs?.set(name, pages);
            return [testAppTool({ newContext, ws, reach, serveApps }), browsing(name, pages, asks)];
        },
        async close() {
            closed = true;
            await (await boot)?.close();
            proxy?.close();
        },
    };
}
