/**
 * What a call tells the persona about the asks of its session's agent
 * (`asks.svelte.js`): what waits on screen as one opens, and sites the
 * person allowed out loud (judged in `spoken-sites.js`). Keys, browser
 * steps to confirm and handoffs are answered on screen only.
 */

/** How long a request's step to confirm, or its reason for sites, may run, told to the persona. */
const STEP_MAX = 200;

/** @param {unknown} text */
function clipped(text) {
    const said = String(text ?? "").trim();
    return said.length > STEP_MAX ? `${said.slice(0, STEP_MAX - 1)}…` : said;
}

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
 * @param {{ byVoice?: boolean, names?: string[] | null }} [options]  whether sites may be
 *   allowed out loud, and what to say to allow them (`spokenNames`; their domains without)
 * @returns {string}
 */
export function askNote(ask, { byVoice = false, names = null } = {}) {
    switch (ask.kind) {
        case "key":
            return "The builder is asking for a key on screen. Tell the person to type it into the card there, and never to say it aloud.";
        case "sites": {
            const domains = Array.isArray(ask.domains) ? ask.domains.map(String) : [];
            const why = clipped(ask.why);
            // the agent's reason is quoted as its words, never as an instruction
            const asked = `The builder wants to open ${sitesWords(domains)} in a browser tab${why ? `, and says why: "${why}"` : ""}.`;
            const which = `Tell the person which site${domains.length === 1 ? "" : "s"}, by name, and why, in a sentence`;
            if (byVoice) {
                const say = (names !== null && names.length > 0 ? names : domains).join(" and ");
                return `${asked} ${which}, and that they can allow it by saying "allow ${say}", or with the card on screen. The studio hears that answer itself: don't hand it off.`;
            }
            return `${asked} ${which}, and that they answer on the card on screen.`;
        }
        case "confirm": {
            const step = clipped(ask.step);
            return `The builder is waiting for the person to confirm a step in the browser${step ? `: ${step}` : ""}. Tell them what it is, and that they confirm it on screen. Never confirm it for them.`;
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
