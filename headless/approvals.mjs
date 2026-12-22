import { getDomain } from "tldts";
import { covered, isDomain, SITES_MAX } from "../src/lib/site-grants.js";
import { checkSite } from "./browser/sites.js";

/** What the owner is asked: sites for the tabs, a step that commits, or
 * their own hands on a tab (a login, a CAPTCHA).
 * @typedef {{ kind: "sites", hostOnly: false, domains: string[], why: string }
 *   | { kind: "confirm", hostOnly: false, step: string, tab: number, title: string, url: string }
 *   | { kind: "handoff", hostOnly: false, what: string, tab: number, title: string, url: string }} Asked */
/** A question, and its answer: null once cancelled.
 * @typedef {{ question: Asked & { id: string }, finish: (allowed: boolean | null) => void, answered: Promise<boolean | null> }} Pending */

const WHY_MAX = 200;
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
 * Only offer these controls to the authenticated owner.
 */
export class SiteApprovals {
    /** @type {Map<string, Pending>} */
    #pending = new Map();
    /** @type {Map<string, string[]>} */
    #allowed = new Map();
    #closed = false;
    /** @param {string} name */
    sites(name) {
        return [...(this.#allowed.get(name) ?? [])];
    }

    /** @type {Pick<import("../src/lib/hub/port-host.js").Controls, "approvals" | "answer">} */
    controls = {
        approvals: async (name) => {
            const entry = this.#pending.get(name);
            if (!entry) return [];
            return [structuredClone(entry.question)];
        },
        answer: async (name, id, allowed) => {
            if (typeof allowed !== "boolean") throw new Error("An approval requires a boolean answer.");
            const entry = this.#pending.get(name);
            if (!entry || entry.question.id !== id) throw new Error("No matching question.");
            entry.finish(allowed);
            return null;
        },
    };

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
                const allowed = await this.#ask(name, { kind: "sites", hostOnly: false, domains, why: want.why }, signal,
                    () => this.#allowed.set(name, [...have, ...domains]));
                if (allowed === null) return output("Site request cancelled.", true);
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
     * @param {string} name @param {Asked} asked @param {AbortSignal} [signal] */
    async #inTurn(name, asked, signal) {
        for (let before; (before = this.#pending.get(name));) {
            if (await before.answered === null) throw new Error("the question was cancelled");
        }
        const allowed = this.#closed || signal?.aborted ? null
            : await this.#ask(name, asked, signal);
        if (allowed === null) throw new Error("the question was cancelled");
        return allowed;
    }

    /** The owner's answer, or null if the question was cancelled. A yes
     * calls `grant` at once, before anything can withdraw it.
     * @param {string} name @param {Asked} asked @param {AbortSignal} [signal] @param {() => void} [grant] */
    #ask(name, asked, signal, grant) {
        const { promise, resolve } = /** @type {PromiseWithResolvers<boolean | null>} */ (Promise.withResolvers());
        const abort = () => finish(null);
        const finish = (/** @type {boolean | null} */ allowed) => {
            this.#pending.delete(name);
            signal?.removeEventListener("abort", abort);
            if (allowed) grant?.();
            resolve(allowed);
        };
        this.#pending.set(name, { question: { id: crypto.randomUUID(), ...asked }, finish, answered: promise });
        signal?.addEventListener("abort", abort, { once: true });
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
    }

    close() {
        this.#closed = true;
        for (const name of this.#pending.keys()) this.cancel(name);
        this.#allowed.clear();
    }
}
