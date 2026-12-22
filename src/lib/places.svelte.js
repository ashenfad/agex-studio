import { layout } from "./layout.svelte.js";
import { readLocal, writeLocal } from "./local.js";
import { paired } from "./hub/pairing/label.svelte.js";
import { rememberedHub } from "./hub/replica-sync.svelte.js";

/** Where sessions run: this page, or the person's Hub.
 *  @typedef {"local" | "hub"} Place */

/**
 * The page's connection to a Hub, for what isn't in the Hub's own view:
 * the switcher, Settings and the dialog that connects one.
 *
 * @typedef {object} Connection
 * @property {import("./hub/hub-sessions.svelte.js").HubSessions} hub
 * @property {import("./hub/link.svelte.js").HubLink} link
 */

const KEY = "agex-place";

/**
 * The two places a page shows sessions from, one at a time. Each keeps
 * running once it has started, so a turn goes on while the person looks
 * at the other. This browser's starts the first time it's shown, and never
 * for someone who only uses their Hub: its clocks and its GitHub sync
 * start with it. The Hub's starts with the page once there is a Hub, so
 * that the switcher can say how it's doing.
 */
export class Places {
    current = $state(/** @type {Place} */ ("local"));
    /** Whether this browser's sessions have been started. */
    local = $state(false);
    /** The dialog that connects a Hub is open. */
    connecting = $state(false);
    /** The tab Settings is open at. @type {string | null} */
    settings = $state(null);
    /** Set by the Hub's view while it's there. @type {Connection | null} */
    hub = $state.raw(null);
    /** What each place's sessions have to say.
     *  @type {Record<Place, import("./status.js").Status | null>} */
    status = $state({ local: null, hub: null });
    /** Counts the Hubs this page has had, to start afresh with each. */
    round = $state(0);
    #remembered = $state(rememberedHub() !== null);

    /** This browser has a Hub, connected or not. */
    get hasHub() { return paired.name !== "" || this.#remembered || !!this.hub?.hub.sync.roster; }
    /** Whether the Hub's view is there, shown or not. */
    get hubStarted() { return this.hasHub || this.connecting || this.current === "hub"; }
    get hubName() { return this.hub?.hub.sync.roster?.name || paired.name || "Studio Hub"; }
    /** How the connection stands, in a word. */
    get hubState() {
        const link = this.hub?.link;
        return link?.online ? "Connected" : link?.connecting ? "Connecting…" : "Offline";
    }

    /**
     * The place this page opens at: the one used last, unless its address
     * asks for one. A published link opens in this browser, and `/hub/`
     * was the Hub's address once.
     *
     * @param {{ pathname: string, search: string }} address
     */
    open({ pathname, search }) {
        const published = new URLSearchParams(search).has("gist");
        this.show(!published && (pathname === "/hub/" || readLocal(KEY) === "hub") ? "hub" : "local");
    }

    /** @param {Place} place */
    show(place) {
        if (place === "local") this.local = true;
        this.current = place;
        writeLocal(KEY, place);
        layout.fullscreen = false;
        layout.mobileView = "chat";
    }

    /** Another tab paired a Hub, or forgot this one. */
    reread() {
        paired.name = readLocal("agex-paired-hub-name") ?? "";
        this.#remembered = rememberedHub() !== null;
    }

    /** Start the Hub's view over: it isn't the Hub it was. */
    restart() {
        this.reread();
        this.round++;
    }

    /** The person forgot the Hub. */
    forgotten() {
        this.settings = null;
        this.show("local");
        this.restart();
    }
}

/** The page's. */
export const places = new Places();
