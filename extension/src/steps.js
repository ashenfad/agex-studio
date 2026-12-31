/**
 * Acting in a page, by the refs of an outline, and scrolling it: what the
 * extension does in the person's tabs (`act.js`, `pages.js`) and a Hub in
 * its own browser's (`extension/hub`), through whichever
 * debugger each has (`Page`). The checks a step goes through are here
 * too, so a stale ref or a step that commits is refused alike on both.
 */

import { ProtocolError } from "./protocol.js";

/**
 * @typedef {{
 *   send: (method: string, params?: object) => Promise<any>,
 *   inWorld: <F extends (...args: any[]) => any>(fn: F, args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>,
 *   work: () => Promise<void>,
 * }} Page
 *   A page worked in: a DevTools protocol command in it; a function run
 *   in it (`inPage`); and its being awake to work in, renewed before each
 *   part of a step that may take a while.
 */

/** The isolated world our code runs in, in each page. */
const WORLD = "agex";

/** How long a page's text must hold still to count as settled. */
const STILL_MS = 1_000;
/** How many turns of the wheel `scroll` to the bottom takes at most, and
 *  how long, at the bottom, it waits for the page to grow (a list whose
 *  next batch comes over the network) before it counts as the end. */
const SCROLLS_MAX = 25;
const GROWTH_MS = 3_000;

/** The keys `press` takes, as the debugger's key events name them. */
const KEYS = /** @type {Record<string, { key: string, code: string, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, text?: string }>} */ (
    Object.fromEntries(
        /** @type {[string, string, number, string?][]} */ ([
            ["Enter", "Enter", 13, "\r"],
            ["Space", " ", 32, " "],
            ["Escape", "Escape", 27],
            ["Tab", "Tab", 9],
            ["ArrowDown", "ArrowDown", 40],
            ["ArrowUp", "ArrowUp", 38],
            ["ArrowLeft", "ArrowLeft", 37],
            ["ArrowRight", "ArrowRight", 39],
            ["Home", "Home", 36],
            ["End", "End", 35],
            ["PageDown", "PageDown", 34],
            ["PageUp", "PageUp", 33],
        ]).map(([name, key, vk, text]) => [name, { key, code: name, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text && { text }) }]),
    )
);

/**
 * `fn(...args)` run in a page, in an isolated world of ours, and its
 * value. `fn` is sent as its source, so it must be self-contained, and
 * its value must be JSON.
 *
 * @template {(...args: any[]) => any} F
 * @param {Page["send"]} send @param {F} fn @param {Parameters<F>} args
 * @returns {Promise<Awaited<ReturnType<F>>>}
 */
