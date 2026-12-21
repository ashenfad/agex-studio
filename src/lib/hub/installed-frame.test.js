import { setImmediate } from "node:timers/promises";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { installedApps } from "../app-catalog.js";
import { buildAppPage } from "../app-html.js";
import { APPS_ORIGIN } from "../apps-origin.js";
import { installedAppKey } from "./app-calls.js";
import { playInstalled } from "./installed-frame.js";
import { BOOT_PATH } from "./offline-frame.js";

const app = { hubId: "hub", appId: "app", revision: "r1", databaseId: "db" };
const ready = { type: "agex-host-ready", assets: 1 };
const insert = { type: "agex-db", id: "x", op: "query", args: ["INSERT INTO events VALUES (?)", ["Meeting"]] };

beforeEach(async () => {
    onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("location", { origin: "https://studio.example" });
    const page = await buildAppPage({ "app/index.html": "<html><head></head><body>Calendar</body></html>" }, { workerSources: {} });
    vi.spyOn(installedApps, "open").mockResolvedValue({ ...app, page });
    vi.spyOn(installedApps, "preferences").mockResolvedValue({ view: "month" });
    vi.spyOn(installedApps, "savePreferences").mockResolvedValue();
});

async function setup(options = {}) {
    const posted = [];
    const frame = { contentWindow: { postMessage: (data, origin) => {
        expect(origin).toBe(APPS_ORIGIN);
        posted.push(data);
    } } };
    const send = (data, overrides) => window.dispatchEvent(Object.assign(new Event("message"), {
        source: frame.contentWindow, origin: APPS_ORIGIN, data, ...overrides,
    }));
    const db = { query: vi.fn().mockResolvedValue({ changes: 1 }), transaction: vi.fn(), call: vi.fn() };
    let locked = false;
    const exclusive = vi.fn(async (fn) => {
        locked = true;
        try { return await fn(); } finally { locked = false; }
    });
    const onWrite = vi.fn(() => expect(locked).toBe(true));
    const onError = vi.fn();
    const dispose = await playInstalled(frame, app, { id: "db", db, exclusive }, { onWrite, onError, ...options });
    onTestFinished(dispose);
    expect(frame.src).toBe(APPS_ORIGIN + BOOT_PATH);
    send(ready);
    return { posted, send, dispose, db, exclusive, onWrite, onError };
}

it("serves the pinned page to its own window only, reseeded on every reload", async () => {
    const { send, posted, exclusive, dispose } = await setup();
    expect(posted[0]).toMatchObject({ type: "agex-host-init", html: expect.stringContaining('"view":"month"') });
    const save = { type: "agex-app-storage", data: { view: "day" }, appId: "other" };
    for (const wrong of [{ source: {} }, { origin: "https://other.example" }]) {
        for (const msg of [ready, save, insert, { type: "agex-task", id: "1" }]) send(msg, wrong);
    }
    send({ ...save, data: { view: 1 } });
    expect(posted).toHaveLength(1);
    expect(exclusive).not.toHaveBeenCalled();
    expect(installedApps.savePreferences).not.toHaveBeenCalled();
    send(save);
    send(ready);
    expect(installedApps.savePreferences).toHaveBeenCalledWith("hub", "app", { view: "day" });
    expect(posted[1].html).toContain('"view":"day"');
    dispose();
    send(ready);
    send(insert);
    expect(posted).toHaveLength(2);
    expect(exclusive).not.toHaveBeenCalled();
});

it("holds the replica lock through write tracking, and reports a failed tracker separately", async () => {
    const { send, db, posted, exclusive, onWrite, onError } = await setup();
    send({ ...insert, databaseId: "other" });
    await setImmediate();
    expect(db.query).toHaveBeenCalledWith(...insert.args);
    expect(onWrite).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    onWrite.mockRejectedValueOnce(new Error("tracker failed"));
    const statements = [["UPDATE events SET name = ?", ["Changed"]]];
    send({ ...insert, op: "transaction", args: [statements] });
    await setImmediate();
    expect(db.transaction).toHaveBeenCalledWith(statements);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "tracker failed" }));
    expect(posted.at(-1)).toMatchObject({ type: "agex-db-result", id: "x", error: null });
    db.query.mockResolvedValue({ changes: 0 });
    send({ ...insert, args: ["SELECT * FROM events;"] });
    await setImmediate();
    expect(exclusive).toHaveBeenCalledTimes(3);
    expect(onWrite).toHaveBeenCalledTimes(2);
});

it("rejects schema changes before executing any statement, including the KV helper's lazy CREATE", async () => {
    const { send, db, posted, onWrite } = await setup();
    send({ ...insert, args: ["SELECT 1; CREATE TABLE t (id)"] });
    send({ ...insert, args: ["PRAGMA user_version = 5"] });
    send({ ...insert, op: "transaction", args: [[insert.args, ["DROP TABLE events"]]] });
    db.call.mockRejectedValue(new Error("no such table: _agex_kv"));
    send({ ...insert, op: "kv", args: ["get", { store: "default", key: "ab" }] });
    await setImmediate();
    expect(db.query).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
    expect(onWrite).not.toHaveBeenCalled();
    expect(posted).toHaveLength(5);
    for (const result of posted.slice(1)) expect(result.error.message).toMatch(/Hub/);
});

it("replies offline without scheduling paid work or exposing host-only services", async () => {
    const { send, posted } = await setup();
    for (const op of ["model", "task", "cache-get", "fetch", "notify"]) send({ type: "agex-" + op, id: op });
    expect(posted.slice(1).map((msg) => msg.type)).toEqual([
        "agex-model-end", "agex-task-result", "agex-cache-get-result", "agex-fetch-result", "agex-notify-result",
    ]);
    for (const result of posted.slice(1)) expect(result.error.message ?? result.error).toMatch(/unavailable/);
});

it("pins connected calls to the installation and drops DB replies to a replaced document", async () => {
    const { port1, port2 } = new MessageChannel();
    onTestFinished(() => port1.close());
    const { send, posted } = await setup({ callsPort: port2 });
    const request = new Promise((resolve) => { port1.onmessage = ({ data }) => resolve(data); });
    send({ type: "agex-task", id: "m", appId: "other", key: "fake" });
    expect(await request).toMatchObject({ key: installedAppKey(app), type: "agex-task" });
    send(insert);
    send(ready);
    await setImmediate();
    expect(posted.map((msg) => msg.type)).toEqual(["agex-host-init", "agex-host-init"]);
});

it("reconnects future calls on the same frame without retrying an uncertain request", async () => {
    const { dispose, posted, send } = await setup();
    const request = (id) => send({ type: "agex-task", id, inputs: { value: id } });
    request("offline");
    expect(posted.at(-1).error).toMatch(/offline/);
    for (const id of ["first", "second"]) {
        const { port1, port2 } = new MessageChannel();
        onTestFinished(() => port1.close());
        const received = new Promise(resolve => { port1.onmessage = ({ data }) => resolve(data); });
        dispose.connect(port2);
        request(id);
        expect(await received).toMatchObject({ type: "agex-task", args: { inputs: { value: id } } });
        dispose.disconnect();
        expect(posted.at(-1)).toMatchObject({ id, error: expect.stringMatching(/may have run/) });
    }
    expect(posted.filter(m => m.type === "agex-host-init")).toHaveLength(1);
});
