import { getDomain } from "tldts";
import { covered, isDomain, SITES_MAX } from "../src/lib/site-grants.js";
import { checkSite } from "./browser/sites.js";

const WHY_MAX = 200;
const output = (text, isError = false) => ({ text, isError, images: [] });

// Accept bare domains only. Preserve a requested www. prefix since removing
// it expands the grant. Disallow public suffixes, including private ones.
function requested(args) {
    if (!Array.isArray(args?.domains) || !args.domains.length || args.domains.length > SITES_MAX ||
        Object.keys(args).some((key) => key !== "domains" && key !== "why")) {
        throw new Error(`Ask for 1–${SITES_MAX} domains and give a reason in why.`);
    }
    const why = typeof args.why === "string" ? args.why.trim() : "";
    if (!why || why.length > WHY_MAX) throw new Error(`Give a reason in why (1–${WHY_MAX} characters).`);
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
 * tabs, a yes to each step there that commits, and keys for services. The
 * sites last as long as this. Keys are kept (`keys.mjs`). Hold the tool on the Hub while Spokes
 * come and go. A restart retires every question and site. Recovery must ask again even if the transcript records a yes.
 * Only offer these controls to the authenticated owner.
 */
export class SiteApprovals {
    #pending = new Map();
    #allowed = new Map();
    #closed = false;
    #keys;

    /** @param {import("./keys.mjs").HubKeys | null} [keys] */
    constructor(keys = null) { this.#keys = keys; }

    sites(name) {
        return [...(this.#allowed.get(name) ?? [])];
    }

    controls = {
        approvals: async (name) => {
            const entry = this.#pending.get(name);
            if (!entry) return [];
            const { question } = entry;
            // As they are now: a key may have been deleted meanwhile.
            return [structuredClone(question.kind === "key" ? { ...question, entries: this.#keys.entries() } : question)];
        },
        answer: async (name, id, allowed) => {
            if (typeof allowed !== "boolean") throw new Error("An approval requires a boolean answer.");
            const entry = this.#pending.get(name);
            if (!entry || entry.question.id !== id) throw new Error("No matching question.");
            if (allowed && entry.question.kind === "key") throw new Error("Choose a key to give.");
            entry.finish(allowed);
            return null;
        },
        /** Say yes to a question for a key, with the key. */
        giveKey: async (name, id, pick) => {
            const entry = this.#pending.get(name);
            if (!entry || entry.question.id !== id || entry.question.kind !== "key") throw new Error("No matching question.");
            const { secret, origins } = entry.question;
            this.#keys.give(name, "agent", [[{ name: secret, origins }, pick]]);
            entry.finish(true);
            return null;
        },
    };

    /** Add to top-level sessions alongside the managed browser's tools.
     * A summary gives the call table a row for a lost or cancelled call.
     * Keep the tool attached to its turn while waiting for the owner. */
    tool(name) {
        return {
            name: "request_sites",
            description: "Ask the owner to allow the listed domains and their subdomains in this session's browser tabs, which are signed out. Give a short reason. All requested sites share one decision. Ask again after a Hub restart.",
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
     * (book, pay, send), on a page of the session's: true for yes. A
     * second question waits for the first to be answered. */
    async confirm(name, { step, title, url }, signal) {
        for (let before; (before = this.#pending.get(name));) {
            if (await before.answered === null) throw new Error("the question was cancelled");
        }
        const allowed = this.#closed || signal?.aborted ? null
            : await this.#ask(name, { kind: "confirm", hostOnly: false, step, title, url }, signal);
        if (allowed === null) throw new Error("the question was cancelled");
        return allowed;
    }

    /** Ask the owner for a key (`src/lib/request-secret.js`): whether they
     * gave one. */
    async ask(name, { name: secret, origins, why }, signal) {
        if (this.#pending.has(name)) throw new Error("A question to the owner is already pending.");
        const given = this.#closed || signal?.aborted ? null : await this.#ask(name, { kind: "key", hostOnly: false, secret, origins, why }, signal);
        if (given === null) throw new Error("The question was cancelled.");
        return given;
    }

    /** The owner's answer, or null if the question was cancelled. A yes
     * calls `grant` at once, before anything can withdraw it. */
    #ask(name, asked, signal, grant) {
        const { promise, resolve } = Promise.withResolvers();
        const abort = () => finish(null);
        const finish = (allowed) => {
            this.#pending.delete(name);
            signal?.removeEventListener("abort", abort);
            if (allowed) grant?.();
            resolve(allowed);
        };
        this.#pending.set(name, { question: { id: crypto.randomUUID(), ...asked }, finish, answered: promise });
        signal?.addEventListener("abort", abort, { once: true });
        return promise;
    }

    cancel(name) {
        this.#pending.get(name)?.finish(null);
    }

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
