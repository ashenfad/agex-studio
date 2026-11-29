/**
 * What this device just did to the sync repo's sessions: moved one to
 * the trash, brought one back, or emptied the trash. Each change is laid
 * over what the repo says until the repo says the same, or for
 * `RECENT_MS` at most. GitHub's list of branches can lag behind a change
 * just made, and a sweep that read it then would bring back a session
 * just deleted, or a trash just emptied.
 */

/** How long a change of this device's is laid over the repo's word, at most. */
export const RECENT_MS = 2 * 60 * 1000;

/**
 * Where a change put a session: in the trash, out of it, or deleted for
 * good from it.
 *
 * @typedef {"trash" | "live" | "gone"} Where
 */

export class RecentChanges {
    /** @type {Map<string, { where: Where, at: number }>} */
    #changes = new Map();

    /**
     * Session `name` was put `where` just now.
     *
     * @param {string} name
     * @param {Where} where
     * @param {number} [now]
     */
    note(name, where, now = Date.now()) {
        this.#changes.set(name, { where, at: now });
    }

    /**
     * Lays the changes over the repo's sessions, `live` and `archived` by
     * name (changed in place). A change the repo agrees with, or one too
     * old, is let go.
     *
     * @template T
     * @param {Map<string, T>} live
     * @param {Map<string, T>} archived
     * @param {number} [now]
     */
    apply(live, archived, now = Date.now()) {
        for (const [name, { where, at }] of this.#changes) {
            // emptied, a session is in neither: a list still showing it live
            // lags behind its move to the trash too (its names are unique)
            const agrees =
                where === "trash"
                    ? !live.has(name) && archived.has(name)
                    : where === "live"
                      ? live.has(name) && !archived.has(name)
                      : !live.has(name) && !archived.has(name);
            if (agrees || now - at > RECENT_MS) {
                this.#changes.delete(name);
                continue;
            }
            if (where === "trash") {
                const entry = live.get(name);
                live.delete(name);
                if (entry !== undefined && !archived.has(name)) archived.set(name, entry);
            } else if (where === "live") {
                const entry = archived.get(name);
                archived.delete(name);
                if (entry !== undefined && !live.has(name)) live.set(name, entry);
            } else {
                live.delete(name);
                archived.delete(name);
            }
        }
    }
}
