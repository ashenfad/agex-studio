/**
 * The Hub's owner looking at a tab from a device of theirs, and using it:
 * its picture as it changes, and their pointer and keys sent to it. The Hub
 * says which view may act (`headless/browser/views.js`).
 *
 * The debugger is on a tab while it's looked at. A person's own tab never
 * gets the agent's mark.
 */

import { hostOf } from "../src/grants.js";
import { ProtocolError } from "../src/protocol.js";
import { change, read } from "../src/registry.js";
import { drive, unmarked } from "../src/tabs.js";
import { DRAWN_MS, inWorld, isWorking, keep, onRested, send, unkeep, wake } from "../src/work.js";
import { choose, focused, reveal, selectAt, selected } from "./look.js";

/** Pictures on their way to a view before it says it has the first. */
const WINDOW = 2;
const QUALITY = 70;
const LIGHT_QUALITY = 50;
/** The most pixels in a picture of a page that's moving: one of a large
 *  window at a sharp screen's scale takes so long to make, send and draw
 *  that what's seen trails the pointer. A phone's is smaller than this. */
const LIGHT = 1_600_000;
/** How long a page holds still before it's shown sharp again. */
const STILL_MS = 250;
/** Pictures that come this close together, for this long, are a page moving
 *  on its own. A scrollbar fades in less. */
const MOVING_MS = 150;
const LASTING_MS = 500;
/** Turns of the wheel, or moves of fingers, in a page at once. It says it
 *  has had one only two frames later, and each would otherwise wait for that. */
const TURNS = 3;
/** What a page may be given to be focused before it's asked what is. */
const FOCUS_MS = 120;
/** How long a page may take over something before what's next goes ahead:
 *  one that hangs mustn't keep the view from turning to another. */
const HUNG_MS = 5_000;

/**
 * @typedef {{ width: number, height: number, scale: number, touch: boolean, video?: boolean }} Size `video`: whether it can play a page that moves as video
 * @typedef {{ tab: number | null, size: Size | null, sent: number, going: number, missed: boolean, queue: Promise<unknown>, moving?: { tab: unknown, input: any, run: Promise<unknown> } }} View
 *   `moving`: a move or a turn of the wheel that waits its turn, with nothing after it
 */

/** @type {Map<string, View>} */
const views = new Map();
/** Each tab looked at: when the debugger is on it, the size it's drawn at,
 *  its last picture, whether the browser waits to hear it was taken, and
 *  what wakes the tab if no picture comes. `drawn`: called with its first
 *  picture at that size. `light`: its pictures are
 *  small ones now, till it has been `still`. `held`: the browser waited
 *  to hear one was taken, and may have left out the latest. `since`: when those that
 *  come close together began, the latest at `last`. `turning`: turns of the wheel and
 *  moves of fingers it hasn't said it has had.
 *  @typedef {{ ready: Promise<unknown>, shape: string, picture?: { data: string, width: number, height: number }, ack?: number, late?: ReturnType<typeof setTimeout>, drawn?: () => void,
 *    light?: boolean, held?: boolean, still?: ReturnType<typeof setTimeout>, since?: number, last?: number, turning: Set<Promise<unknown>>, film?: { run: number, started: boolean } }} Cast
 *  @type {Map<number, Cast>} */
const casts = new Map();
/** A dialog a page has open, for whoever is using it.
 *  @type {Map<number, { type: string, message: string, value: string }>} */
const dialogs = new Map();
/** Something being dragged in a page. @type {Map<number, object>} */
const dragged = new Map();
/** The window agents' tabs open in. @type {() => Promise<number>} */
let window = () => Promise.reject(new Error("no window"));

/** @type {{ postMessage(message: unknown): void } | null} */
let out = null;
/** @param {object} event */
const tell = (event) => {
    try {
        out?.postMessage(event);
    } catch {
        // the link dropped, and the views with it
    }
};

/** `work`, or `late()` once it has taken `HUNG_MS`.
 *  @template T @param {Promise<T>} work @param {() => T} late @returns {Promise<T>} */
function limited(work, late) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const end = new Promise((resolve) => { timer = setTimeout(resolve, HUNG_MS); }).then(late);
    return Promise.race([work, end]).finally(() => clearTimeout(timer));
}

