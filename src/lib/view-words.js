/**
 * The `view` tool as an agent has it, apart from the page it changes: a
 * Hub's agent runs far from the person's screen.
 */

/** @typedef {import("./layout.svelte.js").View} View */

/** The views, as the tool names them. @type {View[]} */
export const VIEWS = ["chat", "split", "app"];

export const VIEW_DESCRIPTION =
    "Change what the person sees, while they're on a voice call: `chat` (the chat alone), `split` (the app beside the chat) or `app` (the app alone, full screen). " +
    'Use it when they ask ("show me the app full screen", "back to the chat"), and when you\'ve made something they can see that isn\'t on screen: show the app beside the chat. ' +
    "It changes only this session's view, while the person is looking at it.";

/**
 * The tool, over `show`, which changes the view and says what came of it.
 *
 * @param {import("@agex-ts/world").Workspace | null} ws
 * @param {(view: View, hasApp: boolean) => Promise<{ text: string, isError: boolean }>} show
 */
export function viewToolOver(ws, show) {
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
            const view = /** @type {View} */ (args.show);
            if (!VIEWS.includes(view)) return { text: `show: one of ${VIEWS.join(", ")}.`, images: [], isError: true };
            return { ...(await show(view, await hasEntry(ws))), images: [] };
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
