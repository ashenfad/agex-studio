/**
 * What a call's voice is told about its session as the call starts: a
 * few spoken sentences on where the session stands, so the person is met
 * with "the timer you asked for is done" and not a stranger's hello.
 *
 * Facts come from the code, always right: the session's title, whether
 * it is new, and what a turn running now is doing. The rest is one small
 * request on the person's model, as a session's title is: over the
 * latest fold's summary, the conversation's tail and the end of the
 * last call the session kept, written for a listener (what is being built, where it stands, what was last asked
 * and what came of it, what is pending). It is not a turn: nothing is
 * committed and the workspace is not held. It is kept in the page for
 * the session's head, so calling straight back costs nothing. A new
 * session asks nothing of the model; a model that fails or is slow
 * leaves the person's last request and the agent's last words instead.
 */

import { thinkingOptions } from "agex-ts";
import { buildModel, thinkingOf } from "./model.js";
import { openingNotes, turnOpening, wordsOf } from "./notes.js";
import { lastReply } from "./notify.js";
import { doingWords, speakable } from "./persona-bridge.js";
import { getSettings, isConfigured } from "./settings.js";
import { transcriptText } from "./titles.js";

/** How long the model may take before the recap goes without it. */
export const RECAP_TIMEOUT_MS = 20_000;
/** How much of the conversation's tail the model reads, in characters. */
const TAIL_LIMIT = 6000;
/** How much of the latest fold's summary it reads. */
const FOLD_LIMIT = 3000;
/** How much of the end of the last call it reads, in lines. */
const CALL_LINES = 12;
/** How many sessions' recaps the page keeps. */
const CACHE_SIZE = 8;

export const NEW_SESSION = "This session is new: nothing has been asked or built in it yet.";

const RECAP_PROMPT =
    "You brief a voice assistant who is about to talk with a person about their work session in agex studio, where an AI agent (the builder) makes apps and other work for them. " +
    "From the transcript, write two to four short sentences the assistant can say or draw on: what is being built, where it stands, what the person last asked and what came of it, and anything left pending. " +
    "Plain spoken English: no code, file paths, web addresses, lists or markdown. Answer with the sentences and nothing else.";

/**
 * What a recap reads of a session (a `ChatSession` has it).
 *
 * @typedef {object} RecapSession
 * @property {string} name
 * @property {string} title
 * @property {readonly import("agex-ts").Run[]} runs
 * @property {readonly { summary: string }[]} folds
 * @property {boolean} busy
 * @property {readonly { kind: string, name?: string, args?: Record<string, unknown> }[]} live
 * @property {{ head: string } | null} ws
 * @property {() => Promise<import("./persona-call.svelte.js").CallRecord | null>} [lastCall]
 */

/**
 * A recap: what the voice is told, and whether the session is new.
 *
 * @typedef {{ fresh: boolean, text: string }} Recap
 */

/**
 * The facts of a session, from the code.
 *
 * @param {RecapSession} session
 * @returns {{ title: string, fresh: boolean, working: string | null }}
 */
export function factsOf(session) {
    const tool = [...session.live].reverse().find((part) => part.kind === "tool");
    return {
        title: session.title || "a new session",
        fresh: session.runs.length === 0 && !session.busy,
        working: session.busy ? (tool?.name ? doingWords(tool.name, tool.args) : "working") : null,
    };
}

/**
 * What the model reads: the latest fold's summary, the conversation's
 * tail, then the end of the last call (what was said on it, not what the
 * studio told the voice).
 *
 * @param {RecapSession} session
 * @param {import("./persona-call.svelte.js").CallRecord | null} [call]
 */
export function recapInput(session, call = null) {
    const tail = transcriptText(session.runs, TAIL_LIMIT);
    const fold = session.folds.at(-1)?.summary.trim() ?? "";
    const input = fold === "" ? tail : `Earlier, in summary:\n${fold.slice(0, FOLD_LIMIT)}\n\nThe conversation since:\n${tail}`;
    const said = (call?.lines ?? []).filter((line) => line.who !== "note").slice(-CALL_LINES);
    if (said.length === 0) return input;
    const lines = said.map((line) => `${line.who === "you" ? "person" : "assistant"}: ${line.text}`).join("\n");
    return `${input}\n\nThe end of the last voice call about this session:\n${lines}`;
}