/** @param {unknown} view @returns {View} */
function viewOf(view) {
    const found = typeof view === "string" ? views.get(view) : undefined;
    if (!found) throw new ProtocolError("not-found", "no such view");
    return found;
}

/** @param {number} tab */
const lookers = (tab) => [...views].filter(([, view]) => view.tab === tab);

/** Whether somebody looking at `tab` may act there: it isn't an agent's,
 *  or they've taken it over. @param {number} tab */
async function usable(tab) {
    const t = (await read()).tabs[tab];
    return t === undefined || t.shared !== undefined || t.driven === true;
}

/** @param {string} id @param {View} view @param {{ data: string, width: number, height: number }} picture */
function show(id, view, picture) {
    if (view.sent >= WINDOW) {
        view.missed = true;
        return;
    }
    view.missed = false;
    view.sent++;
    tell({ event: "frame", view: id, tab: view.tab, ...picture });
}

/** Let the browser draw on, once some view can take another picture. @param {number} tab */
function goOn(tab) {
    const cast = casts.get(tab);
    if (cast?.ack === undefined || !lookers(tab).some(([, view]) => view.sent < WINDOW)) return;
    const sessionId = cast.ack;
    delete cast.ack;
    void send(tab, "Page.screencastFrameAck", { sessionId }).catch(() => {});
}

/** The tab at the size of whoever is using it, and pictures of it coming.
 *  Nobody using it, it has its window's. @param {number} tab */
async function draw(tab) {
    const cast = casts.get(tab);
    await cast?.ready;
    const using = await usable(tab);
    const looking = lookers(tab);
    if (!cast || casts.get(tab) !== cast || !looking.length) return;
    let size = using ? looking.findLast(([, view]) => view.size)?.[1].size ?? null : null;
    if (size?.video && looking.some(([, view]) => !view.size?.video)) size = { ...size, video: false };
    const shape = JSON.stringify(size);
    if (cast.shape === shape) return;
    const shrunk = size && cast.shape && size.height < (JSON.parse(cast.shape)?.height ?? 0);
    cast.shape = shape;
    delete cast.ack;
    settle(cast);
    if (cast.film) direct(tab, { type: "stop" });
    delete cast.film;
    // A tab that's being filmed can't be woken, so that waits till it's drawn.
    const drawn = /** @type {Promise<void>} */ (new Promise((resolve) => { cast.drawn = resolve; }));
    clearTimeout(cast.late);
    cast.late = setTimeout(() => {
        if (casts.get(tab) === cast) void wake(tab).catch(() => {});
    }, DRAWN_MS);
    try {
        // All asked at once, so another drawing of the tab comes after the whole of this one.
        await Promise.all([
            send(tab, "Page.stopScreencast"),
            size ? send(tab, "Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: size.touch })
                : send(tab, "Emulation.clearDeviceMetricsOverride"),
            send(tab, "Emulation.setTouchEmulationEnabled", { enabled: !!size?.touch, maxTouchPoints: size?.touch ? 5 : 1 }),
            shoot(tab, size),
        ]);
    } catch (error) {
        if (cast.shape === shape) cast.shape = "";
        throw error;
    }
    if (shrunk) void inWorld(tab, reveal, []).catch(() => {});
    void drawn.then(() => record(tab, cast, size)).catch((error) => console.warn("no video", error));
}

/** Pieces of video on their way to a view before it says it has the first. */
const PIECES = 10;
/** @type {Promise<chrome.runtime.Port> | null} */
let recorder = null;
let runs = 0;

/** The page that films tabs (`capture.js`). */
function camera() {
    recorder ??= (async () => {
        const port = /** @type {Promise<chrome.runtime.Port>} */ (new Promise((resolve) => {
            const found = (/** @type {chrome.runtime.Port} */ port) => {
                if (port.name !== "capture") return;
                chrome.runtime.onConnect.removeListener(found);
                resolve(port);
            };
            chrome.runtime.onConnect.addListener(found);
        }));
        await chrome.offscreen.closeDocument().catch(() => {});
        await chrome.offscreen.createDocument({ url: "hub/capture.html", reasons: [/** @type {any} */ ("USER_MEDIA")], justification: "Shows a tab to the Hub's owner" });
        const to = await port;
        to.onMessage.addListener(filmed);
        to.onDisconnect.addListener(() => { recorder = null; });
        return to;
    })();
    recorder.catch(() => { recorder = null; });
    return recorder;
}

/** @param {number} tab @param {object} message */
const direct = (tab, message) => void recorder?.then((port) => port.postMessage({ tab, ...message })).catch(() => {});

/** `tab` ready to be shown as video, once it's drawn at `size`. @param {number} tab @param {Cast} cast @param {Size | null} size */
async function record(tab, cast, size) {
    if (!size?.video || casts.get(tab) !== cast || cast.shape !== JSON.stringify(size)) return;
    const film = cast.film = { run: ++runs, started: false };
    const by = Math.min(size.scale, Math.sqrt(LIGHT / (size.width * size.height)));
    const even = (/** @type {number} */ side) => 2 * Math.round(side * by / 2);
    const port = await camera();
    const stream = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab });
    if (cast.film !== film) return;
    port.postMessage({ type: "start", tab, run: film.run, stream, width: even(size.width), height: even(size.height), bitrate: size.touch ? 8e6 : 12e6 });
}