export async function inPage(send, fn, args) {
    const { frameTree } = await send("Page.getFrameTree");
    const { executionContextId } = await send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: WORLD });
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
        contextId: executionContextId,
        expression: `(${fn})(...${JSON.stringify(args)})`,
        awaitPromise: true,
        returnByValue: true,
    });
    if (exceptionDetails) {
        throw new ProtocolError("failed", `in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    }
    return result.value;
}

/**
 * A step in `page`, checked and taken: its aim, what `begin` gave (called
 * once the step is to be taken, before it is), and a select's choice.
 *
 * - `click`: on the element at `ref`, where it shows.
 * - `type`: `text` into the field at `ref`, in place of what it held
 *   (`clear: false` adds to it), then Enter pressed if `submit`.
 * - `press`: `key` with the element at `ref` focused: Enter or Space on a
 *   control a click doesn't reach, Escape, Tab, the arrows.
 * - `select`: the option of the select at `ref` whose text or value is
 *   `value`. A native select's list isn't in the page to click, so this
 *   sets it as the page's own script would; a custom one (a listbox of
 *   options) is clicked instead.
 *
 * @template T
 * @param {Page} page @param {"click" | "type" | "press" | "select"} kind
 * @param {Record<string, unknown>} req @param {number} latest the page's latest outline
 * @param {() => Promise<T>} begin
 * @returns {Promise<{ aim: Aim, started: T, chosen?: string }>}
 */
export async function takeStep(page, kind, req, latest, begin) {
    const { version, ref } = target(req, latest);
    const { text, submit = false, clear = true, value } = req;
    const key = typeof req.key === "string" && Object.hasOwn(KEYS, req.key) ? KEYS[req.key] : undefined;
    if (kind === "type") {
        if (typeof text !== "string") throw bad("text: what to type");
        if (typeof submit !== "boolean" || typeof clear !== "boolean") throw bad("submit, clear: true or false");
    }
    if (kind === "press" && key === undefined) throw bad(`key: one of ${Object.keys(KEYS).join(", ")}`);
    if (kind === "select" && typeof value !== "string") throw bad("value: an option's text or value");
    await page.work();
    const aim = await page.inWorld(aimAt, [version, ref, kind === "type" && submit ? "submit" : kind, kind === "press" ? /** @type {string} */ (req.key) : undefined]);
    refuse(aim, req);
    const started = await begin();
    if (kind === "click") {
        const { x, y } = /** @type {{ x: number, y: number }} */ (aim);
        await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
        await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
    } else if (kind === "type") {
        const { toEnd, picker } = await page.inWorld(focusField, [ref, /** @type {boolean} */ (clear)]);
        if (picker) {
            // a date, time or color field takes no typing: its value is set, as its picker would
            const set = await page.inWorld(setPicked, [ref, /** @type {string} */ (text)]);
            if (set.error) throw new ProtocolError("failed", set.error);
        } else {
            if (toEnd) await press(page, { key: "End", code: "End", windowsVirtualKeyCode: 35, nativeVirtualKeyCode: 35 });
            if (text) await page.send("Input.insertText", { text });
            else if (clear) await press(page, { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
        }
        if (submit) await press(page, KEYS.Enter);
    } else if (kind === "press") {
        const focused = await page.inWorld(focusOn, [ref]);
        if (focused.error) throw new ProtocolError("failed", focused.error);
        await press(page, /** @type {typeof KEYS[string]} */ (key));
    } else {
        const chosen = await page.inWorld(chooseOption, [ref, /** @type {string} */ (value)]);
        if (chosen.error) throw new ProtocolError("failed", chosen.error);
        return { aim, started, chosen: chosen.text };
    }
    return { aim, started };
}

/** A key pressed and let go, through the debugger.
 *  @param {Page} page @param {{ key: string, code: string, windowsVirtualKeyCode: number, nativeVirtualKeyCode: number, text?: string }} key */
async function press(page, { text, ...key }) {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...key, ...(text && { text }) });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/**
 * An action's outline and ref, checked: the outline must be the tab's
 * latest (`latest`, which a read or a handoff to the person moves on).
 *
 * @param {Record<string, unknown>} req @param {number} latest
 */
function target(req, latest) {
    const { version, ref } = req;
    if (!Number.isInteger(version)) throw bad("version: the outline's, from read");
    if (!Number.isInteger(ref) || /** @type {number} */ (ref) < 1) throw bad("ref: a ref from that outline");
    if (version !== latest) throw new ProtocolError("stale", `the page changed since you read it (outline ${version} isn't its latest, ${latest}); read it again`);
    return { version: /** @type {number} */ (version), ref: /** @type {number} */ (ref) };
}

/**
 * The refusal an aim carries, thrown: a stale outline, an element
 * covered or disabled, or a step that commits without `confirmed`.
 *
 * @param {Aim} aim @param {Record<string, unknown>} req
 */
function refuse(aim, req) {
    if (aim.stale) throw new ProtocolError("stale", `the page changed since you read it (${aim.stale}); read it again`);
    if (aim.error) throw new ProtocolError("failed", aim.error);
    if (aim.commits && req.confirmed !== true) {
        throw new ProtocolError(
            "confirm",
            // what to do about it is the caller's to say: a person to ask, or code to stop
            `${aim.desc} reads as a step that commits (${JSON.stringify(aim.commits)})`,
        );
    }
}

/**
 * The page scrolled, as a person's wheel would (so a list that loads as
 * it is scrolled loads): "down", a screenful, or "bottom", until the page
 * stops growing. Where it ends up.
 *
 * @param {Page} page @param {unknown} to
 */
export async function scrollPage(page, to) {
    if (to !== "down" && to !== "bottom") throw bad('to: "down" (a screenful) or "bottom"');
    await page.work();
    let at = await page.inWorld(scrolledTo, []);
    // turns of the wheel in a row that moved nothing with more below
    let missed = 0;
    for (let i = 0; i < (to === "bottom" ? SCROLLS_MAX : 2); i++) {
        // each turn puts off the tab's rest, as a scroll to the bottom can outlast it
        await page.work();
        await page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: at.width / 2, y: at.height / 2, deltaX: 0, deltaY: Math.round(at.height * 0.85) });
        // what the scroll set off: the page moving, and a list loading more, which may
        // wait on the network; at the bottom, the page has to stay put a while to count
        const until = Date.now() + (to === "bottom" ? GROWTH_MS : 500);
        let now = at;
        while (Date.now() < until) {
            await new Promise((ok) => setTimeout(ok, 250));
            now = await page.inWorld(scrolledTo, []);
            if (now.length !== at.length || (now.below > 0 && now.top !== at.top)) break;
        }
        const stuck = now.top === at.top && now.length === at.length;
        const inside = at.framed || now.scrolls !== at.scrolls;
        at = now;
        if (to === "down" && (!stuck || inside)) break;
        if (!stuck) missed = 0;
        // the bottom is where nothing is below: a turn that moved nothing short of it may
        // not have reached the page (a background tab drops one now and then), so once more
        else if (at.below <= 0 || ++missed > 1) break;
    }
    return { top: at.top, below: at.below };
}

