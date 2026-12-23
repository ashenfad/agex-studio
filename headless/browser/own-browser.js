// The Hub's own Chromium, for its agents' tabs: started as a person starts
// a browser, not in a test tool's automated mode, with a profile that
// lasts, so a sign-in made in its window is there next time. The agents
// work through our extension (`extension/hub`), as they do in a person's
// browser: its debugger is on a tab only while they work in it.
//
// The extension connects out to the Hub over the browser's only way out,
// the proxy, to a name only that proxy knows. Nothing listens for it, and
// it must first send a token made for this start.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync, cpSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { WebSocketServer } from "ws";
import { idOf } from "../../extension/build.mjs";
import { HEARTBEAT_MS, PROTOCOL } from "../../extension/src/protocol.js";
import { ExtensionError } from "../../src/lib/browser-error.js";
import { writeBlocker } from "./ad-rules.js";
import { openProxy } from "./proxy.js";

const extension = fileURLToPath(new URL("../../extension/", import.meta.url));
const LINK = "studio-hub.invalid";
/** How long Chromium has to start, and its extension to connect again. */
const START_MS = 45_000;
const STOP_MS = 5_000;
/** The largest message: a screenshot. */
const MESSAGE_MAX = 32 * 1024 * 1024;

/** What a page may not ask for, or do, with nobody there to say.
 *  @param {string} downloads where nothing should ever land */
const preferencesFor = (downloads) => ({
    // Every download refused (Chromium's `DownloadRestriction::ALL_FILES`).
    download_restrictions: 3,
    download: { default_directory: downloads, prompt_for_download: false },
    credentials_enable_service: false,
    profile: {
        password_manager_enabled: false,
        exit_type: "Normal",
        default_content_setting_values: Object.fromEntries([
            "geolocation", "notifications", "media_stream_camera", "media_stream_mic", "midi_sysex", "clipboard",
            "bluetooth_guard", "usb_guard", "serial_guard", "hid_guard", "file_system_write_guard", "window_placement", "local_fonts", "idle_detection",
        ].map((name) => [name, 2])),
    },
});

/** Whether a window can be shown here. */
export const hasScreen = () => process.platform === "darwin" || process.platform === "win32" || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

/** `from` over `into`, a level at a time. @param {any} into @param {any} from @returns {any} */
function merge(into, from) {
    if (typeof from !== "object" || typeof into !== "object" || into === null) return from;
    return { ...into, ...Object.fromEntries(Object.entries(from).map(([key, value]) => [key, merge(into[key], value)])) };
}

/** Write the extension into `out`, with where it connects.
 *  @param {string} out @param {{ url: string, token: string }} link @param {string} from */
function writeExtension(out, link, from) {
    rmSync(out, { recursive: true, force: true });
    mkdirSync(join(out, "src"), { recursive: true, mode: 0o700 });
    const hash = createHash("sha256");
    for (const folder of ["src", "hub"]) {
        for (const file of readdirSync(join(from, folder)).sort()) {
            if (!file.endsWith(".js") || file.endsWith(".test.js")) continue;
            hash.update(readFileSync(join(from, folder, file)));
            cpSync(join(from, folder, file), join(out, folder, file));
        }
    }
    // In a profile that lasts, Chromium goes on running the first worker it was
    // given by a name, so its code names it. It takes up one with another name
    // only in a version it hasn't had, so each start is one.
    const worker = `worker-${hash.digest("hex").slice(0, 16)}.js`;
    const now = Date.now();
    writeFileSync(join(out, worker), `import "./hub/background.js";\n`);
    const { permissions } = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
    writeFileSync(join(out, "manifest.json"), JSON.stringify({
        manifest_version: 3, name: "Studio Hub", key: readFileSync(join(extension, "hub/key.pub"), "utf8").trim(),
        version: ["1", ...[2 ** 32, 2 ** 16, 1].map((unit) => Math.floor(now / unit) % 2 ** 16)].join("."),
        permissions: [...permissions, "alarms", "tabCapture", "offscreen"],
        background: { service_worker: worker, type: "module" },
    }));
    writeFileSync(join(out, "hub/capture.html"), `<!doctype html><script type="module" src="capture.js"></script>`);
    writeFileSync(join(out, "link.json"), JSON.stringify(link), { mode: 0o600 });
}

/** End a Chromium that an earlier Hub, killed, left on this profile. A new
 *  one would hand over to it and exit. @param {string} profile */
async function endLeftover(profile) {
    let pid;
    try {
        pid = Number(readlinkSync(join(profile, "SingletonLock")).split("-").at(-1));
    } catch {
        return;
    }
    const alive = () => {
        try {
            return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes(`--user-data-dir=${profile}`);
        } catch {
            return false;
        }
    };
    if (!Number.isInteger(pid) || pid < 2 || !alive()) return;
    process.kill(pid);
    for (const until = Date.now() + STOP_MS; alive(); await new Promise((resolve) => setTimeout(resolve, 100))) {
        if (Date.now() > until) process.kill(pid, "SIGKILL");
    }
}