/** @param {any} message */
function filmed({ type, tab, run, error, ...piece }) {
    const cast = casts.get(tab);
    if (!cast?.film || cast.film.run !== run) return;
    if (type === "failed") {
        console.warn("no video", error);
        delete cast.film;
        if (cast.light) refilm(tab, cast, true);
    } else if (type === "started") {
        // One that's still may give no video until it moves.
        cast.film.started = true;
        if (cast.light) refilm(tab, cast, true);
    } else {
        const size = /** @type {Size} */ (JSON.parse(cast.shape));
        // One the encoder was still at as the page came to rest would cover
        // the sharp picture: only what comes after follows from it.
        const quiet = piece.quiet || !cast.light;
        for (const [id, view] of lookers(tab)) {
            view.going++;
            tell({ event: "video", view: id, tab, width: size.width, height: size.height, ...piece, ...(quiet && { quiet }) });
        }
        makeRoom(tab);
        if (cast.still !== undefined && !piece.quiet) stir(tab);
    }
}

/** @param {number} tab */
const makeRoom = (tab) => direct(tab, { type: "room", on: lookers(tab).every(([, view]) => view.going < PIECES) });

/** @param {number} tab @param {Size | null} size @param {number} [by] how much smaller than sharp */
const shoot = (tab, size, by = 1) => send(tab, "Page.startScreencast", {
    format: "jpeg", quality: by < 1 ? LIGHT_QUALITY : QUALITY, everyNthFrame: 1,
    maxWidth: size ? Math.round(size.width * size.scale * by) : 1600, maxHeight: size ? Math.round(size.height * size.scale * by) : 1600,
});

/** Pictures of `tab` small, or sharp again and from the latest. @param {number} tab @param {Cast} cast @param {boolean} light */
function refilm(tab, cast, light) {
    /** @type {Size | null} */
    const size = JSON.parse(cast.shape || "null");
    const by = size ? Math.sqrt(LIGHT / (size.width * size.height)) / size.scale : 1;
    const film = cast.film?.started === true;
    if (light && by >= 1 && !film) {
        if (!cast.light) return;
        // Its video failed while the page moved: no pictures were coming.
        light = false;
    }
    if (film) direct(tab, { type: "on", on: light });
    cast.light = light;
    cast.held = false;
    delete cast.since;
    delete cast.ack;
    void send(tab, "Page.stopScreencast").catch(() => {});
    if (!(film && light)) void shoot(tab, size, light ? Math.min(1, by) : 1).catch(() => {});
}

/** `tab` moves, or is about to: small pictures until it has held still, if
 *  it's large, and then one of how it ended up. @param {number} tab */
function stir(tab) {
    const cast = casts.get(tab);
    if (!cast) return;
    if (!cast.light) refilm(tab, cast, true);
    clearTimeout(cast.still);
    cast.still = setTimeout(() => {
        delete cast.still;
        rest(tab);
    }, STILL_MS);
}

