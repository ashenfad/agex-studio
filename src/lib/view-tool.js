/**
 * `view`, a tool of the studio's while a call about the session runs:
 * what the person sees, changed for them while their hands are free. The
 * chat alone, the app beside it, or the app alone, full screen
 * (`layout.svelte.js`). It changes only the session on screen: a call
 * on hold, its session out of view, leaves the page as it is.
 */

import { VIEWS } from "./layout.svelte.js";

/** What each view shows, said plainly. */
const SHOWS = {
    chat: "the chat alone",
    split: "the app beside the chat",
    app: "the app alone, full screen (Esc, or the button in the corner, brings the chat back)",
};

export const VIEW_DESCRIPTION =
    "Change what the person sees, while they're on a voice call: `chat` (the chat alone), `split` (the app beside the chat) or `app` (the app alone, full screen). " +
    'Use it when they ask ("show me the app full screen", "back to the chat"), and when you\'ve made something they can see that isn\'t on screen: show the app beside the chat. ' +
    "It changes only this session's view, while the person is looking at it.";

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
    return {
        name: "view",
        description: VIEW_DESCRIPTION,
        parameters: {
            type: "object",
            properties: {
                show: { type: "string", enum: VIEWS, description: "chat, split or app." },
            },
            required: ["show"],
        },
        /**
         * @param {Record<string, unknown>} args
         * @returns {Promise<import("@agex-ts/world").ToolOutput>}
         */
        async call(args) {
            const view = /** @type {import("./layout.svelte.js").View} */ (args.show);
            if (!VIEWS.includes(view)) return { text: `show: one of ${VIEWS.join(", ")}.`, images: [], isError: true };
            const { layout, onScreen } = deps ?? (await pageDeps());
            if ((await onScreen()) !== session.name) {
                return { text: "The person is looking at another session, so their view wasn't changed: it changes only while this session is on screen.", images: [], isError: false };
            }
            if (view === "app" && !(await hasEntry(session.ws))) {
                return { text: "There's no app yet (no app/index.html), so there's nothing to show full screen: the view wasn't changed.", images: [], isError: true };
            }
            if (layout.view === view) return { text: `Already showing ${SHOWS[view]}.`, images: [], isError: false };
            layout.show(view);
            if (view === "split" && layout.narrow) {
                return { text: "This screen is narrow, so it shows one pane at a time: now the app's.", images: [], isError: false };
            }
            return { text: `Now showing ${SHOWS[view]}.`, images: [], isError: false };
        },
    };
}

/**
 * Whether the session has an app to show: an entry page or a main
 * script at the top of `app/`, as the preview needs. Listed, not read.
 *
 * @param {import("@agex-ts/world").Workspace | null} ws
 */
async function hasEntry(ws) {
    if (ws === null) return false;
    try {
        const top = await ws.files.list("app");
        return top.includes("index.html") || top.includes("main.js");
    } catch {
        return false;
    }
}

/** The page's layout and the session on screen; imported when needed,
 *  so this module loads without the studio's. @returns {Promise<ViewDeps>} */
async function pageDeps() {
    const [{ layout }, { studio }] = await Promise.all([import("./layout.svelte.js"), import("./studio.svelte.js")]);
    return { layout, onScreen: async () => studio.current?.name ?? null };
}
