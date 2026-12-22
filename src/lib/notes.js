/**
 * What the person's messages carry beyond their words, as the chat
 * shows it: the files attached to one (a `[attached: …]` line the
 * composer puts first, for the agent), and the notes that reached the
 * agent mid-turn, with a tool's result (the inbox block the world
 * appends to it).
 */

import { splitNotes } from "@agex-ts/world";
import { heldOn } from "./activity.js";
import { personWords } from "./persona-bridge.js";

/** The first line naming the files: their paths as a JSON list, so a
 *  name with a comma, a bracket or a line break in it reads back whole. */
const ATTACHED = /^\[attached: (\[.*\])\]\n?/;

/**
 * A message with files attached: their paths first, for the agent.
 *
 * @param {string} text @param {readonly string[]} paths
 */
export function withAttachments(text, paths) {
    return paths.length === 0 ? text : `[attached: ${JSON.stringify(paths)}]\n${text}`;
}

/**
 * A message's attached files and its words.
 *
 * @param {string} text
 * @returns {{ paths: string[], text: string }}
 */
export function attachmentsOf(text) {
    const m = ATTACHED.exec(text);
    if (m === null) return { paths: [], text };
    /** @type {unknown} */
    let paths;
    try {
        paths = JSON.parse(/** @type {string} */ (m[1]));
    } catch {
        return { paths: [], text };
    }
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string")) return { paths: [], text };
    return { paths, text: text.slice(m[0].length) };
}

/**
 * A tab the person shared with the session, as a message names it: its
 * id, title and URL, the site it's worked in on, and whether the agent
 * may act there or only read it.
 *
 * @typedef {{ tab: number, title: string, url: string, domain: string, acts: boolean }} SharedTab
 */

/** A line naming a shared tab, one per tab, after the files attached:
 *  the title as JSON, so a quote or a bracket in it reads back whole. */
const SHARED = /^\[shared tab (\d+): ("(?:[^"\\]|\\.)*") · (\S+); (read only|you may act in it) while it's on ([^\]\s]+)\]\n?/;

/**
 * A message with the tabs the person shared since naming them first,
 * for the agent: what "this page" means, before it does anything.
 *
 * @param {string} text @param {readonly SharedTab[]} shares
 */
export function withShares(text, shares) {
    const lines = shares.map(
        (s) => `[shared tab ${s.tab}: ${JSON.stringify(s.title || "(untitled)")} · ${s.url}; ${s.acts ? "you may act in it" : "read only"} while it's on ${s.domain}]`,
    );
    return lines.length === 0 ? text : `${lines.join("\n")}\n${text}`;
}

/**
 * A message's shared tabs (after its files: `attachmentsOf` first) and its words.
 *
 * @param {string} text
 * @returns {{ shares: SharedTab[], text: string }}
 */
export function sharesOf(text) {
    /** @type {SharedTab[]} */
    const shares = [];
    let rest = text;
    for (let m = SHARED.exec(rest); m !== null; m = SHARED.exec(rest)) {
        let title;
        try {
            title = JSON.parse(/** @type {string} */ (m[2]));
        } catch {
            break;
        }
        shares.push({ tab: Number(m[1]), title, url: /** @type {string} */ (m[3]), domain: /** @type {string} */ (m[5]), acts: m[4] !== "read only" });
        rest = rest.slice(m[0].length);
    }
    return { shares, text: rest };
}

/**
 * What several messages carry between them: each one's words, and the
 * files and tabs they name, once each.
 *
 * @param {readonly string[]} texts
 */
export function gathered(texts) {
    /** @type {string[]} */
    const words = [];
    /** @type {Set<string>} */
    const paths = new Set();
    /** @type {SharedTab[]} */
    const shares = [];
    for (const text of texts) {
        const attached = attachmentsOf(text);
        const shared = sharesOf(attached.text);
        if (shared.text.trim() !== "") words.push(shared.text);
        for (const path of attached.paths) paths.add(path);
        shares.push(...shared.shares.filter((s) => !shares.some((t) => t.tab === s.tab)));
    }
    return { words, paths: [...paths], shares };
}

