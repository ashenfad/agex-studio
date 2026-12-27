// The screenshots a fold covers, as thumbnails. The model is no longer
// sent them, and they are most of what a device downloads of a long
// session.
import { CONVERSATION_RUN_PREFIX, FOLD_PREFIX, inForce } from "@agex-ts/world";
import { THUMBNAILS } from "../src/lib/hub/workspace.js";
import { foldedMessages, smallerRun } from "../src/lib/snapshot.js";

/**
 * Thumbnails for the tools' images the fold in force covers. Null when
 * there is no fold, or it is `done`, the one they were last made for.
 * `through` names this one. `commit` puts them in place, in a commit of
 * their own, with nothing else at work in `ws`. It answers false, and
 * writes nothing, when the session has moved to where they don't fit.
 *
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {{ done: string | null, shrinking: import("./chromium/index.js").Runner["shrinking"], stopped: () => boolean }} options
 */
export async function thumbnailFolded(ws, { done, shrinking, stopped }) {
    const from = ws.head;
    const folds = await ws.compaction.folds();
    if (!folds.length || folds.at(-1)?.through === done) return null;
    const runs = [.../** @type {Map<string, { messages: any[] }>} */ (await ws.conversation.runs())]
        .filter(([, body]) => Array.isArray(body?.messages));
    const bodies = runs.map(([, body]) => body);
    const fold = inForce(folds, bodies.flatMap(body => body.messages.map(message => message?.id)));
    if (!fold || fold.through === done) return null;

    const folded = foldedMessages(bodies, folds);
    /** @type {Map<string, unknown>} */
    const smaller = new Map();
    await shrinking(async ({ thumbnail }) => {
        for (const [id, body] of runs) {
            const small = await smallerRun(body, message => {
                if (stopped()) throw new Error("Stopped");
                return folded.has(message?.id) ? thumbnail : undefined;
            }, true);
            if (small !== body) smaller.set(CONVERSATION_RUN_PREFIX + id, small);
        }
    });

    return {
        through: fold.through,
        async commit() {
            if (!smaller.size) return true;
            const { repo } = ws.store;
            if (ws.uncommitted) return false;
            const { removed, modified } = await repo.diff(from, ws.head);
            if ([...removed, ...modified].some(key => smaller.has(key) || key.startsWith(FOLD_PREFIX))) return false;
            const tree = await repo.worktree(ws.session);
            for (const [key, body] of smaller) tree.set(key, body);
            await tree.commit({ info: { tool: THUMBNAILS }, onMoved: "raise" });
            await ws.refresh();
            return true;
        },
    };
}
