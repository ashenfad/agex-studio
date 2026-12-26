/**
 * What a session's turns did with its delegates' answers, so that a turn
 * stopped or undone gives back the ones it read: for local Studio's
 * sessions (`ChatSession`) and a Hub's alike. An undo gives back the notes
 * other sessions left too.
 */

import { noteParts, renderAnswer } from "@agex-ts/world";
import { notesIn, notesOf, openingNotes, turnOpening } from "./notes.js";
import { senderOf } from "./peers.js";
import { PLANE } from "./store.js";

/** @typedef {import("agex-ts").Run} Run */
/** @typedef {import("@agex-ts/world").Answer} Answer */

/**
 * A session's record of its delegates' answers. `parts` gives its
 * workspace, inbox and call table as they are now, null while closed.
 */
export class DelegateAnswers {
    #parts;
    #name;
    /** The answers the turn running has collected through `sessions`
     *  (taken back from the inbox, to be read in the call's result).
     *  @type {Answer[]} */
    #collected = [];
    /** The notes the last undo gave back, for a redo to take back.
     *  @type {string[]} */
    #givenBack = [];

    /** @param {string} name @param {() => { ws: import("@agex-ts/world").Workspace | null, inbox: import("@agex-ts/world").Inbox | null, calls: import("@agex-ts/world").CallTable | null }} parts */
    constructor(name, parts) {
        this.#name = name;
        this.#parts = parts;
    }

    /** A turn starts. */
    begin() {
        this.#collected = [];
    }

    /** The turn running collected `answer` (`CollectingSessions.onCollect`).
     *  @param {Answer} answer */
    async collect(answer) {
        this.#collected.push(answer);
        // A pipe or redirect can hide every byte of an answer. Record
        // the read alongside its turn so undo never parses shell text.
        const { ws } = this.#parts();
        const run = ws?.currentTurn?.runId;
        if (!run || !ws || answer.branch === null) return;
        const plane = ws.plane(PLANE);
        const key = `collected/${run}`;
        // Resume uses the same run id but starts a fresh #collected.
        // Read the committed prefix and any pending writes in this turn.
        const previous = await plane.get(key);
        const started = answer.provenance.started;
        const read = { name: answer.branch, started: typeof started === "number" ? started : null };
        plane.set(key, [...(Array.isArray(previous) ? previous : []), read]);
    }

    /**
     * Unsay `cut`, the runs an undo takes away: the calls and delegates
     * they started stop, and the agent is never told of them; the answers
     * they read are queued again for the turns that replace them, until a
     * redo takes them back. Redo doesn't say the calls again.
     *
     * @param {readonly Run[]} cut
     */
    async unsay(cut) {
        this.#givenBack = [];
        const { ws, calls } = this.#parts();
        if (calls === null || cut.length === 0) return;
        const plane = ws?.plane(PLANE);
        const owed = [];
        for (const run of cut) {
            const reads = /** @type {{ name: string, started: number | null }[] | null | undefined} */ (await plane?.get(`collected/${run.runId}`));
            if (reads) owed.push(...reads);
        }
        await calls.unsay(cut.map((run) => run.runId));
        for (const name of answersRead(cut, this.#name)) owed.push({ name, started: null });
        this.#givenBack = await this.#redeliver(owed);
        const { inbox } = this.#parts();
        for (const { label, text } of peerNotesRead(cut)) {
            const note = await inbox?.put(text, { kind: "event", label, passive: true });
            if (note) this.#givenBack.push(note.id);
        }
    }

    /**
     * Give back the answers the turn just ended collected through
     * `sessions` that the conversation doesn't show. A `sessions result`,
     * or an ask that waited, takes the answer's note back from the inbox
     * and hands the model the answer in its result; a stop that came as
     * the call returned cut that result off, so no turn has read the
     * answer. One the conversation shows, from this turn or an earlier
     * one, stays read. Only a turn stopped or failed cuts a call off.
     *
     * @param {readonly Run[]} runs the conversation, the turn's run in it
     * @param {import("@agex-ts/world").RunStatus} status how the turn ended
     */
    async handBack(runs, status) {
        const collected = this.#collected;
        this.#collected = [];
        if (status === "completed") return;
        const owed = collected.filter((answer) => answer.branch !== null && !answerShown(runs, answer));
        if (owed.length === 0) return;
        try {
            await this.#redeliver(
                owed.map((answer) => {
                    const started = answer.provenance.started;
                    return { name: /** @type {string} */ (answer.branch), started: typeof started === "number" ? started : null };
                }),
            );
        } catch (e) {
            console.warn(`${this.#name}: couldn't give back the answers a stopped turn collected:`, e);
        }
    }

    /** Take back the answers the last undo gave back that still wait:
     *  one a turn has read since stays read. */
    async takeBack() {
        const given = this.#givenBack;
        this.#givenBack = [];
        const { inbox } = this.#parts();
        for (const id of given) {
            try {
                await inbox?.withdraw(id);
            } catch (e) {
                console.warn(`${this.#name}: couldn't take back an answer an undo gave back:`, e);
            }
        }
    }

    /**
     * Queue again the answers `owed` names, which the conversation as it
     * stands never read: each a delegate's full name and when the run
     * that answered started (an answer's `provenance.started`), or null
     * for the delegate's latest run. One whose ask was unsaid too is left
     * alone, and so is one running or still waiting to be read. The ids
     * of the notes queued.
     *
     * @param {readonly { name: string, started: number | null }[]} owed
     * @returns {Promise<string[]>}
     */
    async #redeliver(owed) {
        const { calls, inbox } = this.#parts();
        /** @type {string[]} */
        const queued = [];
        if (calls === null || inbox === null || owed.length === 0) return queued;
        const [rows, children, pending] = await Promise.all([calls.calls(), calls.children(), inbox.pending()]);
        const waiting = new Set(pending.map((note) => note.call));
        /** @type {Map<string, import("@agex-ts/world").Call>} */
        const runs = new Map();
        for (const { name, started } of owed) {
            if (children.get(name)?.unsaid !== false) continue;
            const mine = rows.filter((call) => call.child === name);
            const row = started === null ? mine.at(-1) : mine.find((call) => call.started === started);
            if (row === undefined || row.state === "running" || row.quiet || waiting.has(row.id)) continue;
            runs.set(row.id, row);
        }
        for (const row of [...runs.values()].sort((a, b) => a.started - b.started)) {
            try {
                const { text, label, answer } = noteParts(row, row.state === "done" ? await calls.output(row.id) : null);
                queued.push((await inbox.put(text, { kind: "mechanism", label, call: row.id, answer })).id);
            } catch (e) {
                // the others still go back
                console.warn(`${this.#name}: couldn't queue ${row.child}'s answer again:`, e);
            }
        }
        return queued;
    }
}

