/** @typedef {import("./persona-call.svelte.js").CallRecord} CallRecord */

/** The most a kept call may come to. A long one is far under it. */
const LINES = 5000;
const CHARS = 1_000_000;
const ID = /^call-[a-z0-9]{1,16}-[a-z0-9]{1,16}(-\d{1,6})?$/;
const OPTIONAL = ["voice", "movedTo", "movedFrom"];

/** Whether another device sent a call to keep (`CallRecord`).
 *  @param {any} record @returns {record is CallRecord} */
export function isCallRecord(record) {
    if (record === null || typeof record !== "object") return false;
    const { id, startedAt, endedAt, ended, lines, ...rest } = record;
    if (typeof id !== "string" || !ID.test(id) || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return false;
    if (ended !== null && typeof ended !== "string") return false;
    if (!Object.entries(rest).every(([key, value]) => OPTIONAL.includes(key) && typeof value === "string" && value.length <= 256)) return false;
    if (!Array.isArray(lines) || lines.length > LINES) return false;
    let chars = ended?.length ?? 0;
    for (const line of lines) {
        if (line === null || typeof line !== "object") return false;
        const { who, text, kind, cut, ...more } = line;
        if (!["you", "persona", "note"].includes(who) || typeof text !== "string" || Object.keys(more).length > 0) return false;
        if (kind !== undefined && (typeof kind !== "string" || kind.length > 32) || cut !== undefined && typeof cut !== "boolean") return false;
        chars += text.length;
    }
    return chars <= CHARS;
}
