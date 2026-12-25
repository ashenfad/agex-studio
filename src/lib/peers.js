/**
 * What a session's agent can do with the other sessions here, in this
 * browser and on a Hub: find them (`ws-sessions directory`) and leave one
 * a note (`ws-sessions send`). A note starts nothing: it waits in the
 * other session's inbox and opens its next turn, so the person is shown
 * what waits.
 *
 * Only a session the person made has these. Its delegates and schedules
 * don't.
 */

/** @typedef {Pick<import("./store.js").SessionInfo, "name" | "title">} SessionRow */

/** A note another session left: `from` is that session's name.
 *  @typedef {{ id: string, from: string, text: string }} PeerNote */

/** How the world labels a note by the session that sent it. */
const SENDER = /^session (\S+)$/;

/** The session that left a note labelled `label`, or null for one no
 *  session sent. @param {string} label */
export function senderOf(label) {
    return SENDER.exec(label)?.[1] ?? null;
}

/**
 * The tool options that let a session's agent reach the others.
 * `sessions` lists the sessions here, newest first, as they are when a
 * command runs.
 *
 * @param {() => readonly SessionRow[] | Promise<readonly SessionRow[]>} sessions
 * @returns {Required<Pick<import("@agex-ts/world").ToolOptions, "sessionDirectory" | "sendTo">>}
 */
export function peerOptions(sessions) {
    const made = async () => (await sessions()).filter(({ name }) => !name.includes("."));
    return {
        sessionDirectory: async () => (await made()).map(({ name, title }) => ({ session: name, title: title || null })),
        sendTo: async () => (await made()).map(({ name }) => name),
    };
}

/** The notes other sessions left among `pending`, oldest first.
 *  @param {readonly import("@agex-ts/world").Note[]} pending @returns {PeerNote[]} */
export function peerNotes(pending) {
    return pending.flatMap(({ id, label, text, passive }) => {
        const from = passive ? senderOf(label) : null;
        return from === null ? [] : [{ id, from, text }];
    });
}

/** Whether a note another session left waits in `name`'s inbox.
 *  @param {import("@agex-ts/world").Store} store @param {string} name */
export async function hasPeerNotes(store, name) {
    const inbox = store.inbox(name);
    try {
        return peerNotes(await inbox.pending()).length > 0;
    } finally {
        inbox.close();
    }
}