/** `tab` holds still: a sharp picture of how it ended up, once a view has
 *  all it was sent. One sent any sooner could be too soon again. @param {number} tab */
function rest(tab) {
    const cast = casts.get(tab);
    if (!cast || cast.still !== undefined || !(cast.light || cast.held)) return;
    if (lookers(tab).some(([, view]) => !view.sent && !view.going)) refilm(tab, cast, false);
}

/** @param {Cast} cast */
function settle(cast) {
    clearTimeout(cast.still);
    delete cast.still;
    cast.light = false;
    delete cast.since;
}

/** The debugger on `tab`, for whoever looks at it. @param {number} tab */
function look(tab) {
    const before = casts.get(tab);
    if (before) return before.ready;
    /** @type {Cast} */
    const cast = {
        shape: "", turning: new Set(),
        ready: keep(tab).then(() => Promise.all([
            // A file or a drag would otherwise open a window of the system's.
            send(tab, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {}),
            send(tab, "Input.setInterceptDrags", { enabled: true }).catch(() => {}),
        ])),
    };
    casts.set(tab, cast);
    cast.ready.catch(() => {
        if (casts.get(tab) !== cast) return;
        casts.delete(tab);
        void unkeep(tab);
    });
    return cast.ready;
}

/** Somebody looks at `tab` no longer. All of it is asked for at once and
 *  none waited for: a page that hangs can't hold it up, nor can another
 *  look at the tab come between. @param {number} tab */
function leave(tab) {
    if (lookers(tab).length) {
        // It may be the one the others' video waited for.
        makeRoom(tab);
        return void draw(tab).catch(() => {});
    }
    if (!casts.delete(tab)) return;
    direct(tab, { type: "stop" });
    dragged.delete(tab);
    decline(tab);
    for (const [method, params] of /** @type {[string, object?][]} */ ([
        ["Page.stopScreencast"], ["Emulation.clearDeviceMetricsOverride"], ["Emulation.setTouchEmulationEnabled", { enabled: false }],
        ["Page.setInterceptFileChooserDialog", { enabled: false }], ["Input.setInterceptDrags", { enabled: false }],
    ])) void send(tab, method, params).catch(() => {});
    void unkeep(tab);
}

/** A dialog nobody is left to answer. @param {number} tab */
function decline(tab) {
    if (!dialogs.delete(tab)) return;
    void send(tab, "Page.handleJavaScriptDialog", { accept: false }).catch(() => {});
    for (const [id] of lookers(tab)) tell({ event: "dialog", view: id, tab, type: null });
}

/** A view's asks one at a time: a key must land where the click before it
 *  put the focus. @param {string} id @param {(view: View) => Promise<unknown>} work */
function inTurn(id, work) {
    const view = viewOf(id);
    delete view.moving;
    const run = view.queue.then(() => limited(work(view), () => { throw new ProtocolError("timeout", "the page isn't answering"); }));
    view.queue = run.catch(() => {});
    return run;
}

/** @param {string} id @param {View} view @param {number | null} tab @param {Size | null} size */
async function turnTo(id, view, tab, size) {
    const before = view.tab;
    if (tab !== before) Object.assign(view, { tab, sent: 0, going: 0, missed: false });
    view.size = size;
    if (before !== null && before !== tab) leave(before);
    if (tab === null) return;
    try {
        await look(tab);
        await draw(tab);
    } catch (error) {
        if (view.tab === tab) view.tab = null;
        throw error;
    }
    if (tab !== before) direct(tab, { type: "key" });
    const picture = casts.get(tab)?.picture;
    if (tab !== before && picture) show(id, view, picture);
    const dialog = dialogs.get(tab);
    if (tab !== before && dialog) tell({ event: "dialog", view: id, tab, ...dialog });
}

/** `next` taken into `waiting`, a move or a turn of the wheel that hasn't
 *  begun: a page slower than the pointer would otherwise go on playing
 *  them after it has stopped. Null for what has to come on its own.
 *  @param {any} waiting @param {any} next */