/** @typedef {{ call(op: string, args?: object): Promise<any>, ended: Promise<void>, close(): Promise<void> }} Running */

export class OwnBrowser {
    #options;
    /** @type {Promise<Running> | null} */
    #boot = null;
    #closed = false;
    /** Counts its starts: tabs and grants are of one run. */
    run = 0;

    /**
     * `directory`: the Hub's, which keeps the profile; without one it's
     * temporary. `window`: whether there's a window, for a person to sign
     * in to sites in. `adRules`: what it blocks, asked for as it starts,
     * with the folder to keep it in. `dial`, `args` and `source`, the
     * extension's folder, are for tests.
     *
     * @param {{ directory?: string, executablePath?: string, window?: boolean,
     *   adRules?: (folder: string) => Promise<string | null>, dial?: import("./proxy.js").Dial, args?: string[], source?: string }} [options]
     */
    constructor(options = {}) {
        this.#options = options;
    }

    /** What the extension says unasked, that it has joined (`linked`), maybe
     *  again, and the browser's end, for the owner's views (`views.js`). @type {(event: any) => void} */
    onEvent = () => {};
    onEnd = () => {};

    /** Whether it has a window. */
    get window() {
        return !!this.#options.window;
    }

    get started() {
        return this.#boot !== null;
    }

    /** One of the extension's ops (`extension/src/protocol.js`), the
     *  browser started for it if need be. @param {string} op @param {object} [args] */
    async call(op, args) {
        if (this.#closed) throw new Error("managed browser is closed");
        if (!this.#boot) {
            this.run++;
            const boot = this.#boot = this.#start();
            const over = () => {
                if (this.#boot !== boot) return;
                this.#boot = null;
                this.onEnd();
            };
            boot.then(({ ended }) => ended.then(over), over);
        }
        return (await this.#boot).call(op, args);
    }

    async close() {
        this.#closed = true;
        await (await this.#boot?.catch(() => null))?.close();
    }

    /** @returns {Promise<Running>} */
    async #start() {
        const { directory, executablePath = chromium.executablePath(), window = false, adRules, dial, args = [], source = extension } = this.#options;
        if (!existsSync(executablePath)) throw new Error(`the Hub has no browser at ${executablePath}: the person can install it there with "pnpm exec playwright install chromium", or name a Chromium in CHROME`);
        const home = directory === undefined ? mkdtempSync(join(tmpdir(), "hub-browser-")) : join(directory, "browser");
        const profile = join(home, "profile");
        mkdirSync(join(profile, "Default"), { recursive: true, mode: 0o700 });
        await endLeftover(profile);

        const preferences = join(profile, "Default", "Preferences");
        let kept = {};
        try { kept = JSON.parse(readFileSync(preferences, "utf8")); } catch { /* none yet, or cut short: Chromium starts afresh too */ }
        writeFileSync(preferences, JSON.stringify(merge(kept, preferencesFor(join(home, "downloads")))), { mode: 0o600 });
        const token = randomBytes(32).toString("base64url");
        const link = openLink(token, (event) => this.onEvent(event));
        writeExtension(join(home, "extension"), { url: `ws://${LINK}/`, token }, source);
        const extensions = [join(home, "extension")];
        const rules = await adRules?.(home);
        if (rules) {
            writeBlocker(join(home, "ad-blocker"), rules);
            extensions.push(join(home, "ad-blocker"));
        }
        const proxy = await openProxy(dial, { [LINK]: link.accept });

        const child = spawn(executablePath, [
            `--user-data-dir=${profile}`, `--disable-extensions-except=${extensions.join()}`, `--load-extension=${extensions.join()}`,
            "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble",
            // Only a Mac's keeps running without a window, and there it needn't show one until it's used.
            ...(process.platform === "darwin" ? ["--no-startup-window"] : ["--start-minimized", "about:blank"]),
            // It would play at the Hub, whoever is watching from elsewhere.
            "--mute-audio",
            // Without the bar that says an extension is debugging: this browser is for that.
            "--silent-debugger-extension-api",
            // Our extension may film a tab nobody has clicked it on.
            `--allowlisted-extension-id=${idOf(readFileSync(join(extension, "hub/key.pub"), "utf8").trim())}`,
            // The profile's own key isn't kept in the system's keychain, which
            // would ask the person each time Chromium is updated.
            "--use-mock-keychain", "--password-store=basic",
            // Loopback too, which Chromium would otherwise reach directly.
            `--proxy-server=${proxy.url}`, "--proxy-bypass-list=<-loopback>",
            "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", "--disable-quic",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            ...(window ? [] : ["--headless=new"]), ...args,
        ], {
            // A group of its own, so Ctrl-C at the Hub reaches only the Hub, which closes this in order.
            detached: true, stdio: ["ignore", "ignore", "pipe"],
            env: Object.fromEntries(["PATH", "HOME", "USER", "TMPDIR", "LANG", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]
                .flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]]])),
        });
        let noise = "";
        let ending = "";
        child.stderr.on("data", (bytes) => { noise = (noise + bytes).slice(-2000); });
        const ended = /** @type {Promise<void>} */ (new Promise((resolve) => {
            child.once("error", (error) => { ending = error.message; resolve(); });
            child.once("exit", (code, signal) => { ending = signal ?? "code " + code; resolve(); });
        })).then(() => {
            link.close();
            proxy.close();
            if (directory === undefined) rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        });
        // Whatever ends the Hub short of a kill ends this too.
        const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } };
        process.once("exit", kill);
        void ended.then(() => process.off("exit", kill));

        let joined = false;
        const close = async () => {
            // Elsewhere than on a Mac, a signal ends it before it has saved
            // the latest cookies. Closing its windows quits it in order.
            if (joined && process.platform !== "darwin") {
                void link.call("quit").catch(() => {});
                await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, STOP_MS / 2))]);
            }
            child.kill();
            const late = setTimeout(kill, STOP_MS);
            await ended;
            clearTimeout(late);
        };
        try {
            await Promise.race([link.ready(START_MS), ended.then(() => { throw new Error(`it ended as it started (${ending})`); })]);
            joined = true;
        } catch (error) {
            await close();
            throw new Error(`the Hub's browser didn't start: ${error.message}${window ? "" : " (it has no window)"}. ${noise.split("\n").filter(Boolean).at(-1) ?? ""}`.trim());
        }
        return { call: link.call, ended, close };
    }
}

