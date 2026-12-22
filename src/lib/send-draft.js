import { errorText } from "./errors.js";
import { withAttachments, withShares } from "./notes.js";

/**
 * Keep the originating composer even if selection changes during admission.
 * Only a confirmed refusal puts the text, files and shared tabs back.
 * @param {Pick<import("./session-view.js").ChatView, "send">} spoke
 * @param {import("./session-view.js").SessionView} session
 * @param {import("./shared-tabs.svelte.js").SharedTabs} [shares] what this browser's sessions were told of
 */
export async function sendDraft(spoke, session, shares) {
    const tabs = session.sharedTabs;
    const message = withAttachments(withShares(session.draft.trim(), tabs), session.attached);
    session.composerProblem = "";
    session.draft = "";
    session.attached = [];
    session.sharedTabs = [];
    shares?.told(session.name, tabs);
    try {
        const result = await spoke.send(message);
        if (result.type === "not-sent") {
            shares?.untell(session.name, tabs);
            session.unsend(message);
        }
        if (result.type === "not-sent" || result.type === "error") session.composerProblem = result.message;
    } catch (e) {
        session.composerProblem = errorText(e);
    }
}