/**
 * Whether the page's text held still for `STILL_MS`, within `ms`.
 *
 * @param {Page} page @param {number} ms
 */
export async function stillness(page, ms) {
    const until = Date.now() + ms;
    let last = "";
    let since = Date.now();
    while (Date.now() < until) {
        await page.work(); // a long wait outlasts the tab's rest
        const now = await page.inWorld(textNow, []).catch(() => "");
        if (now !== last) {
            last = now;
            since = Date.now();
        } else if (Date.now() - since >= STILL_MS) {
            return true;
        }
        await new Promise((ok) => setTimeout(ok, 250));
    }
    return false;
}

/** The page's text, as a short fingerprint. Runs in the page. */
function textNow() {
    const text = document.body?.innerText ?? "";
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return `${document.title}|${text.length}|${h}`;
}

/** Where the page is scrolled to, how much of it is below, its size, how
 *  often it or anything in it has scrolled since this was first asked, and
 *  whether the wheel lands in a frame, whose scrolls aren't seen from here.
 *  Runs in the page. */
function scrolledTo() {
    const el = document.scrollingElement ?? document.documentElement;
    const world = /** @type {{ __agexScrolls?: { count: number, seen: () => void } }} */ (globalThis);
    const kept = world.__agexScrolls ??= { count: 0, seen: () => { kept.count++; } };
    document.addEventListener("scroll", kept.seen, true);
    // a scroll in a shadow root is told only there: those the wheel passes through
    let under = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    for (let root = under?.shadowRoot; root; root = under?.shadowRoot) {
        const inner = root.elementFromPoint(innerWidth / 2, innerHeight / 2);
        if (inner?.getRootNode() !== root) break;
        under = inner;
    }
    /** @type {Node | null} */
    let node = under;
    while (node) {
        if (node instanceof ShadowRoot) node.addEventListener("scroll", kept.seen, true);
        node = node instanceof ShadowRoot ? node.host : (node instanceof Element && node.assignedSlot) || node.parentNode;
    }
    return {
        scrolls: kept.count,
        framed: /^(I?FRAME|OBJECT|EMBED)$/.test(under?.tagName ?? ""),
        top: Math.round(el.scrollTop),
        below: Math.max(0, Math.round(el.scrollHeight - el.scrollTop - innerHeight)),
        length: el.scrollHeight,
        width: innerWidth,
        height: innerHeight,
    };
}

/**
 * @typedef {{
 *   stale?: string, error?: string,
 *   x?: number, y?: number,
 *   desc?: string, commits?: string | null, submits?: boolean,
 * }} Aim
 */

/**
 * The element at `ref` of outline `version`, checked and brought into
 * view: where to click it, and whether acting on it commits. Runs in the
 * page, in the extension's isolated world, as the outline does.
 *
 * @param {number} version @param {number} ref
 * @param {"click" | "type" | "submit" | "select" | "press"} how
 * @param {string} [key] the key, for `press`
 * @returns {Aim}
 */