/** The Hub's end of the extension's connection. `heard` gets what it says unasked.
 *  @param {string} token @param {(event: any) => void} [heard] */
export function openLink(token, heard = () => {}) {
    const secret = Buffer.from(token);
    const origin = "chrome-extension://" + idOf(readFileSync(join(extension, "hub/key.pub"), "utf8").trim());
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MESSAGE_MAX, perMessageDeflate: false });
    // Never listens. The proxy hands it the connections for `LINK`.
    const server = createServer((request) => request.socket.destroy());
    /** @type {any} `ws` comes without types */
    let live = null;
    let serial = 0;
    /** @type {Map<number, PromiseWithResolvers<any>>} */
    const waiting = new Map();
    /** @type {Set<() => void>} */
    const arrivals = new Set();

    /** @param {any} socket @param {string} op @param {object} [args] */
    function ask(socket, op, args) {
        const id = ++serial;
        const answer = /** @type {PromiseWithResolvers<any>} */ (Promise.withResolvers());
        waiting.set(id, answer);
        socket.send(JSON.stringify({ ...args, id, op }));
        return answer.promise;
    }

    server.on("upgrade", (request, stream, head) => {
        if (request.headers.origin !== origin) return stream.destroy();
        sockets.handleUpgrade(request, stream, head, (/** @type {any} */ socket) => {
            const late = setTimeout(() => socket.terminate(), 5000);
            socket.on("error", () => socket.terminate());
            socket.once("message", async (/** @type {Buffer} */ bytes) => {
                clearTimeout(late);
                if (bytes.length !== secret.length || !timingSafeEqual(bytes, secret)) return socket.terminate();
                live?.terminate();
                live = socket;
                const beat = setInterval(() => { ask(socket, "ping").catch(() => {}); }, HEARTBEAT_MS);
                socket.on("message", (/** @type {Buffer} */ data) => {
                    const message = JSON.parse(data.toString());
                    if (message.event) return heard(message);
                    const { id, value, error } = message;
                    const answer = waiting.get(id);
                    waiting.delete(id);
                    if (error) answer?.reject(new ExtensionError(error.code, error.message));
                    else answer?.resolve(value);
                });
                socket.once("close", () => {
                    clearInterval(beat);
                    if (live !== socket) return;
                    live = null;
                    for (const answer of waiting.values()) answer.reject(new ExtensionError("failed", "the Hub's browser stopped answering: try again"));
                    waiting.clear();
                });
                await ask(socket, "hello", { protocol: PROTOCOL }).then(() => heard({ event: "linked" }), () => socket.terminate());
                for (const arrived of arrivals) arrived();
            });
        });
    });

    /** Connected, within `ms`. @param {number} ms @returns {Promise<void>} */
    const ready = (ms) => live ? Promise.resolve() : new Promise((resolve, reject) => {
        const arrived = () => {
            clearTimeout(late);
            arrivals.delete(arrived);
            resolve();
        };
        const late = setTimeout(() => {
            arrivals.delete(arrived);
            reject(new Error("its extension didn't connect (Google's own Chrome won't load it: CHROME takes a Chromium)"));
        }, ms);
        arrivals.add(arrived);
    });
    return {
        ready,
        /** @param {string} op @param {object} [args] */
        async call(op, args) {
            await ready(START_MS);
            return ask(live, op, args);
        },
        /** @param {import("node:stream").Duplex} socket */
        accept: (socket) => { server.emit("connection", socket); },
        close() {
            for (const socket of sockets.clients) socket.terminate();
            sockets.close();
        },
    };
}
