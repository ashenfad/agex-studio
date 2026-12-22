/**
 * What the person allowed on this device: the apps from elsewhere that may
 * run on their model and key, and the sites each session's agent may open.
 *
 * An app allowed the model (`models`) may run its calls on it until that is
 * revoked. An agent's sites (`agentSites`, under `agent:<session>`) are the
 * domains its browser tabs may load, each with its subdomains (see
 * `site-grants.js`): a fork's agent has its parent's, a delegate its top
 * session's, and a session forgotten takes them.
 *
 * It is kept in this device's `localStorage`, under a key of its own, and
 * nowhere else: not synced, not bundled, not published, and not in any
 * app's storage. Apps run on another origin, so can't read it.
 */

import { checkDomains, covered, isDomain } from "./site-grants.js";
import { readLocalJson, writeLocalJson } from "./local.js";

/** Where it is kept: under the name it had when it held keys too. */
export const STORAGE_KEY = "agex-studio-vault";

/**
 * @typedef {Record<string, true>} ModelGrants the apps allowed the
 *   model, by app key
 * @typedef {Record<string, string[]>} AgentSites agent key, then the
 *   domains its tabs may load
 */

/**
 * Who a session's app is to its grants:
 *
 * - `gist:<owner>/<id>`, an app opened from a gist, so its new
 *   versions (each a session of its own) keep its grants;
 * - `bundle:<head>`, one opened from a bundle;
 * - `session:<name>`, the person's own (a fork included).
 *
 * @param {Pick<import("./store.js").SessionInfo, "name" | "source">} info
 */
export function appKeyOf(info) {
    const gist = info.source?.gist;
    if (gist !== undefined) return `gist:${gist.owner}/${gist.id}`;
    if (info.source !== undefined) return `bundle:${info.source.head}`;
    return `session:${info.name}`;
}

/**
 * Who session `name`'s agent is to its grants: `agent:<session>`, a
 * delegate (`top.child`) its top session's, whose grants it has.
 *
 * @param {string} name
 */
export function agentKeyOf(name) {
    return `agent:${name.split(".")[0]}`;
}

/** Whether app `appKey` is the person's own (see `appKeyOf`).
 *  @param {string} appKey */
export function isOwnApp(appKey) {
    return appKey.startsWith("session:");
}

/**
 * The sessions whose app is `appKey`: one for the person's own, and
 * possibly several for an import (each opened copy of one gist).
 *
 * @template {Pick<import("./store.js").SessionInfo, "name" | "source">} T
 * @param {string} appKey @param {T[]} sessions
 * @returns {T[]}
 */
export function sessionsOf(appKey, sessions) {
    return sessions.filter((s) => appKeyOf(s) === appKey);
}

export class Grants {
    /** The apps allowed the person's model. @type {ModelGrants} */
    models = $state({});
    /** Each session's agent's sites. @type {AgentSites} */
    agentSites = $state({});
    /** Called after each change, this page's or another tab's. @type {Set<() => void>} */
    #onChange = new Set();

    constructor() {
        // Studio kept the person's keys here once. Nothing uses them now.
        if (this.#load()?.entries !== undefined) this.#save();
        // another tab's change shows here
        if (typeof window !== "undefined") {
            window.addEventListener("storage", (e) => {
                if (e.key !== STORAGE_KEY) return;
                this.#load();
                this.#changed();
            });
        }
    }

    /** Read what is kept, dropping what isn't a grant. With nothing
     *  readable, what this page holds stays. */
    #load() {
        const kept = readLocalJson(STORAGE_KEY);
        if (kept === null || typeof kept !== "object") return null;
        /** @type {ModelGrants} */
        const models = {};
        const allowed = typeof kept.models === "object" && kept.models !== null ? kept.models : {};
        for (const [app, yes] of Object.entries(allowed)) if (yes === true) models[app] = true;
        /** @type {AgentSites} */
        const agentSites = {};
        const sites = typeof kept.agentSites === "object" && kept.agentSites !== null ? kept.agentSites : {};
        for (const [agent, domains] of Object.entries(sites)) {
            if (!agent.startsWith("agent:") || !Array.isArray(domains)) continue;
            const valid = domains.filter(isDomain);
            if (valid.length > 0) agentSites[agent] = valid;
        }
        this.models = models;
        this.agentSites = agentSites;
        return kept;
    }