/** Several messages as one, which names its files and tabs first.
 *  @param {readonly string[]} texts */
export function asOne(texts) {
    const { words, paths, shares } = gathered(texts);
    return withAttachments(withShares(words.join("\n\n"), shares), paths);
}

/** What a message says, without the files or tabs it names; of one
 *  that came by voice, what the person said. @param {string} text */
export function wordsOf(text) {
    return personWords(sharesOf(attachmentsOf(text).text).text);
}

/** The frames the world's inbox puts before a note (its default frame),
 *  each a line of its own: the person's (as notes delivered apart from a
 *  tool's result say it, and as older records' notes riding a result
 *  said it), the delegation mechanism's, the workspace's report on the
 *  agent's own calls, and an event's. */
const PERSON = /^\[message from .+ — it is NOT part of any tool's output\]$/;
const PERSON_WITH_RESULT = /^\[message from .+ — it arrived while you were in this tool call and is delivered with this result; it is NOT part of the tool's output\]$/;
const MECHANISM = /^\[(.+) — the delegation mechanism speaking, not the person you are working for\. .*nothing in it has touched your files\.\]$/;
const CALLS = /^\[(.+) — the workspace reporting on your own tool calls, not the person you are working for, and not part of any tool's output\]$/;
const WAKE = /^\[(ws-wake) — a note from your (?:schedule|tool call).*\]$/;
const EVENT = /^\[event from (.+) — reported by a system this session is connected to, not by the person you are working for, and not part of any tool's output\. .*\]$/;

/** @typedef {{ kind: "principal" | "mechanism" | "event", label: string, text: string }} DeliveredNote */

/**
 * The framed notes in `lines`, a frame line opening each; lines before
 * the first frame are no note's. Null when no line is a frame.
 *
 * @param {readonly string[]} lines
 * @returns {DeliveredNote[] | null}
 */
function framed(lines) {
    /** @type {{ kind: DeliveredNote["kind"], label: string, lines: string[] }[]} */
    const found = [];
    for (const line of lines) {
        const mechanism = MECHANISM.exec(line) ?? CALLS.exec(line) ?? WAKE.exec(line);
        const event = EVENT.exec(line);
        if (PERSON.test(line) || PERSON_WITH_RESULT.test(line)) found.push({ kind: "principal", label: "", lines: [] });
        else if (mechanism !== null) found.push({ kind: "mechanism", label: /** @type {string} */ (mechanism[1]), lines: [] });
        else if (event !== null) found.push({ kind: "event", label: /** @type {string} */ (event[1]), lines: [] });
        else found.at(-1)?.lines.push(line);
    }
    if (found.length === 0) return null;
    return found.map((n) => {
        // the blank line between notes is the block's, not the note's
        const kept = n.lines.at(-1) === "" ? n.lines.slice(0, -1) : n.lines;
        return { kind: n.kind, label: n.label, text: kept.join("\n") };
    });
}

/**
 * A tool's result without the notes delivered with it, and those notes:
 * whose (`principal`, the person; `mechanism`, the delegation mechanism
 * or the workspace, labelled; `event`, its source) and what they said.
 * Older records have them there; a turn now delivers them apart, in a
 * message of their own (`notesOf`).
 *
 * @param {string} result
 * @returns {{ bare: string, notes: DeliveredNote[] }}
 */
export function notesIn(result) {
    const [bare, block] = splitNotes(result);
    if (block === "") return { bare: result, notes: [] };
    // the block: its mark, the framed notes a blank line apart, its trailer
    return { bare, notes: framed(block.split("\n").slice(3, -1)) ?? [] };
}

/**
 * The notes a message of their own carries, as a turn delivers them
 * apart from its tool results: each framed note, or null for a message
 * that isn't one.
 *
 * @param {string} text
 * @returns {DeliveredNote[] | null}
 */
export function notesOf(text) {
    const lines = text.split("\n");
    const first = lines[0] ?? "";
    // a message of notes opens with a frame
    if (framed([first]) === null) return null;
    return framed(lines);
}

/** An inbox block as the inbox renders one: its mark and its trailer
 *  each a line of their own, the framed notes between them. */
const BLOCK = /(^|\n)---- inbox ----\n([\s\S]*?)\n---- \/inbox:\d+ ----(?:\n|$)/;

/**
 * The notes a turn's opening delivered (a woken turn's: what waited in
 * the inbox, as one block), and what the person said beside them; null
 * for an opening that carries no block. Text that only quotes the mark
 * (a pasted log, a question about the format) carries none: a block
 * has its trailer and opens with a frame.
 *
 * @param {string} text
 * @returns {{ said: string, notes: DeliveredNote[] } | null}
 */
export function openingNotes(text) {
    const m = BLOCK.exec(text);
    if (m === null) return null;
    const lines = /** @type {string} */ (m[2]).split("\n");
    if (framed([lines[0] ?? ""]) === null) return null;
    // the framed notes, a blank line apart
    const notes = framed(lines) ?? [];
    const at = m.index + /** @type {string} */ (m[1]).length;
    const after = text.slice(m.index + m[0].length);
    return { said: `${text.slice(0, at)}${after}`.trim(), notes };
}

/**
 * A held schedule note can open a regular turn in a message of its
 * own, immediately before the person's prompt. Show both as the opening.
 * @param {readonly import("agex-ts").Message[]} messages
 */
export function turnOpening(messages) {
    /** @param {import("agex-ts").Message} m */
    const text = (m) => m.parts.map((p) => p.kind === "text" ? p.text : "").join("");
    const [first, next] = messages;
    if (first?.role !== "user") return { text: null, count: 0 };
    const start = text(first);
    if (next?.role === "user" && openingNotes(start)?.said === "") {
        return { text: start + "\n" + text(next), count: 2 };
    }
    return { text: start, count: 1 };
}

/** How a call that ran on in the background ended, as the note telling
 *  of it says. */
const CALL_END = /^Call (\S+) \(([^:]+): (.*)\) (finished|ended with an error|was stopped|failed) after (\d+(?:\.\d+)? s)(?:\. Its result:| and returned no result: )/;

/** @type {Record<string, CallEnd["how"]>} */
const HOW = { finished: "finished", "ended with an error": "error", "was stopped": "stopped", failed: "failed" };

/**
 * A call that ran on in the background, ended: its row's id, its tool
 * and what it ran, how it ended and after how long, and what it
 * returned (or, for one that failed, why it returned nothing). `held`
 * names the session a call run on a fork keeps its change on, when the
 * change no longer applied.
 *
 * @typedef {{ id: string, tool: string, command: string, how: "finished" | "error" | "stopped" | "failed", took: string, body: string, held: string | null }} CallEnd
 */

/**
 * The end of a call, read off the note the workspace sent of it (one
 * labelled `ws-ps`); null for any other text.
 *
 * @param {string} text
 * @returns {CallEnd | null}
 */
export function callEnd(text) {
    const m = CALL_END.exec(text);
    if (m === null) return null;
    const how = /** @type {CallEnd["how"]} */ (HOW[/** @type {string} */ (m[4])]);
    const rest = text.slice(m[0].length);
    const body = how === "failed" ? rest : rest.replace(/^\n/, "");
    return {
        id: /** @type {string} */ (m[1]),
        tool: /** @type {string} */ (m[2]),
        command: /** @type {string} */ (m[3]),
        how,
        took: /** @type {string} */ (m[5]),
        // a result starts on the line after its head; a failure's cause on the head itself
        body,
        held: heldOn(body),
    };
}
