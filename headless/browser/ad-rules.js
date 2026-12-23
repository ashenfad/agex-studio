// What the Hub's browser blocks: ads and trackers, by the rules uBlock
// Origin Lite is made of (EasyList, EasyPrivacy, Peter Lowe's and its own).
// Only the rules are taken, which Chromium applies itself. They go in an
// extension of ours that has no code and may read no page: a blocker's own
// would see every page the owner is signed in to.
//
// They're data from elsewhere, so each is put together anew here, and can
// do no more than block a part of a page, or let one through.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const SOURCE = "https://raw.githubusercontent.com/uBlockOrigin/uBOL-home/main/chromium/rulesets/main/";
const LISTS = ["ublock-filters", "easylist", "easyprivacy", "pgl"];
const LIST_MAX = 16 * 1024 * 1024;
/** Chromium takes this many from an extension, whatever others there are. */
const RULES_MAX = 30_000;
const FRESH_MS = 7 * 24 * 60 * 60_000;
/** How long the browser's first start waits for them. */
const FIRST_MS = 15_000;

const WORDS = ["urlFilter", "domainType"];
const LISTED = ["initiatorDomains", "excludedInitiatorDomains", "requestDomains", "excludedRequestDomains", "resourceTypes", "excludedResourceTypes", "requestMethods", "excludedRequestMethods"];

/** @param {any} rule @returns {{ priority: number, action: { type: string }, condition: Record<string, unknown> } | null} */
function ruleOf(rule) {
    const type = rule?.action?.type;
    if ((type !== "block" && type !== "allow") || typeof rule.condition !== "object") return null;
    /** @type {Record<string, any>} */
    const condition = {};
    for (const [key, value] of Object.entries(rule.condition ?? {})) {
        if (WORDS.includes(key) && typeof value === "string") condition[key] = value;
        else if (LISTED.includes(key) && Array.isArray(value) && value.length && value.every((each) => typeof each === "string")) condition[key] = value;
        // One held to something not known here would do more without it.
        else return null;
    }
    // Which sites open is for the owner and the session's grants to say.
    if (condition.resourceTypes) {
        condition.resourceTypes = condition.resourceTypes.filter((/** @type {string} */ each) => each !== "main_frame");
        if (!condition.resourceTypes.length) return null;
    } else if (condition.excludedResourceTypes) condition.excludedResourceTypes = [...new Set([...condition.excludedResourceTypes, "main_frame"])];
    if (!Object.keys(condition).length) return null;
    return { priority: Number.isInteger(rule.priority) && rule.priority > 0 ? rule.priority : 1, action: { type }, condition };
}

/** @param {unknown[]} lists */
export function rulesOf(lists) {
    const rules = lists.flatMap((list) => Array.isArray(list) ? list.flatMap((rule) => ruleOf(rule) ?? []) : []);
    // What lets a part through first: without it, more would be blocked than the lists mean.
    rules.sort((a, b) => Number(a.action.type === "block") - Number(b.action.type === "block"));
    return rules.slice(0, RULES_MAX).map((rule, i) => ({ id: i + 1, ...rule }));
}

/** @param {typeof globalThis.fetch} fetch @param {AbortSignal} signal */
async function download(fetch, signal) {
    const lists = await Promise.all(LISTS.map(async (name) => {
        const response = await fetch(SOURCE + name + ".json", { signal });
        if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
        const text = await response.text();
        if (text.length > LIST_MAX) throw new Error(`${name} is too long`);
        return JSON.parse(text);
    }));
    const rules = rulesOf(lists);
    if (rules.length < 1000) throw new Error("the lists hold too few rules");
    return JSON.stringify(rules);
}

/**
 * The rules kept in `folder`, fetched if there are none. Old ones are used
 * as they are, and replaced for the next start. Null when there are none to
 * be had: the browser does without.
 *
 * @param {string} folder @param {{ fetch?: typeof globalThis.fetch, warn?: (text: string) => void }} [options]
 * @returns {Promise<string | null>}
 */
export async function adRules(folder, { fetch = globalThis.fetch, warn = console.warn } = {}) {
    const file = join(folder, "ad-rules.json");
    let kept = null;
    let age = Infinity;
    try {
        kept = readFileSync(file, "utf8");
        if (!Array.isArray(JSON.parse(kept))) kept = null;
        else age = Date.now() - statSync(file).mtimeMs;
    } catch {
        kept = null;
    }
    if (kept !== null && age < FRESH_MS) return kept;
    const fresh = download(fetch, AbortSignal.timeout(kept === null ? FIRST_MS : 60_000)).then((text) => {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(file + ".new", text, { mode: 0o600 });
        renameSync(file + ".new", file);
        return text;
    });
    if (kept !== null) {
        fresh.catch(() => {});
        return kept;
    }
    return fresh.catch((error) => {
        warn(`The Hub's browser starts without its ad blocker: its lists couldn't be fetched (${error instanceof Error ? error.message : String(error)}).`);
        return null;
    });
}

/** Write the extension that holds `rules` into `out`. @param {string} out @param {string} rules */
export function writeBlocker(out, rules) {
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true, mode: 0o700 });
    const digest = createHash("sha256").update(rules).digest();
    writeFileSync(join(out, "manifest.json"), JSON.stringify({
        manifest_version: 3, name: "Studio Hub ad blocker",
        version: ["1", ...[0, 2, 4].map((at) => digest.readUInt16BE(at))].join("."),
        permissions: ["declarativeNetRequest"],
        declarative_net_request: { rule_resources: [{ id: "ads", enabled: true, path: "rules.json" }] },
    }));
    writeFileSync(join(out, "rules.json"), rules);
}
