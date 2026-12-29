import { PLANE } from "./store.js";

/**
 * The commit turn `runId` began at, which undoing it goes back to. Throws
 * when that can't be opened any more: old history is let go of.
 *
 * @param {import("@agex-ts/world").Workspace} ws
 * @param {string} runId
 */
export async function turnStart(ws, runId) {
    const turn = /** @type {{ before?: string } | null} */ (await ws.plane(PLANE).get(`turns/${runId}`));
    if (!turn?.before) throw new Error("This turn’s starting point isn’t recorded, so it can’t be undone.");
    if ((await ws.store.repo.getCommit(turn.before)).expired) throw new Error("This turn is too old to undo.");
    return turn.before;
}
