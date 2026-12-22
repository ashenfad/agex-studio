import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// Separate Chromium from both the worker and managed browser. Only the
// data-channel implementation is served, from disk. No Node bindings,
// user pages, profile, Hub environment, trust store or GitHub credentials.
const origin = "https://rtc.invalid";
const modulePath = fileURLToPath(new URL("../../src/lib/hub/pairing/rtc.js", import.meta.url));

/** @typedef {Awaited<ReturnType<typeof createResponder>>} Responder */
/** @typedef {import("../../src/lib/hub/pairing/auth.js").Link} Link */
/** @typedef {{ stun: string[], signal: AbortSignal }} PeerOptions */

/** @param {import("playwright").Route} route */
async function routePeer(route) {
    switch (route.request().url()) {
        case origin + "/":
            return route.fulfill({
                contentType: "text/html", body: "<!doctype html>",
                headers: { "Content-Security-Policy": "default-src 'none'; script-src 'self'" },
            });
        case origin + "/rtc.js":
            return route.fulfill({ contentType: "text/javascript", path: modulePath });
        default:
            return route.abort();
    }
}

/** @param {import("playwright").BrowserContext} context @param {string} offer @param {PeerOptions} options */
async function answerInContext(context, offer, { stun, signal }) {
    const ended = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());
    let done = false;
    function close() {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", close);
        ended.resolve();
        void context.close().catch(() => {});
    }
    try {
        signal.throwIfAborted();
        signal.addEventListener("abort", close, { once: true });
        context.once("close", close);
        await context.route("**/*", routePeer);
        const page = await context.newPage();
        page.once("close", close);
        page.once("crash", close);
        page.once("pageerror", close);
        await page.goto(origin);
        const answer = await page.evaluate(async ({ offer, stun }) => {
            const { answerPeer } = await import("/rtc.js");
            window.peer = await answerPeer(offer, { stun, signal: new AbortController().signal });
            return window.peer.answer;
        }, { offer, stun });

        /** @returns {Promise<Link>} */
        async function connect() {
            try {
                await page.evaluate(async () => { window.link = await window.peer.connect(); });
                void page.evaluate(() => window.link.closed).then(close, close);
                return {
                    close, closed: ended.promise,
                    async send(data) {
                        try {
                            if (done || !(data instanceof Uint8Array) || data.byteLength > 16384) throw new Error();
                            const payload = Buffer.from(data).toString("base64");
                            await page.evaluate(encoded => window.link.send(
                                Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
                            ), payload);
                        } catch {
                            close();
                            throw new Error("WebRTC send failed");
                        }
                    },
                    async receive() {
                        try {
                            if (done) throw new Error();
                            const encoded = await page.evaluate(async () =>
                                btoa(String.fromCharCode(...await window.link.receive())));
                            return new Uint8Array(Buffer.from(encoded, "base64"));
                        } catch {
                            close();
                            throw new Error("WebRTC receive failed");
                        }
                    },
                };
            } catch {
                close();
                throw new Error("No direct WebRTC connection");
            }
        }
        return { answer, connect, close };
    } catch {
        close();
        throw new Error("Could not prepare WebRTC answer");
    }
}

/** @param {{ executablePath?: string }} [options] */
export async function createResponder({ executablePath } = {}) {
    const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, env: {} });
    return {
        /** @param {string} offer @param {PeerOptions} options */
        async answerPeer(offer, options) {
            options.signal.throwIfAborted();
            const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
            return answerInContext(context, offer, options);
        },
        close: () => browser.close(),
    };
}
