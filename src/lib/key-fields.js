/**
 * What a key's fields are held to as a person types them, for this
 * device's vault (`vault.svelte.js`) and a Hub's keys (`headless/keys.mjs`).
 */

import { checkKeyOrigins } from "./app-needs.js";

/**
 * What a person picks for a need: a key they saved, or a new one.
 * @typedef {{ entry: string } | { label: string, value: string, origins: string[] }} KeyPick
 */

/** The longest label an entry takes. */
export const LABEL_MAX = 80;

/** A change the vault refused: each thing wrong, in `errors`. */
export class VaultError extends Error {
    /** @param {string[]} errors */
    constructor(errors) {
        super(errors.join("; "));
        this.name = "VaultError";
        /** @type {string[]} */
        this.errors = errors;
    }
}

/**
 * An entry's fields checked, from what the person typed, each error in
 * the order the fields are asked for: the label trimmed and not one of
 * `taken` (another entry's), the key trimmed (left out, no key is
 * checked: an edit keeping the one saved), the origins normalized (blank
 * lines skipped). No error shows the key.
 *
 * @param {{ label?: unknown, value?: unknown, origins?: unknown }} fields
 * @param {{ studioOrigins?: Iterable<string>, taken?: string[] }} [opts]
 *   `studioOrigins` as `checkKeyOrigins`'s
 * @returns {{ label: string, value: string, origins: string[], errors: string[] }}
 */
export function checkFields({ label, value, origins }, opts = {}) {
    /** @type {string[]} */
    const errors = [];
    const text = typeof label === "string" ? label.trim() : "";
    if (text === "") errors.push(`label: give the key a name, like "Stripe (personal)"`);
    else if (text.length > LABEL_MAX) errors.push(`label: keep it to ${LABEL_MAX} characters or fewer`);
    else if ((opts.taken ?? []).some((t) => t.toLowerCase() === text.toLowerCase())) errors.push(`label: another key is called "${text}"; give this one its own name`);
    const key = typeof value === "string" ? value.trim() : "";
    if (value !== undefined && key === "") errors.push("key: paste the key");
    const list = Array.isArray(origins) ? origins : [];
    const checked = checkKeyOrigins(list, opts);
    if (list.every((o) => typeof o === "string" && o.trim() === "")) errors.push(`origins: list where the key may go, one per line, like "https://api.stripe.com"`);
    errors.push(...checked.errors);
    return { label: text, value: key, origins: checked.origins, errors };
}

/**
 * A new key's fields, as typed beside a need (an app's declared secret,
 * or one an agent asks for), checked as `checkFields` does, and its
 * origins required to include every one of the need's; `sentBy` is who
 * sends it there, for the refusal ("this app").
 *
 * @param {{ label: string, value: string, origins: string }} draft
 *   origins as typed, one per line
 * @param {string[]} origins the need's
 * @param {{ taken: string[], sentBy: string, studioOrigins?: Iterable<string> }} opts
 */
export function checkNewKey(draft, origins, { taken, sentBy, studioOrigins }) {
    const fields = checkFields({ label: draft.label, value: draft.value, origins: draft.origins.split("\n") }, { taken, ...(studioOrigins !== undefined && { studioOrigins }) });
    const missing = origins.filter((o) => !fields.origins.includes(o));
    if (fields.origins.length > 0 && missing.length > 0) fields.errors.push(`origins: include ${missing.join(", ")}, where ${sentBy} sends it`);
    return fields;
}

/**
 * A label for a new key that no entry has, nor any of `taken`: the host
 * of the need's first origin, then numbered.
 *
 * @param {string[]} origins the need's
 * @param {Set<string>} taken labels, lower-cased; the one made is added
 */
export function freshLabel(origins, taken) {
    const host = new URL(origins[0]).host;
    let label = host;
    for (let n = 2; taken.has(label.toLowerCase()); n++) label = `${host} ${n}`;
    taken.add(label.toLowerCase());
    return label;
}

/** Whether a key for `origins` may go to every one of `wanted`; a need
 *  that lists none is covered by no key.
 *  @param {string[]} origins @param {string[]} wanted */
export function covers(origins, wanted) {
    return wanted.length > 0 && wanted.every((o) => origins.includes(o));
}

/** @param {unknown} pick @returns {pick is KeyPick} */
export function isKeyPick(pick) {
    if (pick === null || typeof pick !== "object") return false;
    const { entry, label, value, origins } = /** @type {any} */ (pick);
    if (entry !== undefined) return typeof entry === "string" && Object.keys(pick).length === 1;
    return typeof label === "string" && typeof value === "string" && Array.isArray(origins) && origins.every((o) => typeof o === "string")
        && Object.keys(pick).length === 3;
}

/** What a person settled for each of an app's keys, by its name for it:
 *  null is none, and no `picks` at all is a no.
 *  @typedef {Record<string, KeyPick | null> | null} KeyPicks */

/** The picks another device sent, or a refusal.
 *  @param {unknown} picks @returns {KeyPicks} */
export function checkPicks(picks) {
    if (picks === null) return null;
    if (typeof picks !== "object" || Array.isArray(picks) || !Object.values(/** @type {object} */ (picks)).every((pick) => pick === null || isKeyPick(pick))) {
        throw new Error("Invalid choice of keys");
    }
    return /** @type {KeyPicks} */ (picks);
}
