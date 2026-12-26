import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { appDigest, readApp } from "../src/lib/app-files.js";
import { PortHost } from "../src/lib/hub/port-host.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { LivePreviews } from "./apps/live.mjs";
import { SiteApprovals } from "./approvals.mjs";
import { createManagedBrowser } from "./browser/index.js";
import { step, use } from "./check/scripted.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

const runner = { worker: { target: "browser", factory: async () => { throw new Error("unexpected worker"); } } };
const look = (more = {}) => use("test_app", { live: true, actions: [{ read: "h1" }], ...more });

/** A Hub with session `home`, whose app is one page. */
async function hub(steps, times) {
    const root = mkdtempSync(join(tmpdir(), "hub-live-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    const ws = await store.open("home");
    await ws.files.write("app/index.html", "<h1>Before</h1>");
    await ws.commit({});
    await ws.close();
    const model = new ScriptedProvider(steps);
    const live = new LivePreviews(times);
    const browser = createManagedBrowser();
    const studio = await openSessions({ store, model, runner, ledger, live, browser, approvals: new SiteApprovals() });
    // Only a Hub with previews offers this.
    const host = new PortHost(studio, { ledger, live, apps: /** @type {any} */ ({ open() {} }) });
    onTestFinished(async () => {
        host.close();
        await studio.close();
        await browser.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    async function connect() {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1);
        const remote = new RemoteHub();
        await remote.connect(port2);
        await remote.openSession("home");
        return remote;
    }
    /** The results of a turn's tools. */
    async function turn(remote, text = "Look at this") {
        const ended = Promise.withResolvers();
        const leave = remote.watch("home", update => { if (update.type === "ended") ended.resolve(update); });
        await remote.send("home", text);
        await ended.promise;
        leave();
        const parts = (await remote.getRuns("home")).at(-1).messages.flatMap(message => message.parts);
        return parts.filter(part => part.kind === "tool_result").map(part => ({ text: String(part.content), images: part.images ?? [], isError: !!part.isError }));
    }
    const { ws: open } = (await (await connect()).openSession("home"), studio.opened("home"));
    const shown = appDigest(await readApp(open));
    return { studio, ws: open, live, connect, turn, shown };
}

/** A device showing the app. `answer` gives what it says to a message. */
async function device(remote, answer) {
    const port = await remote.livePort("home");
    const heard = [];
    port.onmessage = ({ data }) => {
        if (data.closed) return;
        heard.push(data.type);
        const reply = answer(data);
        if (reply) port.postMessage({ type: "answer", id: data.id, ...reply });
    };
    return {
        heard,
        used: (visible = true) => port.postMessage({ type: "used", visible }),
        close: () => port.postMessage({ type: "disconnect" }),
    };
}
const says = (text, app, more = {}) => data => (data.type === "act" ? { app, output: { text, images: [], isError: false, ...more } } : {});
/** Long enough for a port's messages to have come. */
const settled = () => new Promise(resolve => setTimeout(resolve, 50));

it("acts on the device used last, one in sight before one that isn't", async () => {
    const { connect, turn, shown } = await hub([look(), step({ text: "ok" }), look(), step({ text: "ok" }), look(), step({ text: "ok" })]);
    const remote = await connect();
    expect(remote.capabilities).toContain("live");
    const desk = await device(remote, says("on the desk", shown));
    const phone = await device(await connect(), says("on the phone", shown, { images: [{ data: "iVBOR", format: "png", more: 1 }] }));
    const [first] = await turn(remote);
    expect(first).toMatchObject({ text: "on the phone", isError: false });
    expect(first.images).toHaveLength(1);
    desk.used();
    await settled();
    expect((await turn(remote))[0].text).toBe("on the desk");
    desk.used(false);
    await settled();
    expect((await turn(remote))[0].text).toBe("on the phone");
});

it("passes over a device that says nothing, and sends it no actions", async () => {
    const { connect, turn, shown } = await hub([look(), step({ text: "ok" }), look(), step({ text: "ok" })], { hereMs: 60 });
    const remote = await connect();
    const desk = await device(remote, says("on the desk", shown));
    const asleep = await device(remote, () => null);
    expect((await turn(remote))[0].text).toBe("on the desk");
    expect(asleep.heard).toEqual(["here", "stop"]);
    desk.close();
    await settled();
    const [none] = await turn(remote);
    expect(none.isError).toBe(true);
    expect(none.text).toContain("may be asleep");
});

it("says when the preview lacks what the turn changed", async () => {
    const { connect, turn, shown, ws } = await hub([look(), step({ text: "ok" })]);
    const remote = await connect();
    await device(remote, says("Before", shown));
    await ws.files.write("app/index.html", "<h1>After</h1>");
    expect((await turn(remote))[0].text).toMatch(/^Before\nThe preview doesn't have your latest changes/);
});

it("fails with the app open nowhere, with stand-ins, and when the device goes or sends nonsense", async () => {
    const { connect, turn, shown } = await hub([
        look(), look({ standIns: [{ url: "https://a.example/" }] }), step({ text: "ok" }), look(), step({ text: "ok" }), look(), step({ text: "ok" }),
    ]);
    const remote = await connect();
    const [nowhere, standIns] = await turn(remote);
    expect(nowhere.text).toContain("open on no connected device");
    expect(standIns.text).toContain("standIns are for a hidden test");
    const going = await device(remote, data => (data.type === "act" ? going.close() : {}));
    expect((await turn(remote))[0].text).toContain("some of the actions may have been done");
    await device(remote, says(7, shown));
    const [nonsense] = await turn(remote);
    expect(nonsense).toMatchObject({ isError: true });
    expect(nonsense.text).toContain("can't read");
});

it("stops the device when the turn is stopped, or takes too long", async () => {
    const { connect, turn, studio } = await hub([look(), step({ text: "ok" }), look(), step({ text: "ok" })], { actMs: 100 });
    const remote = await connect();
    const { heard } = await device(remote, data => (data.type === "act" ? null : {}));
    expect((await turn(remote))[0].text).toContain("were stopped");
    expect(heard).toEqual(["here", "act", "stop"]);
    void turn(remote);
    await vi.waitFor(() => expect(heard.at(-1)).toBe("act"));
    await studio.hub.stop("home");
    await vi.waitFor(() => expect(heard.at(-1)).toBe("stop"));
});

it("leaves the preview alone in a turn the owner didn't start, and to a delegate", async () => {
    const act = vi.fn();
    const [test] = createManagedBrowser().tools({ ws: null, reach: /** @type {any} */ ({ live: act, attended: () => false }) });
    const args = { live: true, actions: [] };
    expect((await test.call(args)).text).toContain("the person didn't start this turn");
    expect(act).not.toHaveBeenCalled();
    const [delegate] = createManagedBrowser().tools({ ws: null, reach: /** @type {any} */ ({}) });
    expect((await delegate.call(args)).text).toContain("the session that asked you");
});
