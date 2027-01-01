import { connectHub } from "../../../headless/transport/client.js";
import { errorText } from "../errors.js";
import { followInstalled } from "./pairing/databases.js";
import { pairHub } from "./pairing/connect.js";
import { forgetDevice, loadDevice, updateToken } from "./pairing/device.js";
import { githubMailbox } from "./pairing/github.js";
import { showPaired } from "./pairing/label.svelte.js";
import { RemoteHub } from "./remote.js";
import { rememberedHub } from "./replica-sync.svelte.js";

/** @typedef {import("./pairing/device.js").Profile} Profile */
/** @typedef {Awaited<ReturnType<typeof pairHub>>} Pairing */
/** @typedef {{ link: Pairing["link"], remote: RemoteHub, checking: boolean }} Live */

const LOST = "Connection lost. Check the saved conversation before repeating an action.";
/** How long the Hub may take to say anything before this looks for a new
 * way to it, and how much longer the old one still has. */
const HEAR_MS = 1000;
const DROP_MS = 2000;

const RELOAD = "agex-hub-reload";
/** @typedef {{ url: string, ticket: string, hubId: string, processId: string }} Handoff */

/** Consume once, including on failure. This is tab storage, never shared
 *  with worker code, other windows' localStorage or the session store.
 *  @returns {Handoff | null} */
function takeReload() {
    try {
        const raw = sessionStorage.getItem(RELOAD);
        if (!raw) return null;
        sessionStorage.removeItem(RELOAD);
        const saved = JSON.parse(raw);
        if (saved?.hubId && saved.hubId === rememberedHub() && typeof saved.processId === "string"
            && saved.processId && typeof saved.url === "string" && typeof saved.ticket === "string") return saved;
    } catch { /* Tab storage is optional. */ }
    return null;
}

/** @param {number} ms @returns {Promise<false>} */
const pause = (ms) => new Promise((resolve) => setTimeout(() => resolve(false), ms));

/**
 * This page's connection to its Hub. A paired device connects on its own
 * and keeps trying after a drop, so `problem` holds only what the person
 * has to deal with. `status` says what it's doing meanwhile.
 *
 * A phone's sleep silences a connection without ending it. So on waking
 * the page asks the Hub something. If nothing comes back it dials again
 * beside the old connection, and keeps whichever answers first.
 */
export class HubLink {
    /** @type {Profile | null} */
    profile = $state.raw(null);
    /** Whether the saved pairing has been looked for. */
    ready = $state(false);
    /** The saved pairing can't be read. */
    damaged = $state(false);
    status = $state("");
    problem = $state("");
    /** How long each step of connecting took, in milliseconds.
     *  @type {[string, number][]} */
    took = $state.raw([]);
    /** @type {AbortController | null} */
    #attempt = $state.raw(null);
    /** Dialling beside a connection that went quiet.
     *  @type {AbortController | null} */
    #spare = $state.raw(null);
    /** @type {Live | null} */
    #live = null;
    /** @type {({ url: string, hubId?: string, processId?: string } & import("../../../headless/transport/client.js").Reload) | null} */
    #local = null;

    #sync;
    #connected;
    #gone;
    /** @type {ReturnType<typeof githubMailbox> | undefined} */
    #mailbox;
    #retry = false;
    #failures = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    #timer;
    #closed = false;

    /** @param {import("./replica-sync.svelte.js").ReplicaSync} sync
     *  @param {() => void} connected  once the sessions are up to date
     *  @param {() => void} gone  another tab forgot the pairing */
    constructor(sync, connected, gone) {
        this.#sync = sync;
        this.#connected = connected;
        this.#gone = gone;
    }

