/**
 * What Nuance Live calls are minted with, for the helper (`serve.mjs`)
 * and a Hub (`headless/calls.mjs`): the persona setups, each a JSON file
 * in setups/ named for its file, and the person's id for Nuance.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename } from "node:path";

const SETUPS = new URL("./setups/", import.meta.url);

/** @returns {Record<string, import("./handler.js").Setup>} */
export function loadSetups() {
    /** @type {ReturnType<typeof loadSetups>} */
    const setups = {};
    for (const file of readdirSync(SETUPS).filter((name) => name.endsWith(".json")).sort()) {
        try {
            setups[basename(file, ".json")] = JSON.parse(readFileSync(new URL(file, SETUPS), "utf8"));
        } catch (error) {
            throw new Error(`setups/${file}: ${error.message}`);
        }
    }
    return setups;
}

/** An id for this account on this machine that names neither. */
export function localUserId() {
    const digest = createHash("sha256").update(`${userInfo().username}@${hostname()}`).digest("hex");
    return `local-${digest.slice(0, 24)}`;
}