export function aimAt(version, ref, how, key) {
    const COMMITS = /\b(book|reserve|pay|purchase|buy|checkout|check out|place order|order now|send|post|publish|delete|confirm)\b/i;
    const kept = /** @type {{ version: number, refs: Element[], names: string[], label: (e: Element) => string, targets?: Record<number, Element> } | undefined} */ (/** @type {any} */ (globalThis).__agex);
    if (kept === undefined) return { stale: "it is another page now" };
    if (kept.version !== version) return { stale: `outline ${version} isn't its latest, ${kept.version}` };
    // the ref's own element: what the outline named, and whose state the step is checked against
    const own = kept.refs[ref - 1];
    if (own === undefined) return { error: `outline ${version} has no ref ${ref}` };
    if (!own.isConnected) return { stale: `ref ${ref} has left the page` };
    const isField = (/** @type {Element} */ e) => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || /** @type {HTMLElement} */ (e).isContentEditable;
    // what a field holds isn't its name, but a contenteditable's text is: typing changes it
    if ((how === "click" || how === "press") && !(/** @type {HTMLElement} */ (own).isContentEditable)) {
        const now = kept.label(own);
        if (now !== kept.names[ref - 1]) return { stale: `ref ${ref} reads ${JSON.stringify(now)} now, not ${JSON.stringify(kept.names[ref - 1])}` };
    }
    /** @param {Element} e */
    const text = (e) => {
        const f = /** @type {HTMLInputElement} */ (e);
        const labels = f.labels && f.labels.length > 0
            ? [...f.labels].map((l) => {
                const copy = /** @type {Element} */ (l.cloneNode(true));
                for (const c of copy.querySelectorAll("input, select, textarea, button")) c.remove();
                return copy.textContent;
            }).join(" ")
            : "";
        const button = e instanceof HTMLInputElement && ["submit", "button", "reset"].includes(e.type) ? e.value : "";
        const inner = e instanceof HTMLElement && !(e instanceof HTMLSelectElement) ? e.innerText : "";
        return (e.getAttribute("aria-label") || labels || button || inner || f.placeholder || e.getAttribute("title") || f.name || "")
            .replace(/\s+/g, " ").trim().slice(0, 80);
    };
    // a ref's name as the outline gave it (an icon's alt, aria-labelledby),
    // and its text now
    const named = (/** @type {Element} */ e) => {
        const i = kept.refs.indexOf(e);
        return [i >= 0 ? kept.names[i] : "", text(e)].filter(Boolean).join(" / ");
    };
    const desc = `[${ref}] ${own.tagName.toLowerCase()} ${JSON.stringify(kept.names[ref - 1] || text(own))}`;
    if (/** @type {HTMLButtonElement} */ (own).disabled || own.getAttribute("aria-disabled") === "true") return { error: `${desc} is disabled` };
    if (!own.checkVisibility()) return { error: `${desc} isn't shown` };
    // a box drawn around its one field (a combobox's): typing goes to that field, and so do keys when the
    // box is a text control itself (Enter on a button wrapping a field is the button's); the steps after
    // this check find it as the ref's target
    let el = own;
    const textBox = ["combobox", "searchbox", "textbox"].includes(own.getAttribute("role") ?? "");
    if ((how === "type" || how === "submit" || (how === "press" && textBox)) && !isField(own)) {
        const inner = [...own.querySelectorAll("input:not([type=hidden]), textarea, [contenteditable=''], [contenteditable=true]")].filter((f) => f.checkVisibility());
        if (inner.length === 1) el = inner[0];
    }
    kept.targets = { ...kept.targets, [ref]: el };
    if (/** @type {HTMLInputElement} */ (el).disabled) return { error: `${desc} is disabled` };
    const fields = how === "type" || how === "submit";
    if (fields && !isField(el)) {
        return { error: `${desc} isn't a field to type into: if it opens one when clicked, click it, read again, and type into the new field's ref` };
    }
    // a person can't change it either: a site's own picker sets it, so click that
    if (fields && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly) {
        return { error: `${desc} is read-only: click it, or the control beside it, to open the site's own picker` };
    }
    if (how === "select" && !(el instanceof HTMLSelectElement)) return { error: `${desc} isn't a select (click a custom one's options)` };

    // what a click or an Enter submits, and whether it reads as committing
    const form = /** @type {HTMLInputElement} */ (el).form ?? el.closest("form");
    const isSubmit = (/** @type {Element} */ e) =>
        (e instanceof HTMLButtonElement && e.type === "submit") || (e instanceof HTMLInputElement && (e.type === "submit" || e.type === "image"));
    // Enter in a field that takes a line submits its form, as typing with submit does;
    // Enter or Space on a control does what a click on it would
    const entersField = how === "press" && key === "Enter" && el instanceof HTMLInputElement && !isSubmit(el) && !["checkbox", "radio", "button", "reset"].includes(el.type);
    const activates = how === "click" || (how === "press" && (key === "Enter" || key === "Space") && !entersField);
    let submits = false;
    let says = named(el);
    let step = how === "press" ? `${key} on ${desc}` : desc;
    if (activates && form && isSubmit(el)) submits = true;
    if ((how === "submit" || entersField) && form) {
        submits = true;
        const submitter = [...form.elements].find(isSubmit);
        says = submitter ? named(submitter) : "";
        if (submitter) step = `Enter in ${desc}, submitting its form by ${JSON.stringify(text(submitter) || says)},`;
    }
    // picking one of several (a tab, a radio, an option) never commits, whatever it's
    // named ("Book hotel" beside "Book flight + hotel"): a step after it does. A toggle
    // (a box to tick, a switch) may save as it's flipped, so it's asked like a button
    const chooses = ["tab", "radio", "option"].includes(el.getAttribute("role") ?? "") ||
        (el instanceof HTMLInputElement && el.type === "radio");
    const commits = (activates && !chooses) || submits ? (COMMITS.exec(says)?.[0] ?? null) : null;

    el.scrollIntoView({ block: "center", inline: "center" });
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (how === "click") {
        // a click lands on whatever is on top there: the center, or else another point the element shows at
        /** @param {Element | null} hit */
        const ours = (hit) => {
            const label = hit?.closest("label");
            return hit !== null && (hit === el || el.contains(hit) || hit.contains(el) || (label !== null && label?.control === el));
        };
        // whether `hit`, on top of the element where it would be clicked, is its own row's content:
        // inside the parent the element fills (a result row whose link is drawn under the row's
        // text), and no other control
        const CONTROLS = "a[href], button, input, select, textarea, summary, [contenteditable=''], [contenteditable=true], " +
            "[role=button], [role=link], [role=option], [role=tab], [role=checkbox], [role=radio], [role=switch], [role=menuitem], [role=combobox]";
        const rowContent = (/** @type {Element} */ hit) => {
            const row = el.parentElement;
            if (row === null || row === document.body || row === document.documentElement || !row.contains(hit)) return false;
            const area = (/** @type {DOMRect} */ b) => b.width * b.height;
            const rowBox = row.getBoundingClientRect();
            if (area(rowBox) === 0 || area(el.getBoundingClientRect()) < 0.9 * area(rowBox)) return false;
            const other = hit.closest(CONTROLS);
            return other === null || other === el || !row.contains(other);
        };
        const points = [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.1, 0.5], [0.9, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]
            .map(([fx, fy]) => ({ x: box.left + box.width * fx, y: box.top + box.height * fy }))
            .filter((p) => p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight);
        const shown = points.find((p) => ours(document.elementFromPoint(p.x, p.y)));
        if (shown) return { ...shown, desc: step, commits, submits };
        const hit = document.elementFromPoint(x, y);
        if (!(hit !== null && rowContent(hit))) {
            return { error: `${desc} is covered by ${hit ? `${hit.tagName.toLowerCase()} ${JSON.stringify(text(hit))}` : "nothing the page shows"}` };
        }
    }
    return { x, y, desc: step, commits, submits };
}

