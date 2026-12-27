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
    /** Whether the person has the workbench beside the chat, on a wide
     *  screen (kept). */
    #kept = $state(readLocal("agex-workbench") !== "0");
    /** The session on screen has no app yet, so its chat starts alone. */
    #bare = $state(false);
    /** Those like it the workbench was asked for in all the same.
     *  @type {ReadonlySet<string>} */
    #asked = $state.raw(new Set());
    /** The session on screen. */
    #met = $state("");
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

    /** The workbench beside the chat, on a wide screen. */
    get showApp() { return this.#bare ? this.#asked.has(this.#met) : this.#kept; }

    /**
     * Session `name` is on screen, and has an app or not. The workbench
     * comes with its first app, if the person has it beside the others',
     * and one that loses its app keeps it for now. `settled` is false
     * while the app may be half written.
     *
     * @param {string} name @param {boolean} hasApp @param {boolean} [settled]
     */
    meet(name, hasApp, settled = true) {
        if (name !== this.#met) {
            this.#met = name;
            this.#bare = !hasApp;
        } else if (hasApp && settled && this.#bare) {
            const { showApp } = this;
            this.#bare = false;
            if (showApp) this.setShowApp(true);
        }
    }

    /** No session is on screen. */
    part() { this.meet("", true); }

    /** Shows the workbench beside the chat, or not, and keeps it. Asked
     *  for where there's no app yet, it's for that session alone.
     *  @param {boolean} on */
    setShowApp(on) {
        if (this.#bare) {
            const asked = new Set(this.#asked);
            if (on) asked.add(this.#met);
            else asked.delete(this.#met);
            this.#asked = asked;
            return;
        }
        this.#kept = on;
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
