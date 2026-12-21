import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket as Socket } from "ws";
import { ReconnectHost } from "../../src/lib/hub/host.js";
import { RemoteHub } from "../../src/lib/hub/remote.js";
import { connectHub } from "./client.js";
import { listenHub } from "./server.mjs";

const origin = "http://127.0.0.1:5173";
const token = crypto.randomUUID();

// The browser supplies its Origin itself. Exercise its client API over
// real loopback sockets, including the upgrade headers checked by Node.
function from(origin, headers = {}) {
    vi.stubGlobal("WebSocket", class extends Socket {
        constructor(url) {
            super(url, { origin, headers });
        }
    });
}

async function setup(serve) {
    from(origin);
    const server = await listenHub({ serve, origin, token });
    onTestFinished(() => server.close());
    return server;
}

afterEach(() => vi.unstubAllGlobals());

it("rejects invalid peers before exposing a port", async () => {
    const serve = vi.fn();
    const { url } = await setup(serve);
    expect(url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/hub$/);
    await expect(connectHub({ url, token: "short" })).rejects.toThrow(/token/);
    await expect(connectHub({ url: url + "?query", token })).rejects.toThrow(/URL/);
    await expect(connectHub({ url, token: crypto.randomUUID() })).rejects.toThrow(/failed/);
    from("https://untrusted.example");
    await expect(connectHub({ url, token })).rejects.toThrow(/failed/);
    from(origin, { Host: "untrusted.example" });
    await expect(connectHub({ url, token })).rejects.toThrow(/failed/);
    expect(serve).not.toHaveBeenCalled();
});

it("passes sessions, bytes and ordered turn events through the existing Hub protocol", async () => {
    const bytes = new Uint8Array([0, 127, 255]);
    const view = { files: { read: () => bytes }, close() {} };
    const chat = { ws: { store: { resolve: async () => view } } };
    let emit;
    const hub = {
        openSession: async (name) => ({ name }),
        watch: (_name, listener) => {
            emit = listener;
            return () => {};
        },
        sendTracked: vi.fn(async () => ({ type: "started", runId: "r" })),
    };
    const host = new ReconnectHost({ hub, opened: () => chat, beingDeleted: () => false });
    onTestFinished(() => host.close());
    const { url } = await setup((port) => host.serve(port));
    const remote = new RemoteHub();
    const connect = async () => remote.connect(await connectHub({ url, token }));
    await connect();
    await remote.openSession("chat");
    expect(await remote.readFile("chat", "test.bin")).toEqual(bytes);
    const seen = [];
    const leave = remote.watch("chat", (update) => seen.push(update));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    emit({ type: "started", prompt: "read" });
    emit({ type: "event", event: { kind: "RunStarted", runId: "r" } });
    for (const text of ["a", "b"]) emit({ type: "event", event: { kind: "TextDelta", text } });
    await vi.waitFor(() => expect(seen.slice(-2).map((item) => item.event?.text)).toEqual(["a", "b"]));
    leave();
    const receipt = await remote.send("chat", "write", "same");
    expect(receipt).toEqual({ type: "started", runId: "r" });
    remote.disconnect();
    await connect();
    await remote.openSession("chat");
    expect(await remote.send("chat", "write", "same")).toEqual(receipt);
    expect(hub.sendTracked).toHaveBeenCalledOnce();
    remote.disconnect();
});

it("disconnects an unanswered call when the listener shuts down", async () => {
    const dispose = vi.fn();
    const { url, close } = await setup(() => dispose);
    const port = await connectHub({ url, token });
    const remote = new RemoteHub();
    const pending = expect(remote.connect(port)).rejects.toThrow(/disconnected/i);
    await close();
    await pending;
    expect(dispose).toHaveBeenCalledOnce();
});
