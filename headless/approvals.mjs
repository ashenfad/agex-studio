import { getDomain } from "tldts";
import { covered, isDomain, SITES_MAX } from "../src/lib/site-grants.js";
import { checkSite } from "./browser/sites.js";

/** What the owner is asked: sites for the tabs, a step that commits, or
 * their own hands on a tab (a login, a CAPTCHA). `missed` sites were asked
 * for by a turn that has gone on without them.
 * @typedef {{ kind: "sites", hostOnly: false, domains: string[], why: string, missed?: true }
 *   | { kind: "confirm", hostOnly: false, step: string, tab: number, title: string, url: string }
 *   | { kind: "handoff", hostOnly: false, what: string, tab: number, title: string, url: string }} Asked */
/** The owner's answer: null once cancelled, and undefined when nobody gave
 * one, so that only a yes is ever true.
 * @typedef {boolean | null | undefined} Answer */
/** A question, and its answer. `heard` starts its wait afresh.
 * @typedef {{ question: Asked & { id: string }, finish: (answer: Answer) => void, answered: Promise<Answer>, heard: () => void }} Pending */

const WHY_MAX = 200;
/** How long a turn nobody started waits for an answer: enough for an owner
 * who is there to see the card and sign in to a site. */
const PATIENCE_MS = 10 * 60_000;
/** The most missed requests kept for a session, the latest. */
const MISSED_MAX = 10;
/** @returns {import("@agex-ts/world").ToolOutput} */
const output = (/** @type {string} */ text, isError = false) => ({ text, isError, images: [] });

// Accept bare domains only. Preserve a requested www. prefix since removing
// it expands the grant. Disallow public suffixes, including private ones.
/** @param {{ domains?: unknown, why?: unknown }} args */
function requested(args) {
    if (!Array.isArray(args?.domains) || !args.domains.length || args.domains.length > SITES_MAX ||
        Object.keys(args).some((key) => key !== "domains" && key !== "why")) {
        throw new Error(`Ask for 1–${SITES_MAX} domains and give a reason in why.`);
    }
    const why = typeof args.why === "string" ? args.why.trim() : "";
    if (!why || why.length > WHY_MAX) throw new Error(`Give a reason in why (1–${WHY_MAX} characters).`);
    /** @type {string[]} */
    const domains = [];
    for (const input of args.domains) {
        const domain = typeof input === "string" ? input.trim().toLowerCase() : "";
        if (!isDomain(domain) || !getDomain(domain, { allowPrivateDomains: true })) {
            throw new Error("Expected a site domain like example.org, without a scheme, port, path or wildcard.");
        }
        checkSite(new URL(`https://${domain}/`), [domain]);
        if (!domains.includes(domain)) domains.push(domain);
    }
    return { domains, why };
}

/**
 * What a session's agent asks the owner: sites for the managed browser's
 * tabs, and a yes to each step there that commits. The sites last as long
 * as this. Hold the tool on the Hub while Spokes come and go. A restart
 * retires every question and site. Recovery must ask again even if the
 * transcript records a yes.
 *
 * A question in a turn the owner started waits until it's answered. In one
 * that began by itself it waits `patience`, and the rest of that turn's
 * don't wait once one has gone unanswered. Sites it asked for can still be
 * allowed, for later turns. A step or a handoff can't: its page has moved on.
 * Only offer these controls to the authenticated owner.
 */
export class SiteApprovals {
    /** @type {Map<string, Pending>} */
    #pending = new Map();
    /** @type {Map<string, string[]>} */
    #allowed = new Map();
    /** Sites asked for that nobody answered about, oldest first.
     * @type {Map<string, (Extract<Asked, { kind: "sites" }> & { id: string })[]>} */
    #missed = new Map();
    /** Sessions in a turn nobody started, and whether a question of its
     * went unanswered. @type {Map<string, { missed: boolean }>} */
    #unattended = new Map();
    #patience;
    #closed = false;

