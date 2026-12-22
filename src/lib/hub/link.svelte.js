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

const LOST = "Connection lost. Check the saved conversation before repeating an action.";

/**
 * This page's connection to its Hub. A paired device connects on its own
 * and keeps trying after a drop, so `problem` holds only what the person
 * has to deal with. `status` says what it's doing meanwhile.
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
    /** @type {AbortController | null} */
    #attempt = $state.raw(null);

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

    get online() { return this.#sync.remote !== null; }
    get connecting() { return this.#attempt !== null && !this.online; }

    /** Connect a paired device, and keep it connected. Returns what stops it. */
    start() {
        const resume = () => this.#resume();
        const hide = () => this.stop();
        /** @param {PageTransitionEvent} event */
        const show = (event) => {
            if (!event.persisted || !this.profile) return;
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
        try {
            const saved = await loadDevice();
            if (this.#closed) return;
            this.profile = saved;
            if (saved) {
                this.status = "Waiting for a network…";
                this.#retry = true;
                this.#resume();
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
        const prior = this.#attempt;
        this.#attempt = null;
        prior?.abort();
        this.#sync.disconnect();
        this.status = "";
    }

    #resume() {
        if (!this.#closed && this.#retry && !this.#attempt && this.profile && !document.hidden && navigator.onLine) void this.reconnect();
    }

    /** @param {string} message */
    #lost(message) {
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
        return this.#connect(async (signal) => {
            const { profile } = this;
            if (!profile) return null;
            this.#mailbox ??= githubMailbox(profile);
            return pairHub({
                mailbox: this.#mailbox, device: profile, expected: rememberedHub(), signal,
                status: (text) => { if (!signal.aborted) this.status = text; },
                compare: async () => false,
            });
        });
    }

    /** With a pairing just made, and still connected.
     *  @param {Pairing} pairing @param {AbortController} controller */
    adopt(pairing, controller) {
        return this.#connect(async () => pairing, controller);
    }

    /** To a Hub on this computer, for as long as the page is open.
     *  @param {string} url @param {string} token */
    connectLocal(url, token) {
        this.status = "Connecting…";
        return this.#connect(() => connectHub({ url: url.trim(), token: token.trim() }));
    }

    /** @param {(signal: AbortSignal) => Promise<Pairing | MessagePort | null>} dial */
    async #connect(dial, controller = new AbortController()) {
        if (this.#attempt || this.#closed) return controller.abort();
        clearTimeout(this.#timer);
        this.#retry = false;
        this.#attempt = controller;
        this.problem = "";
        const { signal } = controller;
        const remote = new RemoteHub();
        const dropped = () => { if (this.#attempt === controller) this.#lost(LOST); };
        signal.addEventListener("abort", () => remote.disconnect(), { once: true });
        /** @param {MessagePort} port @param {string} [expected] */
        const attach = async (port, expected) => {
            port.addEventListener("close", dropped, { once: true });
            port.addEventListener("message", ({ data }) => { if (data?.type === "disconnect") dropped(); });
            await remote.connect(port, { requires: ["replicas", "sessions", "turns"] });
            if (!signal.aborted) await this.#sync.attach(remote, expected);
        };
        try {
            const found = await dial(signal);
            if (signal.aborted) {
                if (found instanceof MessagePort) found.close();
                return;
            }
            if (found === null) return;
            if (found instanceof MessagePort) await attach(found);
            else {
                const { profile, name, ports, closed } = found;
                this.profile = profile;
                showPaired(name);
                void closed.then(dropped);
                signal.addEventListener("abort", ports.close, { once: true });
                await attach(ports.studio, profile.hubId);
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
            if (signal.aborted) return;
            const message = errorText(error);
            // Trying again can't fix these.
            if (/Hub key changed|Different Hub|Contents read\/write/.test(message)) {
                this.stop();
                this.problem = message;
            } else this.#lost(message);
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
