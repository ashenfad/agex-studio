/**
 * The notes other sessions left with `--no-wake`, a session's mail. One
 * whose oldest has waited this long, in milliseconds, has a turn started
 * with all of them (`Chat` in `headless/sessions.mjs`). The owner chooses
 * how long, for the whole Hub.
 */
export const MAIL_WAITS = Object.freeze({ off: null, hourly: 3_600_000, daily: 86_400_000 });
/** @typedef {keyof typeof MAIL_WAITS} MailChoice */
/** @type {MailChoice} */
export const MAIL_DEFAULT = "daily";
/** Turns mail can start in a row before the owner writes there: two
 *  sessions could otherwise answer each other's for good. */
export const MAIL_TURNS = 3;

/** @param {unknown} value @returns {value is MailChoice} */
export function isMailChoice(value) {
    return typeof value === "string" && Object.hasOwn(MAIL_WAITS, value);
}

/** Where a session keeps how many it has started since. */
export const MAIL_TURNS_KEY = "mail/turns";
