/**
 * A turn as the transcript lays it out (`activity.js`), stored or live.
 */

import { CLOSING_NOTE } from "agex-ts";
import { notesIn, notesOf, turnOpening } from "./notes.js";

/** @typedef {import("./activity.js").Item} Item */

/** @param {import("agex-ts").Message} message */
export const textOf = (message) => message.parts.map((p) => (p.kind === "text" ? p.text : "")).join("");

/** Each call's result, by call id: they come in the tool message after
 *  the reply that made the call.
 *  @param {import("agex-ts").Run} run */
export function resultsOf(run) {
    /** @type {Map<string, import("agex-ts").ToolResult>} */
    const out = new Map();
    for (const message of run.messages) {
        for (const part of message.parts) {
            if (part.kind === "tool_result") out.set(part.callId, part);
        }
    }
    return out;
}

/**
 * A stored run's reply: each call with its result, and a fold's band
 * after the message it ends at.
 *
 * @param {import("agex-ts").Run} run
 * @param {{ folds?: readonly import("@agex-ts/world").Fold[], replica?: boolean }} [opts]
 *   `replica`: a Hub's run, whose images are only what the record holds
 * @returns {Item[]}
 */
export function storedItems(run, { folds = [], replica = false } = {}) {
    const results = resultsOf(run);
    /** @type {Item[]} */
    const out = [];
    for (const message of run.messages.slice(turnOpening(run.messages).count)) {
        if (message.role === "assistant") {
            for (const part of message.parts) {
                if (part.kind === "thinking") out.push({ kind: "thinking", text: part.text });
                else if (part.kind === "text" && part.text.startsWith(CLOSING_NOTE)) out.push({ kind: "closing", text: part.text });
                else if (part.kind === "text") out.push({ kind: "text", text: part.text });
                else if (part.kind === "tool_call") {
                    const result = results.get(part.callId);
                    // what the person (or the mechanism) sent mid-turn rode this result
                    const { bare, notes } = result === undefined ? { bare: null, notes: [] } : notesIn(result.content);
                    out.push({
                        kind: "tool",
                        name: part.name,
                        args: { ...part.args },
                        // a call the run ended before answering has no result
                        result: bare,
                        isError: result?.isError ?? false,
                        images: replica ? (result?.images ?? []).map(({ mediaType, data }) => ({ mediaType, data })) : result?.images ?? [],
                    });
                    for (const n of notes) out.push({ kind: "note", from: n.kind, label: n.label, text: n.text });
                }
            }
        } else if (message.role === "user") {
            // what reached the agent mid-turn, in a message of its own after a round's results
            const notes = notesOf(textOf(message));
            if (notes === null) out.push({ kind: "note", from: "mechanism", label: "", text: textOf(message) });
            else for (const n of notes) out.push({ kind: "note", from: n.kind, label: n.label, text: n.text });
        }
        for (const fold of folds) if (fold.through === message.id) out.push({ kind: "folded", summary: fold.summary });
    }
    return out;
}

/** The running turn's reply so far.
 *  @param {readonly import("./live-parts.js").LivePart[]} parts
 *  @returns {Item[]} */
export function liveItems(parts) {
    return parts.flatMap((part) => {
        /** @type {Item[]} */
        const out = [];
        if (part.kind === "text" || part.kind === "thinking") out.push(part);
        // the notes a result carried show where they were delivered
        else if (part.kind === "tool") out.push({ ...part, result: part.result === null ? null : notesIn(part.result).bare, images: [] });
        else if (part.kind === "notes") for (const n of part.notes) out.push({ kind: "note", from: n.kind, label: n.label, text: n.text });
        else if (part.kind === "folded") out.push(part);
        return out;
    });
}