function merged(waiting, next) {
    const same = (/** @type {string} */ key) => waiting[key] === next[key];
    if (!["kind", "type", "buttons", "modifiers"].every(same)) return null;
    if (next.kind === "touch") {
        const fingers = (/** @type {any} */ { points }) => points.map((/** @type {{ id: number }} */ { id }) => id).join();
        return next.type === "move" && fingers(waiting) === fingers(next) ? next : null;
    }
    if (next.kind !== "mouse") return null;
    if (next.type === "wheel") return { ...next, dx: waiting.dx + next.dx, dy: waiting.dy + next.dy };
    return next.type === "move" ? next : null;
}

/** What has the focus now, told to the view. @param {string} id @param {number} tab */
function sayFocused(id, tab) {
    setTimeout(async () => {
        const what = await inWorld(tab, focused, []).catch(() => null);
        if (views.get(id)?.tab === tab) tell({ event: "focus", view: id, tab, kind: what?.kind ?? null });
    }, FOCUS_MS);
}

/** @param {string} id @param {number} tab @param {{ x: number, y: number } | null} at @returns {Promise<boolean>} */
async function offerSelect(id, tab, at) {
    const select = await inWorld(tab, selectAt, [at]).catch(() => null);
    if (select) tell({ event: "select", view: id, tab, ...select });
    return !!select;
}

