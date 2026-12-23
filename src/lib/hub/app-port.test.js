import { expect, it, onTestFinished, vi } from "vitest";
import { LOST, appPortClient, serveAppPort } from "./app-port.js";
import { portChannels } from "./port-channels.js";

/** Two ends of one connection, counting what's on its way. */
function link() {
    const seen = { largest: 0, waiting: 0, most: 0 };
    const over = (to) => (message) => {
        if (message.part) {
            seen.largest = Math.max(seen.largest, message.part.length);
            seen.most = Math.max(seen.most, ++seen.waiting);
        }
        setTimeout(() => {
            if (message.part) seen.waiting--;
            to().receive(structuredClone(message));
        });
    };
    const a = portChannels(over(() => b));
    const b = portChannels(over(() => a));
    onTestFinished(() => { a.close(); b.close(); });
    return { a, b, seen };
}

function pair(handlers, options) {
    const { a, b, seen } = link();
    const served = serveAppPort(a.open("one"), handlers);
    const client = appPortClient(b.open("one"), options);
    return { a, b, seen, served, client };
}

it("sends a large value in small parts, a few at a time, beside other calls", async () => {
    const big = new Uint8Array(3_000_000).map((_, i) => i % 251);
    const { client, seen } = pair({ big: async () => big, small: async ({ n }) => ({ n, none: undefined }) });
    const [value, small] = await Promise.all([client.request("big"), client.request("small", { n: 10n })]);
    expect(Buffer.compare(value, big)).toBe(0);
    expect(small.n).toBe(10n);
    expect(seen.largest).toBeLessThanOrEqual(256 * 1024);
    expect(seen.most).toBeLessThanOrEqual(6);
});

it("holds no small message back for the ones before it, but keeps to a bound", async () => {
    const sent = [];
    const channels = portChannels((message) => sent.push(message));
    onTestFinished(() => channels.close());
    const port = channels.open("one");
    for (let n = 0; n < 40; n++) port.postMessage({ n });
    await vi.waitFor(() => expect(sent.length).toBe(40));
    for (let n = 40; n < 100; n++) port.postMessage({ n });
    await vi.waitFor(() => expect(sent.length).toBe(64));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent.length).toBe(64);
    for (let n = 0; n < 64; n++) channels.receive({ type: "port", id: "one", ack: true });
    expect(sent.length).toBe(100);
});

it("keeps an error's judgment, streams events and stops what's cancelled", async () => {
    const aborted = vi.fn();
    const { client } = pair({
        fail: async () => { throw Object.assign(new TypeError("busy"), { transient: true, description: "Try later" }); },
        stream: async (_, { signal, onEvent }) => {
            onEvent("a");
            await new Promise((_, reject) => signal.addEventListener("abort", () => { aborted(); reject(signal.reason); }));
        },
    });
    await expect(client.request("fail")).rejects.toMatchObject({ name: "TypeError", message: "busy", transient: true, description: "Try later" });
    await expect(client.request("constructor")).rejects.toThrow(/can’t do that/);
    const stop = new AbortController();
    const events = [];
    const call = client.request("stream", null, { signal: stop.signal, onEvent: (event) => events.push(event) });
    await vi.waitFor(() => expect(events).toEqual(["a"]));
    stop.abort(new Error("gone"));
    await expect(call).rejects.toThrow("gone");
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce());
});

it("ends calls and questions when either side goes, and never sends one again", async () => {
    const onQuestion = vi.fn();
    let signal;
    const { a, client, served } = pair({ wait: (_, options) => { ({ signal } = options); return new Promise(() => {}); } }, { onQuestion });
    served.ask({ kind: "pause", calls: 10, model: false });
    await vi.waitFor(() => expect(onQuestion).toHaveBeenCalledWith({ kind: "pause", calls: 10, model: false }));
    const call = client.request("wait");
    const lost = expect(call).rejects.toThrow(LOST);
    await vi.waitFor(() => expect(signal).toBeDefined());
    served.close();
    await lost;
    expect(signal.aborted).toBe(true);
    expect(onQuestion).toHaveBeenLastCalledWith(null);
    await expect(client.request("wait")).rejects.toThrow(LOST);
    a.close();
});
