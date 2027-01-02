// The app previews open on the owner's devices, for `test_app` with `live`.
// A device keeps a port open here while it shows a session's app, and does
// there what the session's agent asks (`src/lib/hub/live-port.js`).
import { appDigest, readApp } from "../../src/lib/app-files.js";

/** What came of the actions, and the app they ran on (`appDigest`).
 * @typedef {{ output: import("@agex-ts/world").ToolOutput, app: string }} Done */
/** `used`: when the owner last did something on it, counted.
 * @typedef {{ visible: boolean, used: number, ask: (message: object, signal: AbortSignal) => Promise<any> }} Device */

/** How long a device has to say it's there. A phone put away says nothing. */
const HERE_MS = 5000;
/** How long the actions may take in all, as for a test. */
const ACT_MS = 5 * 60_000;
const IMAGES_MAX = 200;
const FORMATS = ["png", "webp", "jpeg", "gif"];

/** @returns {import("@agex-ts/world").ToolOutput} */
const failed = (/** @type {string} */ text) => ({ text, images: [], isError: true });

/** What a device sent, as a tool gives it. @param {any} data @returns {Done} */
function checked({ output, app }) {
    const images = output?.images;
    if (typeof output?.text !== "string" || typeof app !== "string" || !Array.isArray(images) || images.length > IMAGES_MAX
        || !images.every(image => typeof image?.data === "string" && FORMATS.includes(image.format))) throw new Error("the device sent an answer the Hub can't read");
    const captures = output.captures ?? [];
    if (!Array.isArray(captures) || captures.length > IMAGES_MAX ||
        !captures.every(c => Number.isSafeInteger(c?.index) && typeof c.data === "string")) throw new Error("the device sent invalid captures");
    return { app, output: {
        text: output.text, images: images.map(({ data, format }) => ({ data, format })), isError: output.isError === true,
        ...(captures.length && { captures: captures.map(({ index, data, second }) => ({ index, data, second: second === true })) }),
    } };
}

/** The port host's `Live`. */
export class LivePreviews {
    /** By session. @type {Map<string, Set<Device>>} */
    #open = new Map();
    #uses = 0;
    #hereMs;
    #actMs;

    /** @param {{ hereMs?: number, actMs?: number }} [options] for tests */
    constructor({ hereMs = HERE_MS, actMs = ACT_MS } = {}) {
        this.#hereMs = hereMs;
        this.#actMs = actMs;
    }

    /** A device shows session `name`'s app, until its port closes.
     *  @param {MessagePort} port @param {string} name */
    join(port, name) {
        /** @type {Map<string, PromiseWithResolvers<any>>} */
        const waiting = new Map();
        const devices = this.#open.get(name) ?? new Set();
        this.#open.set(name, devices);
        /** @type {Device} */
        const device = {
            visible: true, used: ++this.#uses,
            async ask(message, signal) {
                signal.throwIfAborted();
                const id = crypto.randomUUID();
                const answer = Promise.withResolvers();
                const stop = () => {
                    port.postMessage({ type: "stop", id });
                    answer.reject(signal.reason);
                };
                waiting.set(id, answer);
                signal.addEventListener("abort", stop, { once: true });
                port.postMessage({ ...message, id });
                try { return await answer.promise; }
                finally {
                    waiting.delete(id);
                    signal.removeEventListener("abort", stop);
                }
            },
        };
        const leave = () => {
            if (!devices.delete(device)) return;
            if (!devices.size && this.#open.get(name) === devices) this.#open.delete(name);
            for (const { reject } of waiting.values()) reject(new Error("the person's device closed the app or went offline before it answered, so some of the actions may have been done"));
            port.onmessage = null;
            port.close();
        };
        port.onmessage = ({ data }) => {
            if (data?.closed || data?.type === "disconnect") return leave();
            if (data?.type === "used") {
                device.visible = data.visible === true;
                if (device.visible) device.used = ++this.#uses;
            } else if (data?.type === "answer") waiting.get(data.id)?.resolve(data);
        };
        port.addEventListener("close", leave, { once: true });
        devices.add(device);
    }

    /**
     * Do `actions` on session `ws`'s app, on the device its owner used last,
     * one showing the page before one that isn't.
     * @param {import("@agex-ts/world").Workspace} ws @param {unknown[]} actions
     * @param {{ signal?: AbortSignal }} [options] @returns {Promise<import("@agex-ts/world").ToolOutput>}
     */
    async act(ws, actions, { signal } = {}) {
        const devices = [...this.#open.get(ws.session) ?? []].sort((a, b) => Number(b.visible) - Number(a.visible) || b.used - a.used);
        if (!devices.length) return failed("live: the person has this app open on no connected device. Ask them to open it, or test without live");
        /** @type {Device | undefined} */
        let device;
        for (const each of devices) {
            const here = AbortSignal.timeout(this.#hereMs);
            if (await each.ask({ type: "here" }, signal ? AbortSignal.any([here, signal]) : here).then(() => true, () => false)) {
                device = each;
                break;
            }
            signal?.throwIfAborted();
        }
        if (!device) return failed("live: the device with this app open didn't answer: it may be asleep. Ask the person to look at the app there, or test without live");
        const late = AbortSignal.timeout(this.#actMs);
        try {
            const { app, output } = checked(await device.ask({ type: "act", actions }, signal ? AbortSignal.any([late, signal]) : late));
            if (app === appDigest(await readApp(ws))) return output;
            return { ...output, text: `${output.text}\nThe preview doesn't have your latest changes to the app: it gets them when this turn ends. Test without live to check those.` };
        } catch (error) {
            signal?.throwIfAborted();
            return failed(late.aborted ? `live: the actions took over ${this.#actMs / 60_000} minutes and were stopped` : `live: ${error.message}`);
        }
    }
}
