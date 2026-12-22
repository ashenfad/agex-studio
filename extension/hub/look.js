/**
 * What the owner's view of a tab (`view.js`) asks of its page. Each is
 * sent as its source, so it's self-contained.
 */

/** What has the focus, as far as a keyboard needs to know: null when it
 *  takes no typing, or can't be told (a frame of another site's). */
export function focused() {
    /** @type {any} */
    let el = document.activeElement;
    for (;;) {
        const inner = el?.shadowRoot?.activeElement ?? (el?.tagName === "IFRAME" ? el.contentDocument?.activeElement : null);
        if (!inner) break;
        el = inner;
    }
    if (!el || el.disabled || el.readOnly) return null;
    if (el.tagName === "TEXTAREA" || el.isContentEditable) return { kind: "multiline" };
    if (el.tagName === "SELECT") return { kind: "select" };
    if (el.tagName !== "INPUT") return null;
    const kinds = ["text", "password", "email", "number", "tel", "url", "search"];
    if (kinds.includes(el.type)) return { kind: el.inputMode === "numeric" || el.inputMode === "decimal" ? "number" : el.type };
    return ["date", "time", "datetime-local", "month", "week"].includes(el.type) ? { kind: "number" } : null;
}

/** The focused field back in view, once a keyboard has taken its place. */
export function reveal() {
    const el = document.activeElement;
    if (el && el !== document.body) el.scrollIntoView({ block: "nearest" });
}

/** The text selected, but never a password. */
export function selected() {
    const el = /** @type {any} */ (document.activeElement);
    if (el?.type === "password") return "";
    if (typeof el?.selectionStart === "number") return el.value.slice(el.selectionStart, el.selectionEnd);
    return String(getSelection() ?? "");
}

/** The options of the native select at a point, or of the focused one, kept
 *  for `choose`. Its list is a window of the system's, which no picture of
 *  the page shows. @param {{ x: number, y: number } | null} at */
export function selectAt(at) {
    /** @type {any} */
    let el = null;
    // A page laid out wider than the screen is drawn smaller.
    const seen = /** @type {VisualViewport} */ (globalThis.visualViewport);
    let [x, y] = at ? [at.x / seen.scale + seen.offsetLeft, at.y / seen.scale + seen.offsetTop] : [0, 0];
    el = at ? document.elementFromPoint(x, y) : document.activeElement;
    for (;;) {
        let inner = null;
        if (el?.shadowRoot) inner = at ? el.shadowRoot.elementFromPoint(x, y) : el.shadowRoot.activeElement;
        else if (el?.tagName === "IFRAME" && el.contentDocument) {
            const box = el.getBoundingClientRect();
            [x, y] = [x - box.x - el.clientLeft, y - box.y - el.clientTop];
            inner = at ? el.contentDocument.elementFromPoint(x, y) : el.contentDocument.activeElement;
        }
        if (!inner || inner === el) break;
        el = inner;
    }
    const select = el?.closest?.("select");
    if (!select || select.disabled || select.multiple || select.size > 1) return null;
    /** @type {any} */ (globalThis).__agexSelect = select;
    select.focus();
    return {
        label: (select.labels?.[0]?.textContent ?? select.getAttribute("aria-label") ?? "").trim().slice(0, 200),
        options: [...select.options].slice(0, 1000).map((o) => ({
            label: o.label.trim().slice(0, 200), disabled: o.disabled || !!o.parentElement?.disabled, chosen: o.selected,
            ...(o.parentElement?.tagName === "OPTGROUP" && { group: o.parentElement.label }),
        })),
    };
}

/** @param {number} index */
export function choose(index) {
    const select = /** @type {any} */ (globalThis).__agexSelect;
    if (!select?.isConnected || !select.options[index] || select.selectedIndex === index) return;
    select.selectedIndex = index;
    for (const type of ["input", "change"]) select.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" }));
}
