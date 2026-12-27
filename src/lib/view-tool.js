/**
 * `view`, a tool of the studio's while a call about the session runs:
 * what the person sees, changed for them while their hands are free. The
 * chat alone, the app beside it, or the app alone, full screen
 * (`layout.svelte.js`). It changes only the session on screen: a call
 * on hold, its session out of view, leaves the page as it is.
 */

import { layout as pageLayout } from "./layout.svelte.js";
import { viewToolOver } from "./view-words.js";

/** What each view shows, said plainly. */
const SHOWS = {
    chat: "the chat alone",
    split: "the app beside the chat",
    app: "the app alone, full screen (the button floating over it opens the chat, and Esc leaves full screen)",
};

/**
 * @typedef {object} ViewDeps
 * @property {{ view: import("./layout.svelte.js").View, narrow: boolean, show: (view: import("./layout.svelte.js").View) => void }} layout  the page's
 * @property {() => Promise<string | null>} onScreen  the session on screen, by name
 */

/**
 * The tool, for `session`'s turns while a call runs.
 *
 * @param {{ name: string, ws: import("@agex-ts/world").Workspace | null }} session
 * @param {ViewDeps} [deps]
 */
export function viewTool(session, deps) {
    return viewToolOver(session.ws, async (view, hasApp) => showView(session.name, view, hasApp, deps ?? (await pageDeps())));
}

/**
 * Changes what the page shows of session `name`, and says what came of it.
 *
 * @param {string} name
 * @param {import("./layout.svelte.js").View} view
 * @param {boolean} hasApp  whether the session has an app to show
 * @param {ViewDeps} deps
 */
export async function showView(name, view, hasApp, { layout, onScreen }) {
    if ((await onScreen()) !== name) {
        return { text: "The person is looking at another session, so their view wasn't changed: it changes only while this session is on screen.", isError: false };
    }
    if (view === "app" && !hasApp) {
        return { text: "There's no app yet (no app/index.html), so there's nothing to show full screen: the view wasn't changed.", isError: true };
    }
    if (layout.view === view) return { text: `Already showing ${SHOWS[view]}.`, isError: false };
    layout.show(view);
    if (view === "split" && layout.narrow) {
        return { text: "This screen is narrow, so it shows one pane at a time: now the app's.", isError: false };
    }
    return { text: `Now showing ${SHOWS[view]}.`, isError: false };
}

/** The page's layout and the session on screen; the studio imported
 *  when needed, so this module loads without it. @returns {Promise<ViewDeps>} */
async function pageDeps() {
    const { studio } = await import("./studio.svelte.js");
    return { layout: pageLayout, onScreen: async () => (studio.away ? null : studio.current?.name ?? null) };
}