/**
 * The element at `ref` focused, for a key pressed in it, or what's wrong
 * when it can't be: the focus on it, not on a control inside it, which
 * the step's checks weren't of. Runs in the page.
 *
 * @param {number} ref
 * @returns {{ error?: string }}
 */
export function focusOn(ref) {
    /** the element a step on `ref` works in: the field of a box drawn around one (see `aimAt`) @param {number} r */
    const targetOf = (r) => /** @type {any} */ (globalThis).__agex.targets?.[r] ?? /** @type {any} */ (globalThis).__agex.refs[r - 1];
    const el = /** @type {HTMLElement} */ (targetOf(ref));
    el.focus();
    // a shadow host that hands its focus inward is the document's active element still
    if (document.activeElement !== el) return { error: `[${ref}] ${el.tagName.toLowerCase()} can't take the keyboard's focus: click it` };
    return {};
}

/**
 * The field at `ref` focused, and what it holds selected when `clear`,
 * so what is typed next replaces it, or the cursor put at its end; or
 * `toEnd` when the field can't be given one (a number field), for End;
 * or `picker` for a field that takes no typing at all (a date, a time, a
 * color, a range), whose value is set instead (`setPicked`). Runs in the
 * page.
 *
 * @param {number} ref @param {boolean} clear
 * @returns {{ toEnd: boolean, picker?: boolean }}
 */
