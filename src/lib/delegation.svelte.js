/**
 * Delegation in this page: `delegates.js`, with its runs kept where the
 * page can see them. The strip shows what each delegate is doing, and
 * the chat session open on one follows its turns.
 */

import { dbHost } from "./agent-db.js";
import { dbRestores } from "./db-restore.svelte.js";
import { DelegateRunner, doingOf, keepEvent } from "./delegates.js";
import { sessionMedia } from "./image-compact.js";
import { fullImages } from "./media-read.js";

/** What a running delegate is doing now, by session name, for the strip.
 *  @type {Record<string, string>} */
export const doing = $state({});

/** How a delegate's turn opened (its brief and task, or the answers
 *  that woke it), by session name, while that turn runs: for a view of
 *  it opened mid-turn. @type {Record<string, string>} */
export const openings = {};

/** A delegate's turn so far, by session name, while that turn runs:
 *  its events, a text's or a thought's deltas run together. What a view
 *  of it opened mid-turn replays, so it shows the turn from its start.
 *  A delegate between turns (waiting on its own delegates' answers) has
 *  none: a view opened then reads its turns from the record.
 *  @type {Record<string, import("@agex-ts/world").TurnEvent[]>} */
export const turnSoFar = {};

/** @typedef {import("@agex-ts/world").TurnEvent} TurnEvent */
/** @typedef {{ begin: (prompt: string) => void, opened: (text: string) => void, observe: (event: TurnEvent) => void, observed: () => Promise<void> }} Observer */
/**
 * What the page's runner needs from the studio: `DelegateHost`'s, and
 * the chat session open on a delegate, if one is.
 *
 * @typedef {Pick<import("./delegates.js").DelegateHost, "agent" | "tools" | "toolOptions" | "hold" | "allowance"> & { observe: (name: string) => Observer | undefined }} RunnerHost
 */

/** Runs the delegates of the session on `ws`, streaming their turns: to
 *  `doing` for the strip, and to the chat session open on a delegate. */
export class StudioRunner extends DelegateRunner {
    /** @param {import("@agex-ts/world").Workspace} ws @param {RunnerHost} host @param {string | null} [schedule] */
    constructor(ws, host, schedule = null) {
        super(ws, {
            agent: host.agent,
            tools: host.tools,
            toolOptions: host.toolOptions,
            hold: host.hold,
            allowance: host.allowance,
            follow: (session) => follow(session, host),
            // its tools' images by reference, as its parent's are
            media: () => sessionMedia({ store: fullImages }),
            scheduledDb: () => dbHost({ allowRestore: false }),
        }, schedule);
    }
}

/** @param {string} session @param {RunnerHost} host @returns {import("./delegates.js").Follower} */
function follow(session, host) {
    doing[session] = "starting";
    return {
        begin(prompt) {
            openings[session] = prompt;
            turnSoFar[session] = [];
            host.observe(session)?.begin(prompt);
        },
        opened(text) {
            openings[session] = text;
            host.observe(session)?.opened(text);
        },
        event(event) {
            const now = doingOf(event);
            if (now !== null) doing[session] = now;
            // kept first: a view opened now replays it with the rest
            keepEvent((turnSoFar[session] ??= []), event);
            host.observe(session)?.observe(event);
        },
        async ended() {
            // the turn is over: a view opened from here reads it from the record
            delete openings[session];
            delete turnSoFar[session];
            // a restore of the app's database it asked about goes unanswered
            dbRestores.cancel(session);
            await host.observe(session)?.observed();
        },
        close() {
            delete doing[session];
            delete openings[session];
            delete turnSoFar[session];
        },
    };
}
