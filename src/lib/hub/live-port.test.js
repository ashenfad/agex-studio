import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { serveLivePort } from "./live-port.js";

class Frame {}
beforeEach(() => {
    vi.stubGlobal("HTMLIFrameElement", Frame);
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible", activeElement: null }));
});
/** @type {(() => void)[]} */
let closers = [];
afterEach(() => {
    for (const close of closers.splice(0)) close();
    vi.unstubAllGlobals();
});

/** A device showing an app, and what it told the Hub. */
function device(act) {
    const { port1: hub, port2 } = new MessageChannel();
    const heard = [];
    hub.onmessage = ({ data }) => heard.push(data);
    const close = serveLivePort(port2, { act, app: () => "print" });
    closers.push(close, () => hub.close());
    return { hub, heard, close };
}
const none = { images: [], isError: false };

it("answers with what came of the actions, or why nothing did", async () => {
    const act = vi.fn(async ([{ read }]) => {
        if (read === "#bad") throw new Error("no page");
        return { ...none, text: read };
    });
    const { hub, heard } = device(act);
    hub.postMessage({ type: "here", id: "a" });
    hub.postMessage({ type: "act", id: "b", actions: [{ read: "#one" }] });
    hub.postMessage({ type: "act", id: "c", actions: [{ read: "#bad" }] });
    await vi.waitFor(() => expect(heard).toHaveLength(4));
    expect(heard).toEqual([
        { type: "used", visible: true }, { type: "answer", id: "a" },
        { type: "answer", id: "b", app: "print", output: { ...none, text: "#one" } },
        { type: "answer", id: "c", app: "print", output: { text: "no page", images: [], isError: true } },
    ]);
});

it("stops what the Hub stops, and everything once closed", async () => {
    const signals = [];
    const { hub, heard, close } = device((_, signal) => new Promise((resolve, reject) => {
        signals.push(signal);
        signal.addEventListener("abort", () => reject(signal.reason));
    }));
    for (const id of ["a", "b"]) hub.postMessage({ type: "act", id, actions: [] });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    hub.postMessage({ type: "stop", id: "a" });
    await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
    expect(signals[1].aborted).toBe(false);
    close();
    expect(signals[1].aborted).toBe(true);
    await vi.waitFor(() => expect(heard.at(-1)).toEqual({ type: "disconnect" }));
    expect(heard.some(({ type }) => type === "answer")).toBe(false);
});

it("says when the page is used, in the app too, and when it's out of sight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const { heard } = device(async () => ({ ...none, text: "" }));
    const uses = async (count) => { await vi.waitFor(() => expect(heard).toHaveLength(count)); };
    await uses(1);
    window.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(1000);
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("keydown"));
    await uses(2);
    vi.advanceTimersByTime(1000);
    document.activeElement = new Frame();
    window.dispatchEvent(new Event("blur"));
    await uses(3);
    document.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await uses(4);
    expect(heard.map(({ visible }) => visible)).toEqual([true, true, true, false]);
});
