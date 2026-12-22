/**
 * The extension as a Hub loads it into its own Chromium
 * (`headless/browser/own-browser.js`): the same tabs, outlines and steps,
 * with the Hub at the other end instead of an agex.studio page. No page
 * can reach it. It connects out to the Hub, by the address and the token
 * the Hub writes beside it at each start (`link.json`).
 *
 * Nobody may be at this browser, so a page's own dialogs are answered at
 * once, and the agent is told of each, unless its owner is using that tab
 * from a device of theirs (`view.js`). Its tabs open in a window of their
 * own, which starts minimized.
 */

import { actOps } from "../src/act.js";
import { hostOf } from "../src/grants.js";
import { pageOps, settled } from "../src/pages.js";
import { servePort } from "../src/port.js";
import { ProtocolError } from "../src/protocol.js";
import { change, read } from "../src/registry.js";
import { forgetAll, openBlank, start, tabOps, watchTabs } from "../src/tabs.js";
import { inWorld, onAttached, rest, send, watchWork } from "../src/work.js";
import { askViewer, viewOps, viewsTo, watchViews } from "./view.js";

/** A page's own dialog, as much of it as the agent is told. */
const DIALOG_MAX = 200;
/** How long a read waits for a page's text to hold still, when it isn't
 *  told to. */
const DRAW_MS = 5_000;
/** How long `open` waits for the page to load. */
const OPEN_MS = 20_000;

/** What each tab's page has said in dialogs since its last step began.
 *  @type {Map<number, string[]>} */
const said = new Map();

/** How each tab's last load failed, while it shows that.
 *  @type {Map<number, string>} */
const failed = new Map();

/** @type {Promise<number> | undefined} */
let opening;

/** The window the agents' tabs open in, made when there's none.
 *  @returns {Promise<number>} */
function agentsWindow() {
    opening ??= (async () => {
        const { agents } = /** @type {{ agents?: number }} */ (await chrome.storage.session.get("agents"));
        if (agents !== undefined && await chrome.windows.get(agents).catch(() => null)) return agents;
        const made = await chrome.windows.create({ url: "about:blank", focused: false, state: "minimized" });
        if (made?.id === undefined) throw new Error("the browser made no window");
        await chrome.storage.session.set({ agents: made.id });
        return made.id;
    })().finally(() => { opening = undefined; });
    return opening;
}

/** A step, and what else it led to: tabs it opened, and dialogs.
 *  @param {import("../src/port.js").Op} act @returns {import("../src/port.js").Op} */
const step = (act) => async (req, port) => {
    const tab = /** @type {number} */ (req.tab);
    const before = Object.keys((await read()).tabs);
    said.delete(tab);
    const result = /** @type {object} */ (await act(req, port));
    // in turn, after a tab just opened has been taken into the registry
    const opened = await change((state) => Object.keys(state.tabs).find((id) => state.tabs[id].opener === tab && !before.includes(id)));
    const at = opened === undefined ? null : await chrome.tabs.get(Number(opened)).catch(() => null);
    const dialogs = said.get(tab);
    return {
        ...result,
        ...(dialogs && { dialogs }),
        ...(at && { opened: { tab: Number(opened), url: at.pendingUrl || at.url || "" } }),
    };
};

