/**
 * What a call does about the asks of its session's agent (`asks.svelte.js`):
 * what the persona is told when one opens, so the person hears that
 * something waits on screen, and the agent's request for sites answered
 * out loud ("allow github").
 *
 * A spoken answer is judged here, from the person's own words, never by
 * the persona or the agent: it must name each site it allows, with a verb
 * that allows ("allow", "approve", "grant", "permit"), and neither negate
 * nor ask. Keys, browser steps to confirm and handoffs are answered on
 * screen only.
 */

/** How long a request's step to confirm may run, told to the persona. */
const STEP_MAX = 200;

/** Suffixes of two labels, under which a site's name is the label before them. */
const TWO_PART = new Set(["co.uk", "org.uk", "ac.uk", "gov.uk", "com.au", "net.au", "org.au", "co.nz", "co.jp", "co.kr", "co.in", "co.za", "com.br", "com.cn", "com.mx", "com.sg"]);

const ALLOWS = /\b(allow|allowed|approve|approved|grant|granted|permit|permitted)\b/;
/** Words a line may hold besides the sites and still only allow them:
 *  the verbs, assent, courtesy, fillers and the words that join them. */
const ALLOWING_WORDS = new Set(
    (
        "allow allowed approve approved grant granted permit permitted access " +
        "yes yeah yep yup ok okay sure fine good great please thanks thank go ahead " +
        "uh um umm er erm hmm mm " +
        "i you we can could let lets let's just now do it its it's them they that that's this those these " +
        "and also too both all the a an to for site sites website websites dot"
    ).split(" "),
);
const REFUSES = /\b(no|not|nope|never|deny|denied|refuse|block|stop|wait|cancel)\b|\b(don't|dont|doesn't|won't|can't|shouldn't|do not)\b|n't\b/;

/**
 * The name a site goes by when spoken: its domain's label before the
 * public suffix ("github" for api.github.com, "bbc" for bbc.co.uk).
 *
 * @param {string} domain
 * @returns {string}
 */
export function siteName(domain) {
    const labels = domain.toLowerCase().split(".").filter((label) => label !== "");
    if (labels.length < 2) return labels[0] ?? "";
    const suffix = labels.length > 2 && TWO_PART.has(labels.slice(-2).join(".")) ? 2 : 1;
    return labels[labels.length - suffix - 1];
}

/**
 * The person's words as compared: lower case, "dot" read as ".", curly
 * quotes straightened.
 *
 * @param {string} text
 */
function heard(text) {
    return text
        .toLowerCase()
        .replace(/[‘’]/g, "'")
        .replace(/\s+dot\s+/g, ".")
        .replace(/\s*\.\s*(?=[a-z])/g, ".");
}

/**
 * Whether the person's words name `domain`: the whole domain, or its
 * spoken name, each as a word of its own. "notgithub.com" names neither
 * github.com nor GitHub.
 *
 * @param {string} said
 * @param {string} domain
 */
function names(said, domain) {
    const tokens = said.split(/[^a-z0-9.-]+/).map((token) => token.replace(/^\.+|\.+$/g, ""));
    if (tokens.includes(domain.toLowerCase())) return true;
    const name = siteName(domain);
    if (name === "") return false;
    const words = said.split(/[^a-z0-9-]+/).filter((word) => word !== "");
    if (words.includes(name)) return true;
    // a name heard as two or three words ("y combinator"), which join to it exactly
    for (let i = 0; i < words.length; i++) {
        for (let n = 2; n <= 3 && i + n <= words.length; n++) if (words.slice(i, i + n).join("") === name) return true;
    }
    return false;
}

/**
 * The sites of `domains` that the person's line `text` allows: those it
 * names, when it says to allow and neither negates nor asks. None
 * otherwise.
 *
 * @param {string} text
 * @param {string[]} domains  the sites the open request asks for
 * @returns {string[]}
 */
export function voiceApproval(text, domains) {
    const said = heard(text).trim();
    if (said === "" || said.endsWith("?")) return [];
    if (!ALLOWS.test(said) || REFUSES.test(said)) return [];
    return domains.filter((domain) => names(said, domain));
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

/**
 * Whether the person's line `text`, which allowed `domains`, says only
 * that: every word one of the sites (or part of one's name), or one of
 * allowing's own words. Anything else ("and make it blue") is a request
 * for the agent.
 *
 * @param {string} text
 * @param {string[]} domains
 */
export function onlyAllows(text, domains) {
    let said = heard(text);
    for (const domain of domains) said = said.split(domain.toLowerCase()).join(" ");
    const names = domains.flatMap((domain) => [siteName(domain), ...domain.toLowerCase().split(".")]).filter((name) => name !== "");
    return said
        .split(/[^a-z0-9'-]+/)
        .filter((word) => word !== "")
        .every((word) => ALLOWING_WORDS.has(word) || names.some((name) => name.includes(word)));
}