    #save() {
        writeLocalJson(STORAGE_KEY, { models: $state.snapshot(this.models), agentSites: $state.snapshot(this.agentSites) });
    }

    /** Make a change to the grants as they are kept now (another tab's
     *  changes included), then keep it. @template T @param {() => T} fn */
    #change(fn) {
        this.#load();
        const out = fn();
        this.#save();
        this.#changed();
        return out;
    }

    #changed() {
        for (const f of this.#onChange) f();
    }

    /** Call `fn` after each change, this page's or another tab's; returns
     *  the stopping. @param {() => void} fn */
    onChange(fn) {
        this.#onChange.add(fn);
        return () => this.#onChange.delete(fn);
    }

    /** Allow app `appKey` the person's model. @param {string} appKey */
    allowModel(appKey) {
        this.#change(() => {
            this.models[appKey] = true;
        });
    }

    /** Whether app `appKey` is allowed the person's model.
     *  @param {string} appKey */
    modelAllowed(appKey) {
        return this.models[appKey] === true;
    }

    /** Take back app `appKey`'s use of the model. @param {string} appKey */
    revokeModel(appKey) {
        this.#change(() => {
            delete this.models[appKey];
        });
    }

    /** Give app `toKey` app `fromKey`'s use of the model (a fork its
     *  parent's). @param {string} fromKey @param {string} toKey */
    copyApp(fromKey, toKey) {
        if (this.models[fromKey]) this.allowModel(toKey);
    }

    /**
     * Let session `session`'s agent open `domains` (each with its
     * subdomains) in its tabs, beside the sites it has. Refused for
     * anything that isn't a domain. A delegate's are its top session's.
     *
     * @param {string} session @param {string[]} domains
     */
    grantSites(session, domains) {
        this.#change(() => {
            const checked = checkDomains(domains);
            if (checked.errors.length > 0) throw new Error(checked.errors.join("; "));
            const key = agentKeyOf(session);
            const have = this.agentSites[key] ?? [];
            const more = checked.domains.filter((d) => !covered(have, d));
            // a domain granted now covers a subdomain granted before
            const kept = have.filter((h) => !more.some((d) => h.endsWith(`.${d}`)));
            if (more.length > 0) this.agentSites[key] = [...kept, ...more];
        });
    }

    /** Take back session `session`'s agent's site `domain`, or with none
     *  every site it has. @param {string} session @param {string} [domain] */
    revokeSites(session, domain) {
        this.#change(() => {
            const key = agentKeyOf(session);
            const have = this.agentSites[key];
            if (have === undefined) return;
            const left = domain === undefined ? [] : have.filter((d) => d !== domain);
            if (left.length > 0) this.agentSites[key] = left;
            else delete this.agentSites[key];
        });
    }

    /** The domains session `session`'s agent may open, each with its
     *  subdomains. @param {string} session @returns {string[]} */
    sitesOf(session) {
        return [...(this.agentSites[agentKeyOf(session)] ?? [])];
    }

    /** Give session `to`'s agent session `from`'s agent's sites (a fork
     *  its parent's), beside any of its own.
     *  @param {string} from @param {string} to */
    copySites(from, to) {
        const sites = this.sitesOf(from);
        if (sites.length > 0) this.grantSites(to, sites);
    }

    /** Session `session` is gone: its agent's sites go. A delegate's are
     *  its top session's, which keeps them. @param {string} session */
    forgetAgent(session) {
        if (!session.includes(".")) this.revokeSites(session);
    }
}

/** This device's. */
export const grants = new Grants();