/** @param {string} id @param {number} tab @param {any} input */
async function put(id, tab, input) {
    // Nothing else reaches a page with a dialog open.
    if (dialogs.has(tab)) return;
    const { kind } = input;
    const turning = casts.get(tab)?.turning ?? new Set();
    const scrolls = input.type === "wheel" || (kind === "touch" && input.type === "move");
    // What's pointed at is where the page has scrolled to.
    if (!scrolls) await Promise.all(turning);
    /** @param {Promise<unknown>} had */
    const taken = async (had) => {
        if (!scrolls) return void await had;
        const turn = had.catch(() => {}).then(() => turning.delete(turn));
        turning.add(turn);
        if (turning.size >= TURNS) await Promise.race(turning);
    };
    if (kind === "mouse") {
        const { type, x, y, buttons, clicks, dx, dy, modifiers } = input;
        const drag = dragged.get(tab);
        if (drag && (type === "move" || type === "up")) {
            await send(tab, "Input.dispatchDragEvent", { type: type === "up" ? "drop" : "dragOver", x, y, data: drag, modifiers });
            if (type === "move") return;
            dragged.delete(tab);
        }
        if (type === "down" && await offerSelect(id, tab, { x, y })) return;
        const types = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased", wheel: "mouseWheel" };
        await taken(send(tab, "Input.dispatchMouseEvent", {
            type: types[/** @type {keyof typeof types} */ (type)], x, y, modifiers, buttons,
            button: type === "down" || type === "up" || buttons ? "left" : "none", clickCount: clicks,
            ...(type === "wheel" && { deltaX: dx, deltaY: dy }),
        }));
        if (type === "up") sayFocused(id, tab);
    } else if (kind === "touch") {
        const { type, points, modifiers } = input;
        const types = { start: "touchStart", move: "touchMove", end: "touchEnd", cancel: "touchCancel" };
        await taken(send(tab, "Input.dispatchTouchEvent", { type: types[/** @type {keyof typeof types} */ (type)], touchPoints: points, modifiers }));
        if (type === "end" && !points.length) sayFocused(id, tab);
    } else if (kind === "tap") {
        const { x, y } = input;
        if (await offerSelect(id, tab, { x, y })) return;
        await send(tab, "Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 0 }] });
        await send(tab, "Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        sayFocused(id, tab);
    } else if (kind === "key") {
        const { type, key, code, vk, text, modifiers, repeat, commands } = input;
        if (type === "down" && ["ArrowUp", "ArrowDown", " ", "Enter"].includes(key) && await offerSelect(id, tab, null)) return;
        await send(tab, "Input.dispatchKeyEvent", {
            type: type === "up" ? "keyUp" : text ? "keyDown" : "rawKeyDown", key, code, modifiers, autoRepeat: repeat,
            windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(text && { text, unmodifiedText: text }), ...(commands && { commands }),
        });
        if (type === "up" && ["Tab", "Enter", "Escape"].includes(key)) sayFocused(id, tab);
    } else if (kind === "text") {
        await send(tab, "Input.insertText", { text: input.text });
    } else if (kind === "choose") {
        if (input.index !== null) await inWorld(tab, choose, [input.index]);
    }
}

/** @type {Record<string, import("../src/port.js").Op>} */
export const viewOps = {
    /** Every tab with a page in it: the person's own, and agents', with
     *  the session's key. */
    async viewTabs() {
        const state = await read();
        return (await chrome.tabs.query({})).flatMap((tab) => {
            const url = tab.pendingUrl || tab.url || "";
            if (tab.id === undefined || (hostOf(url) === null && !(tab.id in state.tabs))) return [];
            const t = state.tabs[tab.id];
            return [{
                id: tab.id, url, title: unmarked(tab.title ?? ""), loading: tab.status === "loading",
                ...(t && { session: t.session, working: isWorking(tab.id), ...(t.driven && { driven: true }), ...(t.shared && { shared: t.shared.domain, acts: t.shared.acts === true }) }),
            }];
        });
    },

    viewStart({ view }) {
        views.set(String(view), { tab: null, size: null, sent: 0, going: 0, missed: false, queue: Promise.resolve() });
        return null;
    },

    async viewEnd({ view }) {
        const { tab } = viewOf(view);
        views.delete(String(view));
        if (tab !== null) leave(tab);
        return null;
    },

    /** What a view shows, and the size it has to show it in. */
    viewShow: ({ view, tab, size }) => inTurn(String(view), (found) => turnTo(String(view), found, /** @type {number | null} */ (tab), /** @type {Size | null} */ (size))),

    /** The view has a picture it was sent. */
    viewAck({ view, video }) {
        const found = viewOf(view);
        if (video) found.going = Math.max(0, found.going - 1);
        else found.sent = Math.max(0, found.sent - 1);
        if (found.tab === null) return null;
        if (video) {
            makeRoom(found.tab);
            rest(found.tab);
            return null;
        }
        const picture = casts.get(found.tab)?.picture;
        if (found.missed && picture) show(String(view), found, picture);
        goOn(found.tab);
        rest(found.tab);
        return null;
    },

    /** The person's pointer, keys and text in the tab their view shows. */
    viewInput({ view, tab, input }) {
        const id = String(view);
        const { moving } = viewOf(id);
        const both = moving?.tab === tab ? merged(moving.input, input) : null;
        if (moving && both) {
            moving.input = both;
            return moving.run;
        }
        const each = { tab, input, run: /** @type {Promise<unknown>} */ (Promise.resolve()) };
        each.run = inTurn(id, async (found) => {
            if (found.moving === each) delete found.moving;
            // It may have turned to another meanwhile, which this wasn't meant for.
            if (found.tab === null || found.tab !== tab || !await usable(found.tab)) return;
            stir(found.tab);
            await put(id, found.tab, each.input);
        });
        viewOf(id).moving = each;
        return each.run;
    },

    /** What's selected there. */
    viewCopy: ({ view }) => inTurn(String(view), async (found) => found.tab !== null && await usable(found.tab) ? inWorld(found.tab, selected, []) : ""),

    /** A page's dialog answered. Not in turn: what's before it may be waiting for it. */
    async viewDialog({ view, accept, text }) {
        const { tab } = viewOf(view);
        if (tab === null || !await usable(tab) || !dialogs.delete(tab)) return null;
        await send(tab, "Page.handleJavaScriptDialog", { accept: accept === true, ...(typeof text === "string" && { promptText: text }) });
        for (const [id] of lookers(tab)) tell({ event: "dialog", view: id, tab, type: null });
        return null;
    },

    /** A tab of the person's own. */
    async viewOpen({ url }) {
        const { id } = await chrome.tabs.create({ url: String(url), active: false, windowId: await window() });
        if (id === undefined) throw new ProtocolError("failed", "the new tab has no id");
        return { tab: id };
    },

    /** The tab's page moved: an address, back, forward, or loaded again. */
    async viewGo({ tab, to }) {
        const id = /** @type {number} */ (tab);
        if (!await usable(id)) throw new ProtocolError("in-use", "take the tab over first");
        if (to === "back") await chrome.tabs.goBack(id).catch(() => {});
        else if (to === "forward") await chrome.tabs.goForward(id).catch(() => {});
        else if (to === "reload") await chrome.tabs.reload(id);
        else await chrome.tabs.update(id, { url: String(to) });
        return null;
    },

    async viewClose({ tab }) {
        await chrome.tabs.remove(/** @type {number} */ (tab)).catch(() => {});
        return null;
    },

    /** An agent's tab in the person's hands, or given back. */
    async viewTake({ tab, on }) {
        const id = /** @type {number} */ (tab);
        await drive(id, on === true);
        if (on !== true) decline(id);
        await limited(draw(id).catch(() => {}), () => {});
        return null;
    },
};

/** Views end with the link: the Hub starts them again.
 *  @param {typeof out} to */
export function viewsTo(to) {
    out = to;
    const tabs = [...views.values()].flatMap(({ tab }) => tab ?? []);
    views.clear();
    for (const tab of tabs) leave(tab);
}

/** Whether somebody is there to answer a dialog of `tab`'s; and if so, told
 *  of it. @param {number} tab @param {{ type: string, message: string, value: string }} dialog */
export async function askViewer(tab, dialog) {
    if (dialog.type === "beforeunload" || !lookers(tab).length || !await usable(tab)) return false;
    dialogs.set(tab, dialog);
    for (const [id] of lookers(tab)) tell({ event: "dialog", view: id, tab, ...dialog });
    return true;
}

/** Follow the pages looked at. Called once, as the worker starts.
 *  @param {() => Promise<number>} openIn the window new tabs go to */
export function watchViews(openIn) {
    window = openIn;
    chrome.debugger.onEvent.addListener(({ tabId: tab }, method, params) => {
        const cast = tab === undefined ? undefined : casts.get(tab);
        if (tab === undefined || !cast) return;
        const event = /** @type {any} */ (params);
        if (method === "Page.screencastFrame") {
            clearTimeout(cast.late);
            cast.drawn?.();
            const { deviceWidth: width, deviceHeight: height } = event.metadata;
            cast.picture = { data: event.data, width, height };
            cast.ack = event.sessionId;
            for (const [id, view] of lookers(tab)) show(id, view, cast.picture);
            goOn(tab);
            if (cast.ack !== undefined) cast.held = true;
            // One that comes now and then, as a caret blinks, is shown sharp.
            const now = Date.now();
            if (cast.since === undefined || now - (cast.last ?? 0) >= MOVING_MS) cast.since = now;
            cast.last = now;
            if (cast.still !== undefined || now - cast.since >= LASTING_MS) stir(tab);
        } else if (method === "Page.javascriptDialogClosed") {
            if (dialogs.delete(tab)) for (const [id] of lookers(tab)) tell({ event: "dialog", view: id, tab, type: null });
        } else if (method === "Page.fileChooserOpened") {
            for (const [id] of lookers(tab)) tell({ event: "note", view: id, text: "Uploading a file isn’t possible here yet." });
        } else if (method === "Input.dragIntercepted") {
            dragged.set(tab, event.data);
        }
    });
    chrome.debugger.onDetach.addListener(({ tabId: tab }) => {
        if (tab === undefined || !casts.delete(tab)) return;
        dialogs.delete(tab);
        dragged.delete(tab);
        for (const [id, view] of lookers(tab)) {
            view.tab = null;
            tell({ event: "gone", view: id, tab });
        }
    });
    // A page somebody uses opened another: the view follows it there.
    chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId }) => {
        if (!lookers(sourceTabId).length || !await usable(sourceTabId)) return;
        for (const [id] of lookers(sourceTabId)) tell({ event: "popup", view: id, tab: tabId, from: sourceTabId });
    });
    let due = false;
    const changed = () => {
        if (due || !views.size) return;
        due = true;
        setTimeout(() => {
            due = false;
            tell({ event: "tabs" });
        }, 150);
    };
    chrome.tabs.onUpdated.addListener(changed);
    chrome.tabs.onCreated.addListener(changed);
    chrome.tabs.onRemoved.addListener(changed);
    onRested(changed);
}
