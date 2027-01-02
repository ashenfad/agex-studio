/**
 * Local Studio's `browser` tool (`browser-steps.js`), offered while the
 * studio's browser extension is here: its steps are taken in real tabs of
 * the person's, and its questions asked in this page.
 */

import { browser as deviceBrowser } from "./browser.js";
import { browserAsks as deviceAsks } from "./browser-asks.svelte.js";
import { browserDescription, browserSteps } from "./browser-steps.js";

export { ACTIONS_MAX, checkAction, refusalText, stepText } from "./browser-steps.js";

export const BROWSER_DESCRIPTION = browserDescription(false);

/**
 * The tool, for session `session` (a delegate's works in its top
 * session's tabs).
 *
 * @param {{ name: string, ws?: import("@agex-ts/world").Workspace | null, delegate?: boolean }} session
 * @param {{ browser?: import("./browser.js").Browser, asks?: import("./browser-asks.svelte.js").BrowserAsks }} [deps]
 */
export const browserTool = (session, { browser = deviceBrowser, asks = deviceAsks } = {}) => browserSteps(session, {
    browser, asks,
    // Real local tabs can come to the front without an explicit handoff.
    // Stop even if the person switches away and back between two frames.
    watch(_, interrupt) {
        if (!document.hasFocus() || document.hidden) throw new Error("keep Studio focused to record a browser tab");
        const stop = () => interrupt("Studio lost focus");
        window.addEventListener("blur", stop);
        document.addEventListener("visibilitychange", stop);
        return () => {
            window.removeEventListener("blur", stop);
            document.removeEventListener("visibilitychange", stop);
        };
    },
});