export function focusField(ref, clear) {
    const targetOf = (r) => /** @type {any} */ (globalThis).__agex.targets?.[r] ?? /** @type {any} */ (globalThis).__agex.refs[r - 1];
    const el = /** @type {HTMLElement} */ (targetOf(ref));
    el.focus();
    if (el instanceof HTMLInputElement && ["date", "datetime-local", "month", "week", "time", "color", "range"].includes(el.type)) {
        return { toEnd: false, picker: true };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (clear) el.select();
        else {
            try {
                el.setSelectionRange(el.value.length, el.value.length);
            } catch {
                return { toEnd: true }; // a number field has no selection to set: End moves its cursor
            }
        }
    } else {
        const range = document.createRange();
        range.selectNodeContents(el);
        if (!clear) range.collapse(false);
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
    }
    return { toEnd: false };
}

/**
 * The value of a field that takes no typing (a date, a time, a color, a
 * range) set to `text`, with the events a person's choice fires, or what
 * it takes when it refuses that value. Runs in the page.
 *
 * @param {number} ref @param {string} text
 * @returns {{ error?: string }}
 */
export function setPicked(ref, text) {
    const targetOf = (r) => /** @type {any} */ (globalThis).__agex.targets?.[r] ?? /** @type {any} */ (globalThis).__agex.refs[r - 1];
    const el = /** @type {HTMLInputElement} */ (targetOf(ref));
    const FORMS = /** @type {Record<string, string>} */ ({
        date: "2026-12-03",
        "datetime-local": "2026-12-03T14:30",
        month: "2026-12",
        week: "2026-W49",
        time: "14:30",
        color: "#ff8800",
        range: `a number from ${el.min || 0} to ${el.max || 100}`,
    });
    // tried on a field of its own first: a field sanitizes what it doesn't take (to empty, to
    // black, to its midpoint), and the page's field keeps its value when this one is refused
    const probe = document.createElement("input");
    probe.type = el.type;
    for (const a of ["min", "max", "step"]) if (el.hasAttribute(a)) probe.setAttribute(a, /** @type {string} */ (el.getAttribute(a)));
    probe.value = text;
    const wanted = el.type === "color" ? text.toLowerCase() : text;
    if (text !== "" && probe.value !== wanted) {
        return { error: `a ${el.type} field takes a value like ${FORMS[el.type]}, not ${JSON.stringify(text)}` };
    }
    // the element's own setter: a page that wraps the value's setter still hears of it
    const setter = /** @type {PropertyDescriptor} */ (Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")).set;
    setter?.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return {};
}

/**
 * The option of the select at `ref` with `value` as its text or value,
 * chosen, with the events a choice fires. Runs in the page.
 *
 * @param {number} ref @param {string} value
 * @returns {{ text?: string, error?: string }}
 */
export function chooseOption(ref, value) {
    const targetOf = (r) => /** @type {any} */ (globalThis).__agex.targets?.[r] ?? /** @type {any} */ (globalThis).__agex.refs[r - 1];
    const el = /** @type {HTMLSelectElement} */ (targetOf(ref));
    const squash = (/** @type {string} */ s) => s.replace(/\s+/g, " ").trim();
    const option = [...el.options].find((o) => squash(o.text) === squash(value)) ?? [...el.options].find((o) => o.value === value);
    if (option === undefined) return { error: `no option ${JSON.stringify(value)}; its options: ${[...el.options].map((o) => squash(o.text)).join(" | ")}` };
    // as the person couldn't choose it: a placeholder, or one sold out
    const group = option.parentElement;
    if (option.disabled || (group instanceof HTMLOptGroupElement && group.disabled)) return { error: `option ${JSON.stringify(squash(option.text))} is disabled` };
    el.value = option.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { text: squash(option.text) };
}

/** @param {string} message */
function bad(message) {
    return new ProtocolError("bad-request", message);
}
