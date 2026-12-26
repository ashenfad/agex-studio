/** The line a result gets when the studio's page was hidden during the call. */
export const HIDDEN_NOTE = "Note: the studio's tab was in the background during this test: animation frames were paused and timers slowed, so timing-based results may be wrong. Keep the studio window at least partly visible while testing.";

/**
 * Watch whether `doc` (the studio's page, which every app frame in it
 * follows) is hidden at any point until the function returned is
 * called, which stops watching and says whether it was. A hidden page
 * gets no animation frames, and its timers are slowed to about one a
 * second, so a test's timing then means little.
 *
 * @param {Document | undefined} [doc]
 * @returns {() => boolean}
 */
export function watchHidden(doc = globalThis.document) {
    if (doc === undefined) return () => false;
    let hidden = false;
    const look = () => {
        if (doc.visibilityState === "hidden") hidden = true;
    };
    look();
    doc.addEventListener("visibilitychange", look);
    return () => {
        look();
        doc.removeEventListener("visibilitychange", look);
        return hidden;
    };
}