/**
 * A recap without the model: the person's last request and the agent's
 * last words.
 *
 * @param {RecapSession} session
 */
export function fallbackSummary(session) {
    for (const run of [...session.runs].reverse()) {
        const { text } = turnOpening(run.messages);
        if (text === null) continue;
        const asked = speakable(wordsOf(openingNotes(text)?.said ?? text)).slice(0, 200);
        if (asked === "") continue;
        const reply = speakable(lastReply(run)).slice(0, 200);
        return `The person last asked: "${asked}"${reply ? `, and the builder answered: "${reply}"` : ""}.`;
    }
    return "Nothing the person asked is in the record yet.";
}

/**
 * What the voice is told: the facts and the summary.
 *
 * @param {ReturnType<typeof factsOf>} facts
 * @param {string} summary
 */
export function briefing(facts, summary) {
    if (facts.fresh) return NEW_SESSION;
    const now = facts.working === null ? "" : ` The builder is ${facts.working} right now.`;
    return `About the session "${facts.title}": ${summary}${now}`;
}

/**
 * The model's few sentences on a session, made speakable.
 *
 * @param {any} model  an AI SDK language model (the provider spec)
 * @param {string} input
 * @param {{ thinking?: boolean | string }} [opts]  the person's thinking setting
 * @returns {Promise<string>}
 */
export async function summarize(model, input, { thinking = false } = {}) {
    // little thought: the person's setting, at most low
    const effort = thinking === false ? false : "low";
    const out = await model.doGenerate({
        prompt: [
            { role: "system", content: RECAP_PROMPT },
            { role: "user", content: [{ type: "text", text: input }] },
        ],
        reasoning: effort === false ? "none" : effort,
        providerOptions: thinkingOptions(String(model.provider ?? "").split(".")[0] ?? "", effort),
        maxOutputTokens: 2000,
    });
    const text = (out.content ?? [])
        .filter((/** @type {any} */ p) => p.type === "text")
        .map((/** @type {any} */ p) => p.text)
        .join("");
    return speakable(text);
}

/** The model's summaries, by session and head. @type {Map<string, string>} */
const summaries = new Map();

/** Forget the summaries kept (for tests). */
export function forgetRecaps() {
    summaries.clear();
}

/**
 * @template T
 * @param {Promise<T>} promise @param {number} ms
 * @returns {Promise<T>}
 */
function within(promise, ms) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("the recap took too long")), ms);
        promise.then(
            (value) => (clearTimeout(timer), resolve(value)),
            (error) => (clearTimeout(timer), reject(error)),
        );
    });
}

/**
 * The recap of `session`.
 *
 * @param {RecapSession} session
 * @param {{ model?: any, thinking?: boolean | string, timeoutMs?: number }} [opts]  no model: the fallback
 * @returns {Promise<Recap>}
 */
export async function recapFor(session, { model, thinking = false, timeoutMs = RECAP_TIMEOUT_MS } = {}) {
    const facts = factsOf(session);
    if (facts.fresh) return { fresh: true, text: NEW_SESSION };
    const key = `${session.name}@${session.ws?.head ?? ""}`;
    let summary = summaries.get(key);
    if (summary === undefined && model !== undefined) {
        const call = (await session.lastCall?.().catch(() => null)) ?? null;
        summary = (await within(summarize(model, recapInput(session, call), { thinking }), timeoutMs).catch(() => "")) || undefined;
        if (summary !== undefined) {
            summaries.set(key, summary);
            // the oldest go first
            while (summaries.size > CACHE_SIZE) summaries.delete(/** @type {string} */ (summaries.keys().next().value));
        }
    }
    return { fresh: false, text: briefing(facts, summary ?? fallbackSummary(session)) };
}

/**
 * The recap of `session`, on the person's model as the settings have it
 * (none set, or the scripted one, which turns read from: the fallback).
 *
 * @param {RecapSession} session
 */
export function recapNow(session) {
    const s = getSettings(session.name);
    if (!isConfigured(s) || s.accessMode === "scripted") return recapFor(session);
    return recapFor(session, { model: buildModel(s, { session: session.name }), thinking: thinkingOf(s) });
}