    /** @param {{ patience?: number }} [options] `patience`, in milliseconds, is for tests */
    constructor({ patience = PATIENCE_MS } = {}) {
        this.#patience = patience;
    }

    /** @param {string} name */
    sites(name) {
        return [...(this.#allowed.get(name) ?? [])];
    }

    /** @type {Pick<import("../src/lib/hub/port-host.js").Controls, "approvals" | "answer">} */
    controls = {
        approvals: async (name) => {
            const entry = this.#pending.get(name);
            const missed = this.#missed.get(name) ?? [];
            return structuredClone([...(entry ? [entry.question] : []), ...missed]);
        },
        answer: async (name, id, allowed) => {
            if (typeof allowed !== "boolean") throw new Error("An approval requires a boolean answer.");
            const entry = this.#pending.get(name);
            const missed = this.#missed.get(name)?.find((question) => question.id === id);
            if (entry?.question.id === id) entry.finish(allowed);
            else if (!missed) throw new Error("No matching question.");
            else if (allowed) this.#allow(name, missed.domains);
            else this.#forgetMissed(name, (question) => question === missed);
            this.heard(name);
            return null;
        },
    };

    /** A turn of the session's begins, `unattended` if nobody started it.
     * @param {string} name @param {boolean} unattended */
    begin(name, unattended) {
        if (unattended) this.#unattended.set(name, { missed: false });
        else this.#unattended.delete(name);
    }

    /** The owner is at the session: its questions wait afresh.
     * @param {string} name */
    heard(name) {
        const turn = this.#unattended.get(name);
        if (turn) turn.missed = false;
        this.#pending.get(name)?.heard();
    }

    /** @param {string} name @param {string[]} domains */
    #allow(name, domains) {
        const have = this.sites(name);
        const now = [...have, ...domains.filter((d) => !covered(have, d))];
        this.#allowed.set(name, now);
        this.#forgetMissed(name, (question) => question.domains.every((d) => covered(now, d)));
    }

    /** @param {string} name @param {(question: Extract<Asked, { kind: "sites" }>) => boolean} which */
    #forgetMissed(name, which) {
        const rest = (this.#missed.get(name) ?? []).filter((question) => !which(question));
        if (rest.length) this.#missed.set(name, rest);
        else this.#missed.delete(name);
    }

    /** Add to top-level sessions alongside the managed browser's tools.
     * A summary gives the call table a row for a lost or cancelled call.
     * Keep the tool attached to its turn while waiting for the owner.
     * @param {string} name @returns {import("@agex-ts/world").Tool} */
    tool(name) {
        return {
            name: "request_sites",
            description: "Ask the owner to allow the listed domains and their subdomains in this session's browser tabs, which are signed in only where the owner has signed in there. Give a short reason. All requested sites share one decision. Ask again after a Hub restart.",
            parameters: {
                type: "object", required: ["domains", "why"], additionalProperties: false,
                properties: {
                    domains: { type: "array", items: { type: "string" }, minItems: 1, maxItems: SITES_MAX },
                    why: { type: "string", minLength: 1, maxLength: WHY_MAX },
                },
            },
            summary: () => "request site access",
            call: async (args, { signal } = {}) => {
                if (this.#closed || signal?.aborted) return output("Site request cancelled.", true);
                if (name.includes(".")) return output("Ask the parent session to request site access.", true);
                if (this.#pending.has(name)) return output("A question to the owner is already pending.", true);
                let want;
                try {
                    want = requested(args);
                } catch (error) {
                    return output(error.message, true);
                }
                const have = this.sites(name);
                const domains = want.domains.filter((d) => !covered(have, d));
                if (!domains.length) return output("These sites are already allowed.");
                // This one asks for them again.
                this.#forgetMissed(name, (question) => question.domains.every((d) => covered(domains, d)));
                const allowed = await this.#ask(name, { kind: "sites", hostOnly: false, domains, why: want.why }, signal);
                if (allowed === null) return output("Site request cancelled.", true);
                if (allowed === undefined) {
                    return output(`Nobody answered, so ${domains.join(", ")} can't be opened now. Carry on without, and say in your reply what you couldn't reach. The owner can still allow it for later turns.`);
                }
                return output(`Owner ${allowed ? "allowed" : "declined"} ${domains.join(", ")} and their subdomains.`);
            },
        };
    }

    /** Ask the owner whether the agent may take `step`, one that commits
     * (book, pay, send), on a page of the session's: true for yes.
     * @param {string} name @param {{ step: string, tab: number, title: string, url: string }} question
     * @param {AbortSignal} [signal] */
    confirm(name, { step, tab, title, url }, signal) {
        return this.#inTurn(name, { kind: "confirm", hostOnly: false, step, tab, title, url }, signal);
    }

    /** Ask the owner to do `what` in a tab themselves: true once they say
     * it's done, false if they skip it.
     * @param {string} name @param {{ what: string, tab: number, title: string, url: string }} question
     * @param {AbortSignal} [signal] */
    handoff(name, { what, tab, title, url }, signal) {
        return this.#inTurn(name, { kind: "handoff", hostOnly: false, what, tab, title, url }, signal);
    }

    /** A second question waits for the first to be answered.
     * @param {string} name @param {Exclude<Asked, { kind: "sites" }>} asked @param {AbortSignal} [signal] */
    async #inTurn(name, asked, signal) {
        for (let before; (before = this.#pending.get(name));) {
            if (await before.answered === null) throw new Error("the question was cancelled");
        }
        const allowed = this.#closed || signal?.aborted ? null
            : await this.#ask(name, asked, signal);
        if (allowed === null) throw new Error("the question was cancelled");
        if (allowed === undefined) {
            throw new Error(asked.kind === "confirm"
                ? `nobody answered, so this step wasn't taken: ${asked.step}. Don't take it another way. Carry on without it, and say in your reply what is left for the owner to decide`
                : `nobody answered, so this wasn't done: ${asked.what}. Carry on without this tab's site if you can, and say in your reply what it needs from the owner`);
        }
        return allowed;
    }

    /** The owner's answer. A yes to sites allows them at once, before
     * anything can withdraw it.
     * @param {string} name @param {Asked} asked @param {AbortSignal} [signal] */
    #ask(name, asked, signal) {
        const { promise, resolve } = /** @type {PromiseWithResolvers<Answer>} */ (Promise.withResolvers());
        const question = { id: crypto.randomUUID(), ...asked };
        const turn = this.#unattended.get(name);
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let late;
        const abort = () => finish(null);
        const finish = (/** @type {Answer} */ answer) => {
            clearTimeout(late);
            this.#pending.delete(name);
            signal?.removeEventListener("abort", abort);
            if (answer && question.kind === "sites") this.#allow(name, question.domains);
            resolve(answer);
        };
        const miss = () => {
            turn.missed = true;
            // The same id, so an answer on its way still counts.
            if (question.kind === "sites") {
                this.#missed.set(name, [...(this.#missed.get(name) ?? []), { ...question, missed: /** @type {const} */ (true) }].slice(-MISSED_MAX));
            }
            finish(undefined);
        };
        const heard = () => {
            clearTimeout(late);
            if (turn) late = setTimeout(miss, this.#patience);
        };
        this.#pending.set(name, { question, finish, answered: promise, heard });
        signal?.addEventListener("abort", abort, { once: true });
        if (turn?.missed) miss();
        else heard();
        return promise;
    }

    /** @param {string} name */
    cancel(name) {
        this.#pending.get(name)?.finish(null);
    }

    /** @param {string} name */
    forget(name) {
        this.cancel(name);
        this.#allowed.delete(name);
        this.#missed.delete(name);
        this.#unattended.delete(name);
    }

    close() {
        this.#closed = true;
        for (const name of this.#pending.keys()) this.cancel(name);
        this.#allowed.clear();
        this.#missed.clear();
    }
}