/** The notes other sessions left that `runs` read, as they opened or with
 *  a tool's result. @param {readonly Run[]} runs */
function peerNotesRead(runs) {
    return runs.flatMap((run) => {
        const { text } = turnOpening(run.messages);
        const later = run.messages.slice(1).flatMap(({ role, parts }) =>
            role === "user" ? parts.flatMap((part) => (part.kind === "text" && notesOf(part.text)) || []) : []);
        return [...(openingNotes(text ?? "")?.notes ?? []), ...later].filter((note) => note.kind === "event" && senderOf(note.label) !== null);
    });
}

/**
 * The delegates whose answers `runs` read, by their full names: the
 * notes delivered to them (in a message of their own, opening a woken
 * turn, or, in older records, with a tool's result) and the answers a
 * `sessions result` returned.
 *
 * @param {readonly Run[]} runs
 * @param {string} session the session the runs are of, whose delegates' names a model may give short
 */
export function answersRead(runs, session) {
    /** @type {Set<string>} */
    const names = new Set();
    /** @param {readonly { kind: string, label: string }[] | null} notes */
    const take = (notes) => {
        for (const note of notes ?? []) {
            const m = /^delegate (\S+)$/.exec(note.label);
            if (note.kind === "mechanism" && m !== null) names.add(/** @type {string} */ (m[1]));
        }
    };
    for (const run of runs) {
        for (const message of run.messages) {
            for (const part of message.parts) {
                if (part.kind === "text" && message.role === "user") {
                    take(notesOf(part.text));
                    take(notesIn(part.text).notes);
                } else if (part.kind === "tool_result") {
                    take(notesIn(typeof part.content === "string" ? part.content : "").notes);
                } else if (part.kind === "tool_call" && part.name === "sessions") {
                    const args = /** @type {Record<string, unknown>} */ (part.args ?? {});
                    if (args.action === "result" && typeof args.name === "string" && args.name !== "") {
                        names.add(args.name.startsWith(`${session}.`) ? args.name : `${session}.${args.name}`);
                    }
                }
            }
        }
    }
    return names;
}

/**
 * Whether `runs` show `answer`: a tool's result (a `sessions result`, an
 * ask that waited) or a note delivered to them that holds it, as the
 * agent was given it.
 *
 * @param {readonly Run[]} runs
 * @param {import("@agex-ts/world").Answer} answer
 */
export function answerShown(runs, answer) {
    const rendered = renderAnswer(answer).trim();
    const label = `delegate ${answer.branch}`;
    /** @param {readonly { label: string, text: string }[] | null} notes */
    const holds = (notes) => (notes ?? []).some((note) => note.label === label && note.text.includes(rendered));
    for (const run of runs) {
        for (const message of run.messages) {
            for (const part of message.parts) {
                if (part.kind === "tool_result") {
                    const content = typeof part.content === "string" ? part.content : "";
                    if (content.includes(rendered) || holds(notesIn(content).notes)) return true;
                } else if (part.kind === "text" && message.role === "user") {
                    if (holds(notesOf(part.text)) || holds(notesIn(part.text).notes)) return true;
                }
            }
        }
    }
    return false;
}
