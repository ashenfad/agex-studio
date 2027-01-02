/**
 * `say`, a tool of the studio's while a call with the live persona runs:
 * something for the person to hear, which the persona tells them in its
 * own words. The agent's reply stays whole, for the screen and the
 * record; this is the spoken side, so it is short, plain English, with
 * nothing that only reads well (code, paths, addresses). What breaks
 * that is refused, saying why, so the agent says it again another way;
 * the rest is made speakable as the bridge's other words are (a number
 * like a phone number, said in an append, can end the call).
 */

import { NO_CALL, liveCall, speakable } from "./persona-bridge.js";

/** The most the agent may say at once. */
export const SAY_MAX = 600;

/** What the tool says it does, naming the voice on the call. @param {string} name */
export const sayDescription = (name) =>
    `Have ${name}, the assistant on the person's voice call, tell them something, in its own words. ` +
    "Use this to answer spoken questions and report requested results in a sentence or two of plain English. Your final reply stays on screen. " +
    "While watching, speak only when a cue or correction helps. " +
    "No code, file paths, addresses or long numbers: those are for your reply, on screen.";

/**
 * Why `text` can't be said as it is, or null.
 *
 * @param {string} text
 * @returns {string | null}
 */
export function unsayable(text) {
    if (text.trim() === "") return "text: what the person should hear, a sentence or two.";
    if (text.length > SAY_MAX) return `Too long to say (${text.length} characters, at most ${SAY_MAX}): say the gist in a sentence or two, and leave the details to your reply.`;
    if (text.includes("```")) return "Code isn't spoken: say what it does, and leave the code to your reply.";
    if (/https?:\/\/|www\./i.test(text) || /\b[\w-]+\/[\w./-]*\.[a-z][a-z0-9]{0,4}\b/i.test(text)) {
        return "Paths and addresses aren't spoken: name the thing (\"the main page\", \"the docs site\"), and leave where it is to your reply.";
    }
    if (/(?!\p{Script=Latin})\p{L}/u.test(text)) return "The call is in English only: say it in English, and leave other writing to your reply.";
    return null;
}

/**
 * The tool, for `session`'s turns while a call runs with the voice `name`.
 *
 * @param {import("./persona-bridge.js").BridgeSession} session
 * @param {string} [name]
 * @param {(words: string) => string | Promise<string>} [speak]  has the voice say them; what to tell the agent
 */
export function sayTool(session, name = "the voice", speak = (words) => liveCall.bridge?.speak(session, words) ?? NO_CALL) {
    return {
        name: "say",
        description: sayDescription(name),
        parameters: {
            type: "object",
            properties: {
                text: { type: "string", description: "What the person should hear." },
            },
            required: ["text"],
        },
        /**
         * @param {Record<string, unknown>} args
         * @returns {Promise<import("@agex-ts/world").ToolOutput>}
         */
        async call(args) {
            const text = typeof args.text === "string" ? args.text : "";
            const why = unsayable(text);
            if (why !== null) return { text: why, images: [], isError: true };
            return { text: await speak(speakable(text)), images: [], isError: false };
        },
    };
}