/** @type {Record<string, import("../src/port.js").Op>} */
const ops = {
    ping: () => null,
    async quit() {
        for (const { id } of await chrome.windows.getAll()) if (id !== undefined) await chrome.windows.remove(id);
        return null;
    },
    session: tabOps.session,
    tabs: tabOps.tabs,
    close: tabOps.close,
    share: tabOps.share,
    unshare: tabOps.unshare,
    shareMode: tabOps.shareMode,
    /** One of its tabs about to be put in the person's hands: what was
     *  read of it is the page as it was before. */
    async show({ session, tab }) {
        const id = Number(tab);
        await change((state) => {
            const t = state.tabs[id];
            if (t?.session !== session) throw new ProtocolError("not-found", `tab ${id} isn't one of this session's`);
            t.reads = (t.reads ?? 0) + 1;
        });
        await rest(id);
        return null;
    },
    ...viewOps,
    /** A tab opened on `url`, and its load waited for. As in a person's
     *  browser, the debugger isn't on it until there's work to do there. */
    async open({ session, url }) {
        const tab = await openBlank(String(session), String(url), await agentsWindow());
        try {
            failed.delete(tab);
            await chrome.tabs.update(tab, { url: String(url) });
            await settled(tab, OPEN_MS);
            const blocked = await change((state) => state.tabs[tab]?.blocked);
            if (blocked && !blocked.newTab) throw new ProtocolError("not-granted", `the page went on to ${hostOf(blocked.url) ?? blocked.url}, which this session holds no grant for`);
            const error = failed.get(tab);
            if (error) throw new ProtocolError("failed", `the page didn't load: ${error}`);
            return { tab };
        } catch (error) {
            if (!(await read()).tabs[tab]?.driven) await chrome.tabs.remove(tab).catch(() => {});
            throw error;
        }
    },
    ...pageOps,
    async read(req, port) {
        // Many pages draw their content after they load, and an agent here reads at once.
        const { settle, ...rest } = req;
        const { settled: still, ...outline } = /** @type {{ settled?: false }} */ (await pageOps.read({ ...rest, settle: settle || DRAW_MS }, port));
        const status = await inWorld(/** @type {number} */ (req.tab), () => /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType("navigation")[0])?.responseStatus ?? 0, []).catch(() => 0);
        return { ...outline, ...(settle && still === false && { settled: false }), ...(status >= 400 && { status }) };
    },
    ...Object.fromEntries(Object.entries(actOps).map(([kind, act]) => [kind, step(act)])),
};

watchTabs();
start({ starts: false }); // `connect` empties the registry, in time for the Hub's first call
watchWork(async () => (await chrome.tabs.query({})).flatMap(({ id }) => id ?? []));
watchViews(agentsWindow);
onAttached((tab) => send(tab, "Page.enable"));
chrome.webNavigation.onErrorOccurred.addListener(({ tabId, frameId, error }) => { if (frameId === 0) failed.set(tabId, error); });
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => { if (frameId === 0) failed.delete(tabId); });
chrome.tabs.onRemoved.addListener((tab) => { failed.delete(tab); said.delete(tab); });
chrome.debugger.onEvent.addListener(async ({ tabId }, method, params) => {
    if (tabId === undefined || method !== "Page.javascriptDialogOpening") return;
    const { type, message, defaultPrompt = "" } = /** @type {{ type: string, message: string, defaultPrompt?: string }} */ (params);
    if (await askViewer(tabId, { type, message: message.slice(0, 2000), value: defaultPrompt })) return;
    const quoted = JSON.stringify(message.slice(0, DIALOG_MAX));
    if (type !== "beforeunload") {
        said.set(tabId, [...(said.get(tabId) ?? []), type === "alert" ? `the page said ${quoted}` : `the page asked ${quoted}, and was answered no`]);
    }
    void send(tabId, "Page.handleJavaScriptDialog", { accept: type === "alert" || type === "beforeunload" }).catch(() => {});
});

/** @type {WebSocket | undefined} */
let link;

async function connect() {
    if (link) return;
    // the tab ids of an earlier run of the browser are stale, and this is kept only for this one
    if (!(await chrome.storage.session.get("begun")).begun) {
        await forgetAll();
        await chrome.storage.session.set({ begun: true });
    }
    const { url, token } = await (await fetch(chrome.runtime.getURL("link.json"))).json();
    if (link) return;
    const socket = link = new WebSocket(url);
    /** @type {Set<(message: unknown) => void>} */
    const heard = new Set();
    /** @type {any} as much of a port as it takes */
    const port = {
        onMessage: { addListener: (/** @type {(message: unknown) => void} */ fn) => heard.add(fn) },
        postMessage: (/** @type {unknown} */ message) => socket.send(JSON.stringify(message)),
        disconnect: () => socket.close(),
    };
    servePort(port, { allows: () => true, ops, version: chrome.runtime.getManifest().version });
    let joined = false;
    socket.onopen = () => { joined = true; socket.send(token); viewsTo(port); };
    socket.onmessage = ({ data }) => { for (const fn of heard) fn(JSON.parse(data)); };
    socket.onclose = () => {
        link = undefined;
        viewsTo(null);
        if (joined) setTimeout(() => void connect(), 1000);
    };
}

// The Hub's pings keep the worker up. Should it stop, or not get through,
// this starts it and connects again.
void chrome.alarms.create("link", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => void connect());
void connect();
