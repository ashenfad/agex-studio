/**
 * What a person's keys, wheel and touch keyboard mean to a page shown from
 * the Hub's browser (`HubBrowser.svelte`), as `headless/browser/views.js`
 * takes them.
 */

/** @typedef {{ kind: "key", type: "down" | "up", key: string, code: string, vk: number, text: string, repeat: boolean, modifiers: number, commands?: string[] }} KeyInput */
/** @typedef {Pick<KeyboardEvent, "key" | "code" | "keyCode" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "repeat" | "isComposing">} Key */

/** @param {Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">} e */
export const modifiersOf = (e) => (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);

/** What a shortcut does to a field. A key sent by software isn't given its
 *  system's shortcuts, so each is named. @param {Key} e @param {boolean} mac */
function commandOf(e, mac) {
    const primary = mac ? e.metaKey : e.ctrlKey;
    const key = e.key.toLowerCase();
    if (primary && !e.altKey) {
        if (key === "a") return "selectAll";
        if (key === "z") return e.shiftKey ? "redo" : "undo";
        if (key === "y" && !mac) return "redo";
        if (key === "x") return "cut";
    }
    const word = mac ? e.altKey : e.ctrlKey;
    const line = mac && e.metaKey;
    if (!word && !line) return undefined;
    const more = e.shiftKey ? "AndModifySelection" : "";
    if (key === "arrowleft") return (word ? "moveWordLeft" : "moveToLeftEndOfLine") + more;
    if (key === "arrowright") return (word ? "moveWordRight" : "moveToRightEndOfLine") + more;
    if (key === "arrowup" && line) return "moveToBeginningOfDocument" + more;
    if (key === "arrowdown" && line) return "moveToEndOfDocument" + more;
    if (key === "backspace") return word ? "deleteWordBackward" : "deleteToBeginningOfLine";
    if (key === "delete" && word) return "deleteWordForward";
    return undefined;
}

/** Keys a page is given beside those that type something. */
const NAMED = /^(Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|F([1-9]|1[0-2]))$/;

/**
 * A key as the page is sent it, or null for one that isn't the page's: the
 * device's own shortcuts, one a keyboard is composing with, and a touch
 * keyboard's letters, which come as text (`typed`).
 *
 * @param {Key} e @param {"down" | "up"} type @param {{ mac: boolean, touch?: boolean }} device @returns {KeyInput | null}
 */
export function keyOf(e, type, { mac, touch = false }) {
    if (e.isComposing || e.keyCode === 229 || e.key === "Unidentified" || e.key === "Dead" || e.key === "Process") return null;
    const command = commandOf(e, mac);
    const letter = [...e.key].length === 1;
    if (!letter && !NAMED.test(e.key)) return null;
    // AltGr says both: what it types is a letter like any other.
    const types = letter && !e.metaKey && (!e.ctrlKey || e.altKey);
    if (letter && !types && !command) return null;
    if (touch && (types || e.key === "Backspace")) return null;
    return {
        kind: "key", type, key: e.key, code: e.code, vk: e.keyCode, repeat: e.repeat,
        modifiers: types ? modifiersOf(e) & 8 : modifiersOf(e),
        text: type === "down" && !command ? (types ? e.key : e.key === "Enter" ? "\r" : "") : "",
        ...(type === "down" && command && { commands: [command] }),
    };
}

/** What a touch keyboard's field starts with, so there's always something
 *  before the caret for its backspace to take. */
export const PADDING = "\u200b".repeat(8);

/** How a touch keyboard's field went from `before` to `after`: so many
 *  characters taken from the end, then `text` added. It may also change
 *  what it typed before, as a correction does.
 *  @param {string} before @param {string} after */
export function typed(before, after) {
    const [was, is] = [[...before], [...after]];
    let same = 0;
    while (same < was.length && same < is.length && was[same] === is[same]) same++;
    return { back: was.length - same, text: is.slice(same).join("").replaceAll("\u200b", "") };
}

/** What the person typed in the address bar as an address, or a search for it.
 *  @param {string} words */
export function addressOf(words) {
    const said = words.trim();
    if (!said) return null;
    const search = `https://duckduckgo.com/?q=${encodeURIComponent(said)}`;
    if (/\s/.test(said)) return search;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(said)) return URL.canParse(said) ? new URL(said.replace(/^http:/i, "https:")).href : search;
    const host = said.split(/[/?#]/, 1)[0];
    return /^[^:@]+\.[^:@.]{2,}$/.test(host) && URL.canParse("https://" + said) ? new URL("https://" + said).href : search;
}

/** A wheel's turn in pixels. @param {Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">} e @param {number} page */
export function turnOf({ deltaX, deltaY, deltaMode }, page) {
    const by = deltaMode === 1 ? 40 : deltaMode === 2 ? page : 1;
    return { dx: deltaX * by, dy: deltaY * by };
}
