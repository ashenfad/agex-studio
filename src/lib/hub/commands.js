import { NotSent } from "../session.svelte.js";
import { sendFailure } from "./contract.js";

/**
 * Admission belongs to the individual say call. Two identical prompts
 * can start a turn and join it as a note, even across tabs.
 *
 * @param {(name: string) => import("../session.svelte.js").ChatSession | undefined} opened
 * @returns {{
 *   send(name: string, prompt: string, tracked?: boolean): Promise<import("./contract.js").SendResult>,
 *   stop(name: string): Promise<void>
 * }}
 */
export function turnCommands(opened) {
    /** @param {string} name */
    function target(name) {
        const session = opened(name);
        if (!session) return "the session isn't open";
        if (session.readonly) return "Delegate sessions are read-only.";
        return session;
    }
    return {
        async send(name, prompt, tracked = false) {
            try {
                const session = target(name);
                if (typeof session === "string") return sendFailure("not-sent", session);

                // say waits for settlement for its existing callers. A Spoke
                // can stop the turn as soon as its prompt is admitted.
                return await new Promise((resolve, reject) => {
                    // A tracked send waits for this call's own RunStarted.
                    // Admission alone doesn't identify the run. If the stream
                    // fails before then, a retry would be unsafe.
                    session.say(prompt, (id) => {
                        if (id !== null) resolve({ type: "queued", id });
                        else if (!tracked) resolve({ type: "started" });
                    }, (runId) => resolve({ type: "started", runId })).then(() => {
                        resolve(sendFailure("error", "turn ended without a run ID"));
                    }, reject);
                });
            } catch (error) {
                return sendFailure(error instanceof NotSent ? "not-sent" : "error", error);
            }
        },
        async stop(name) {
            const session = target(name);
            if (typeof session === "string") throw new Error(session);
            session.cancel();
        },
    };
}
