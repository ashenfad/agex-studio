/**
 * How the studio's page is laid out, for the whole page: the chat alone,
 * the workbench (the app and its files) beside it, or the app alone
 * filling the window; on a narrow screen, one pane at a time. The
 * header's buttons, Esc and a call's `view` tool all change it here.
 */

import { readLocal, writeLocal } from "./local.js";

/**
 * What the person sees: the chat alone, the app beside it, or the app
 * alone, full screen.
 *
 * @typedef {"chat" | "split" | "app"} View
 */

export class Layout {
    /** A narrow screen: the session list a drawer, one pane at a time. */
    narrow = $state(false);
    /** The workbench beside the chat, on a wide screen (kept). */
    showApp = $state(readLocal("agex-workbench") !== "0");
    /** On a narrow screen, which pane shows. @type {'chat' | 'app'} */
    mobileView = $state(/** @type {'chat' | 'app'} */ ("chat"));
    #fullscreen = $state(false);
    /** Over the full-screen app: the chat. */
    chatOver = $state(false);
    /** How many cards in the chat wait on the person's answer. */
    asks = $state(0);
    /** How many sessions' panes are on the page: none on a welcome page or
     *  a delegate's chat, which have no app's pane to show. */
    panes = $state(0);
    /** How many of the agent's calls act on the app's preview now. One out
     *  of sight is laid out as it would show while they do: without a size
     *  it has nothing to click or picture. */
    previewUses = $state(0);

    /** The app alone, filling the window: nothing of the studio's but a
     *  button that floats over it (`ChatButton`). */
    get fullscreen() { return this.#fullscreen; }
    set fullscreen(on) {
        this.#fullscreen = on;
        this.chatOver = false;
    }

    /** Esc: the chat over the app first, then full screen. */
    escape() {
        if (this.chatOver) this.chatOver = false;
        else this.fullscreen = false;
    }

    /** Shows the workbench beside the chat, or not, and keeps it.
     *  @param {boolean} on */
    setShowApp(on) {
        this.showApp = on;
        writeLocal("agex-workbench", on ? "1" : "0");
    }

    /** What the person sees now. @returns {View} */
    get view() {
        if (this.fullscreen) return "app";
        if (this.narrow) return this.mobileView === "app" ? "split" : "chat";
        return this.showApp ? "split" : "chat";
    }

    /** The app's pane on its own, with the studio's header stepped
     *  aside: full screen, or a narrow screen's app pane. The call's chip
     *  is then with the button over the app, or in the pane's bar, which
     *  has the way back to the chat. */
    get appAlone() {
        return this.panes > 0 && (this.fullscreen || (this.narrow && this.mobileView === "app"));
    }

    /**
     * Shows `view`. On a narrow screen, which shows one pane at a time,
     * the app beside the chat is the app's pane, and the app alone is
     * that pane too, filling the window.
     *
     * @param {View} view
     */
    show(view) {
        this.fullscreen = view === "app";
        if (this.narrow) this.mobileView = view === "chat" ? "chat" : "app";
        else if (view !== "app") this.setShowApp(view === "split");
    }
}

/** The page's layout. */
export const layout = new Layout();
