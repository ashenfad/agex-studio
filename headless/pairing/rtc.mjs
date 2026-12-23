import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

// Separate Chromium from both the worker and managed browser. Only the
// data-channel implementation is served, from disk. No Node bindings,
// user pages, profile, Hub environment, trust store or GitHub credentials.
const origin = "https://rtc.invalid";
/** Packets in one crossing to the page at most. */
const BATCH = 32;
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

/**
 * The link's packets, to and from the page that has the channel. Each
 * crossing takes about as long whatever it carries, so all that wait go in
 * one, and all that have come are fetched in one.
 *
 * @param {import("playwright").Page} page @param {() => boolean} over @param {() => void} close
 * @returns {Pick<Link, "send" | "receive">}
 */
function batches(page, over, close) {
    /** @type {string[]} */
    let going = [];
    /** The latest batch's crossing, and the one before's, which it waits for. */
    let crossing = Promise.resolve();
    let before = crossing;
    let waiting = false;
    /** @type {Uint8Array[]} */
    let come = [];

    const cross = async () => {
        const packets = going;
        going = [];
        waiting = false;
        await page.evaluate(async (packets) => {
            for (const packet of packets) await window.link.send(Uint8Array.fromBase64(packet));
        }, packets);
    };
    return {
        async send(data) {
            try {
                if (over() || !(data instanceof Uint8Array) || data.byteLength > 16384) throw new Error();
                going.push(Buffer.from(data).toString("base64"));
                if (!waiting) {
                    waiting = true;
                    before = crossing;
                    crossing = before.then(cross);
                    crossing.catch(close);
                }
                // One batch fills while another crosses.
                if (going.length >= BATCH) await before;
            } catch {
                close();
                throw new Error("WebRTC send failed");
            }
        },
        async receive() {
            try {
                if (over()) throw new Error();
                if (!come.length) {
                    const packets = await page.evaluate(async () => {
                        const all = [await window.link.receive(), ...window.link.received()];
                        return all.map((packet) => packet.toBase64());
                    });
                    come = packets.map((packet) => new Uint8Array(Buffer.from(packet, "base64")));
                }
                return /** @type {Uint8Array} */ (come.shift());
            } catch {
                close();
                throw new Error("WebRTC receive failed");
            }
        },
    };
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
                return { close, closed: ended.promise, ...batches(page, () => done, close) };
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
