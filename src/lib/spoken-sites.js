/**
 * Sites allowed out loud ("allow github"), judged from the person's own
 * words, never by the persona or the agent. A line must name each site
 * it allows, with a verb that allows ("allow", "approve", "grant",
 * "permit"), and neither negate, ask (with or without its "?": "can I
 * allow all"), nor make an exception ("but",
 * "except", "excluding", "minus": an exception is the card's to make).
 * Or it allows them all, as the card's Allow button does: "allow all",
 * "allow them all", "approve everything", and nothing more. Said with a
 * site's name ("allow every Airbnb site"), "all" allows that site; with
 * anything else ("allow all of the rentals"), nothing: a blanket
 * approval fails closed.
 *
 * A site is named by its whole domain, or by its spoken name: the label
 * of its registrable domain before the public suffix, from the full
 * public suffix list (`tldts`), so a.co.il is "a" and myapp.github.io is
 * "myapp". A name two of the asked sites share (example.com and
 * example.org) names neither: those are allowed by their whole domains.
 *
 * Loaded only by a call that may hear such an answer, and by the card
 * that says what to say: the suffix list is large.
 */

import { getDomain, getDomainWithoutSuffix } from "tldts";

/** Private suffixes count (github.io is one): myapp.github.io is "myapp". */
const SUFFIXES = { allowPrivateDomains: true };

const ALLOWS = /\b(allow|allowed|approve|approved|grant|granted|permit|permitted)\b/;
/** Every site asked for, said as one, right after the verb: "allow all",
 *  "allow them all", "approve everything", "allow every site". Not "allow
 *  Airbnb, that's all". */
const ALL = /\b(allow|approve|grant|permit)\s+(them\s+|these\s+|those\s+|'em\s+)?(all|every|everything)\b/;
/** A question or a condition, which transcription may leave without its
 *  "?": a verb before its subject ("can I", "could you", "should we"),
 *  or a question's or a condition's word ("what", "how", "if"). */
const ASKS = /\b(can|could|should|shall|may|might|would|will|do|does|did|must)\s+(i|we|you|they|it|he|she)\b|\b(what|why|how|which|whether|if)\b/;
/** An exception, which only the card can make. */
const EXCEPT = /\b(except|excepting|excluding|exclude|minus|save|but|besides|apart|other than|without|unless|skip|skipping|omit|omitting|leave out|leaving out|instead)\b/;
const REFUSES = /\b(no|not|nope|never|deny|denied|refuse|block|stop|wait|cancel)\b|\b(don't|dont|doesn't|won't|can't|shouldn't|do not)\b|n't\b/;
/** Words a line may hold besides the sites and still only allow them:
 *  the verbs, assent, courtesy, fillers and the words that join them. */
const ALLOWING_WORDS = new Set(
    (
        "allow allowed approve approved grant granted permit permitted access " +
        "yes yeah yep yup ok okay sure fine good great please thanks thank go ahead " +
        "uh um umm er erm hmm mm " +
        "i you we can could let lets let's just now do it its it's them they that that's this those these " +
        "and also too both all every everything of the a an to for site sites website websites dot"
    ).split(" "),
);

/**
 * The name a site goes by when spoken: its registrable domain's label
 * before the public suffix ("github" for api.github.com, "bbc" for
 * bbc.co.uk); empty for one with none (localhost, an address).
 *
 * @param {string} domain
 * @returns {string}
 */
export function siteName(domain) {
    return (getDomainWithoutSuffix(domain, SUFFIXES) ?? "").toLowerCase();
}

/**
 * The spoken names of `domains` that each name one site: a name two
 * registrable domains share is left out.
 *
 * @param {string[]} domains
 * @returns {Map<string, string>}  by domain
 */
function namesOf(domains) {
    /** The registrable domains each name stands for. @type {Map<string, Set<string>>} */
    const sites = new Map();
    for (const domain of domains) {
        const name = siteName(domain);
        if (name === "") continue;
        const site = getDomain(domain, SUFFIXES) ?? domain;
        sites.set(name, (sites.get(name) ?? new Set()).add(site));
    }
    /** @type {Map<string, string>} */
    const out = new Map();
    for (const domain of domains) {
        const name = siteName(domain);
        if (name !== "" && sites.get(name)?.size === 1) out.set(domain, name);
    }
    return out;
}

/**
 * What the person can say to allow `domains`, one entry for each site:
 * its spoken name, or its whole domain where it has no name of its own.
 *
 * @param {string[]} domains
 * @returns {string[]}
 */
export function spokenNames(domains) {
    const names = namesOf(domains);
    return [...new Set(domains.map((domain) => names.get(domain) ?? domain))];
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
 * spoken name `name` (none for a site without a name of its own), each
 * as a word of its own. "notgithub.com" names neither github.com nor
 * GitHub.
 *
 * @param {string} said
 * @param {string} domain
 * @param {string | undefined} name
 */
function names(said, domain, name) {
    const tokens = said.split(/[^a-z0-9.-]+/).map((token) => token.replace(/^\.+|\.+$/g, ""));
    if (tokens.includes(domain.toLowerCase())) return true;
    if (name === undefined) return false;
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
    if (said === "" || said.endsWith("?") || ASKS.test(said)) return [];
    if (!ALLOWS.test(said) || REFUSES.test(said) || EXCEPT.test(said)) return [];
    const spoken = namesOf(domains);
    const named = domains.filter((domain) => names(said, domain, spoken.get(domain)));
    if (ALL.test(said)) {
        // every site only for a line that says nothing more; with names, those sites; anything else, nothing
        if (named.length === 0) return onlyAllows(said, []) ? [...domains] : [];
        return onlyAllows(said, named) ? named : [];
    }
    return named;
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
    const parts = domains.flatMap((domain) => [siteName(domain), ...domain.toLowerCase().split(".")]).filter((part) => part !== "");
    return said
        .split(/[^a-z0-9'-]+/)
        .filter((word) => word !== "")
        .every((word) => ALLOWING_WORDS.has(word) || parts.some((part) => part.includes(word)));
}