    get online() { return this.#sync.remote !== null && this.#spare === null; }
    get connecting() { return !this.online && (this.#attempt ?? this.#spare) !== null; }

    /** Restore a paired device or a local tab. Returns what stops it. */
    start() {
        const resume = () => this.#resume();
        const hide = () => {
            // Save only on departure, so a duplicate tab doesn't inherit
            // the live tab's ticket. Disconnect and Forget never release it.
            // A resumed socket already has a new ticket before the roster
            // arrives. Keep the original identity checks across another reload.
            const hubId = this.#local?.hubId ?? this.#sync.roster?.id;
            const processId = this.#local?.processId ?? this.#sync.remote?.hubId;
            if (this.#local && processId && hubId && hubId === rememberedHub()) {
                const { url, ticket, release } = this.#local;
                try {
                    sessionStorage.setItem(RELOAD, JSON.stringify({ url, ticket, hubId, processId }));
                    release();
                } catch { /* Fall back to a manual connection. */ }
            }
            this.stop();
        };
        /** @param {PageTransitionEvent} event */
        const show = (event) => {
            if (!event.persisted) return;
            if (!this.profile) return this.#resumeLocal(takeReload());
            this.#retry = true;
            this.#resume();
        };
        // Discard a live credential if another tab forgets the pairing.
        /** @param {StorageEvent} event */
        const stored = (event) => {
            if (this.profile && (event.key === null || event.key === "agex-paired-hub-name") && !event.newValue) {
                this.stop();
                this.#gone();
            }
        };
        window.addEventListener("online", resume);
        window.addEventListener("pagehide", hide);
        window.addEventListener("pageshow", show);
        window.addEventListener("storage", stored);
        document.addEventListener("visibilitychange", resume);
        void this.#restore();
        return () => {
            this.#closed = true;
            this.stop();
            window.removeEventListener("online", resume);
            window.removeEventListener("pagehide", hide);
            window.removeEventListener("pageshow", show);
            window.removeEventListener("storage", stored);
            document.removeEventListener("visibilitychange", resume);
        };
    }

    async #restore() {
        const local = takeReload();
        try {
            const saved = await loadDevice();
            if (this.#closed) return;
            this.profile = saved;
            // A pairing saved in another tab takes precedence over a
            // one-use local ticket. Never dial both or retry a ticket.
            if (saved) {
                this.status = "Waiting for a network…";
                this.#retry = true;
                this.#resume();
            } else if (/** @type {PerformanceNavigationTiming} */ (performance.getEntriesByType("navigation")[0])?.type === "reload") {
                this.#resumeLocal(local);
            }
        } catch (error) {
            this.damaged = true;
            this.problem = errorText(error);
        } finally {
            this.ready = true;
        }
    }

    stop() {
        this.#retry = false;
        clearTimeout(this.#timer);
        const spare = this.#spare;
        this.#spare = null;
        spare?.abort();
        this.#drop();
    }

    /** End the connection, but not one being dialled beside it. */
    #drop() {
        const prior = this.#attempt;
        this.#local = null;
        this.#attempt = this.#live = null;
        prior?.abort();
        this.#sync.disconnect();
        if (!this.#spare) this.status = "";
    }

    #resume() {
        if (this.#closed || document.hidden) return;
        if (this.#live) void this.#check(this.#live);
        else if (this.#retry && !this.#attempt && !this.#spare && this.profile && navigator.onLine) void this.reconnect();
    }

    /** Whether the Hub still answers, and a new connection if it doesn't.
     *  @param {Live} live */
    async #check(live) {
        if (live.checking || live !== this.#live || document.hidden) return;
        live.checking = true;
        const heard = live.link.heard().then(() => true);
        const over = () => live !== this.#live || document.hidden;
        live.remote.replicaRoster().catch(() => {});
        try {
            if (await Promise.race([heard, pause(HEAR_MS)]) || over()) return;
            if (navigator.onLine && this.profile && !this.#spare) {
                const spare = new AbortController();
                void this.#redial(spare);
                void heard.then(() => {
                    if (this.#spare !== spare) return;
                    this.#spare = null;
                    this.status = "";
                    spare.abort();
                });
            }
            if (await Promise.race([heard, pause(DROP_MS)]) || over()) return;
            this.#lost(LOST);
        } finally {
            live.checking = false;
            // What was heard may have been under way since before the sleep.
            if (live.link.quiet()) void this.#check(live);
        }
    }

    /** @param {AbortController} spare */
    async #redial(spare) {
        this.#spare = spare;
        try {
            const found = await this.#dial(spare.signal);
            if (this.#spare !== spare) return;
            this.#spare = null;
            this.#drop();
            await this.#connect(async () => found, spare);
        } catch (error) {
            if (this.#spare !== spare) return;
            this.#spare = null;
            spare.abort();
            this.status = "";
            // Until the old connection is given up, it may still come back.
            if (!this.#attempt) this.#failed(error);
        }
    }

    /** @param {unknown} error */
    #failed(error) {
        const message = errorText(error);
        // Trying again can't fix these.
        if (/Hub key changed|Different Hub|Contents read\/write/.test(message)) {
            this.stop();
            this.problem = message;
        } else this.#lost(message);
    }

    /** @param {string} message */
    #lost(message) {
        if (this.#spare) return this.#drop();
        this.stop();
        if (this.#closed) return;
        if (!this.profile) {
            // Nothing retries without a saved pairing.
            this.problem = message;
            return;
        }
        this.#retry = true;
        const seconds = Math.min(120, 3 * 2 ** Math.min(6, this.#failures++));
        this.status = `${message.replace(/\.?$/, ".")} Waiting to reconnect…`;
        this.#timer = setTimeout(() => this.#resume(), seconds * 1000);
    }

    /** With the saved pairing, now. */
    reconnect() {
        return this.#connect(async (signal) => (this.profile ? this.#dial(signal) : null));
    }

    /** @param {AbortSignal} signal */
    #dial(signal) {
        const profile = /** @type {Profile} */ (this.profile);
        this.#mailbox ??= githubMailbox(profile);
        return pairHub({
            mailbox: this.#mailbox, device: profile, expected: rememberedHub(), signal,
            status: (text) => { if (!signal.aborted) this.status = text; },
            compare: async () => false,
        });
    }

    /** With a pairing just made, and still connected.
     *  @param {Pairing} pairing @param {AbortController} controller */
    adopt(pairing, controller) {
        return this.#connect(async () => pairing, controller);
    }

    /** A reload gets one try, even without internet access. @param {Handoff | null} local */
    #resumeLocal(local) {
        if (local) void this.connectLocal(local.url, local.ticket, local);
    }

    /** @param {string} url @param {string} token @param {Handoff} [expected] on reload */
    connectLocal(url, token, expected) {
        return this.#connect(signal => {
            this.status = "Connecting…";
            return connectHub({
                url: url.trim(), token: token.trim(), resume: !!expected,
                onReload: reload => {
                    if (!signal.aborted) this.#local = {
                        ...reload, url: url.trim(), hubId: expected?.hubId, processId: expected?.processId,
                    };
                },
            });
        }, undefined, expected);
    }

    /** @param {(signal: AbortSignal) => Promise<Pairing | MessagePort | null>} dial
     *  @param {AbortController} [controller] @param {Handoff} [expectedLocal] */
    async #connect(dial, controller = new AbortController(), expectedLocal) {
        if (this.#attempt || this.#spare || this.#closed) return controller.abort();
        clearTimeout(this.#timer);
        this.#retry = false;
        this.#attempt = controller;
        this.problem = "";
        const { signal } = controller;
        const remote = new RemoteHub();
        const dropped = () => { if (this.#attempt === controller) this.#lost(LOST); };
        signal.addEventListener("abort", () => remote.disconnect(), { once: true });
        /** @param {MessagePort} port @param {string} [expected] @param {() => void} [joined] */
        const attach = async (port, expected, joined) => {
            port.addEventListener("close", dropped, { once: true });
            port.addEventListener("message", ({ data }) => { if (data?.type === "disconnect") dropped(); });
            await remote.connect(port, { hubId: expectedLocal?.processId, requires: ["replicas", "sessions", "turns"] });
            joined?.();
            if (!signal.aborted) await this.#sync.attach(remote, expected);
        };
        try {
            const found = await dial(signal);
            if (signal.aborted) {
                if (found instanceof MessagePort) found.close();
                return;
            }
            if (found === null) return;
            if (found instanceof MessagePort) await attach(found, expectedLocal?.hubId);
            else {
                const { profile, name, ports, link, steps } = found;
                // A first pairing waits for the person, so its time says little.
                const again = this.profile !== null;
                const from = performance.now();
                this.profile = profile;
                showPaired(name);
                void link.closed.then(dropped);
                signal.addEventListener("abort", ports.close, { once: true });
                await attach(ports.studio, profile.hubId, () => {
                    if (signal.aborted) return;
                    if (again) this.took = [...steps, ["sessions", performance.now() - from]];
                    const live = this.#live = { link, remote, checking: false };
                    void (async () => {
                        for (let quiet = false; live === this.#live;) {
                            quiet = await link.turned(quiet);
                            if (quiet) void this.#check(live);
                        }
                    })();
                });
                if (!signal.aborted) {
                    /** @param {string} text */
                    const warn = (text) => { this.problem = text; };
                    void followInstalled(profile.hubId, ports.apps, signal, warn)
                        .catch((error) => { if (!signal.aborted) warn(errorText(error)); });
                }
            }
            if (signal.aborted) return;
            this.#failures = 0;
            this.status = "";
            this.#connected();
        } catch (error) {
            if (!signal.aborted) this.#failed(expectedLocal
                ? new Error("Couldn’t reconnect to this computer’s Hub. Enter its current URL and token in Settings.")
                : error);
        }
    }

    /** Replace the paired device's GitHub token, then reconnect.
     *  @param {string} token */
    async changeToken(token) {
        const { profile } = this;
        if (!profile) return;
        this.stop();
        const next = githubMailbox({ repo: profile.repo, token });
        if ((await next.discover()).id !== profile.hubId) throw new Error("Different Hub.");
        await updateToken(profile, token);
        this.profile = { ...profile, token };
        this.#mailbox = next;
        void this.reconnect();
    }

    /** Drop the pairing, its credentials and every copy on this device. */
    async forget() {
        this.stop();
        for (const { name } of this.#sync.copies) await this.#sync.remove(name);
        await this.#sync.forget();
        if (this.profile || this.damaged) await forgetDevice();
        showPaired("");
        this.profile = null;
        this.#mailbox = undefined;
        this.damaged = false;
        this.problem = "";
    }
}
