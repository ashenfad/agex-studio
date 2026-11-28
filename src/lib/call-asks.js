/**
 * What a call tells the persona about the asks of its session's agent
 * (`asks.svelte.js`): what waits on screen as one opens, and sites the
 * person allowed out loud (judged in `spoken-sites.js`). Keys, browser
 * steps to confirm and handoffs are answered on screen only.
 */

/** How long a request's step to confirm may run, told to the persona. */
const STEP_MAX = 200;

/** The sites, listed as spoken. @param {string[]} domains */
export function sitesWords(domains) {
    if (domains.length <= 1) return domains.join("");
    return `${domains.slice(0, -1).join(", ")} and ${domains.at(-1)}`;
}

/**
 * What the persona is told at once when the agent asks the person
 * something on screen.
 *
 * @param {{ kind: string } & Record<string, any>} ask
 * @param {{ byVoice?: boolean }} [options]  whether sites may be allowed out loud
 * @returns {string}
 */
export function askNote(ask, { byVoice = false } = {}) {
    switch (ask.kind) {
        case "key":
            return "The builder is asking for a key on screen. Tell the person to type it into the card there, and never to say it aloud.";
        case "sites": {
            const sites = sitesWords(Array.isArray(ask.domains) ? ask.domains : []);
            if (byVoice) {
                return `The builder is asking for permission to reach ${sites}. Tell the person they can allow a site by saying "allow" and its name, or answer the card on screen. The studio hears that answer itself: don't hand it off.`;
            }
            return `The builder is asking on screen for permission to reach ${sites}. Tell the person to answer the card there.`;
        }
        case "confirm": {
            const step = String(ask.step ?? "").trim();
            const clipped = step.length > STEP_MAX ? `${step.slice(0, STEP_MAX - 1)}…` : step;
            return `The builder is waiting for the person to confirm a step in the browser${clipped ? `: ${clipped}` : ""}. Tell them what it is, and that they confirm it on screen. Never confirm it for them.`;
        }
        case "handoff": {
            const what = String(ask.what ?? "").trim();
            return `The builder needs the person's hands in a browser tab${what ? `: ${what}` : ""}. Tell them the tab is in front, and to press Done on screen when they've finished.`;
        }
        case "go-on":
            return "The builder stopped working in its browser tabs because their debugging was cancelled. Tell the person to answer on screen whether it may go on.";
        default:
            return "The builder is asking something on screen. Tell the person to look at the screen.";
    }
}

/** What the persona is told when the person allowed sites out loud and
 *  no hand-off carried it. @param {string[]} domains */
export function allowedNote(domains) {
    return `The person allowed ${sitesWords(domains)} out loud, and the studio granted it: the builder goes on. Confirm it in a few words.`;
}

/** The answer to a hand-off that only allowed sites, which the studio
 *  did without the builder. @param {string[]} domains */
export function allowedAnswer(domains) {
    return `Done: the studio allowed ${sitesWords(domains)}, and the builder goes on.`;
}

/** What the builder is told beside the person's words, when a hand-off
 *  says more than allowing sites. @param {string[]} domains */
export function allowedAside(domains) {
    return `(The studio has already allowed ${sitesWords(domains)}.)`;
}

/** What the persona is told when the person takes back sites allowed
 *  out loud. @param {string[]} domains */
export function revokedNote(domains) {
    return `The person took back the builder's permission to reach ${sitesWords(domains)}.`;
}
