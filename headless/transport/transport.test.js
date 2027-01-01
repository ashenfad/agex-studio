import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket as Socket, WebSocketServer } from "ws";
import { PortHost } from "../../src/lib/hub/port-host.js";
import { RemoteHub } from "../../src/lib/hub/remote.js";
import { connectHub } from "./client.js";
import { listenHub } from "./server.mjs";

const origin = "http://127.0.0.1:5173";
const token = crypto.randomUUID();

// The browser supplies its Origin itself. Exercise its client API over
// real loopback sockets, including the upgrade headers checked by Node.
function from(origin, headers = {}) {
    vi.stubGlobal("WebSocket", class extends Socket {
        constructor(url, protocols) {
            super(url, protocols ?? [], { origin, headers });
        }
    });
}

async function setup(serve) {
    from(origin);
    const server = await listenHub({ serve, origin, token });
    onTestFinished(() => server.close());
    return server;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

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

async function reloadable(url, credential = token) {
    let issued;
    const port = await connectHub({
        url, token: credential, resume: credential !== token,
        onReload: reload => { issued = reload; },
    });
    onTestFinished(() => port.close());
    return { port, ...issued };
}

it("hands off a released socket only once, rotating the ticket after each reload", async () => {
    const serve = vi.fn();
    const { url } = await setup(serve);
    const first = await reloadable(url);
    expect(first.ticket).toBeTruthy();
    expect(first.ticket).not.toBe(token);
    const attempts = [reloadable(url, first.ticket), reloadable(url, first.ticket)];
    // A reload can reach the listener before it sees the old page close.
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(serve).toHaveBeenCalledOnce();
    first.release();
    const both = await Promise.allSettled(attempts);
    expect(both.map(x => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const second = both.find(x => x.status === "fulfilled").value;
    expect(second.ticket).not.toBe(first.ticket);
    second.release();
    await expect(reloadable(url, first.ticket)).rejects.toThrow(/failed/);
    await reloadable(url, second.ticket);
    expect(serve).toHaveBeenCalledTimes(3);
});

it("a normal disconnect revokes its ticket, even if another tab is waiting", async () => {
    const serve = vi.fn();
    const { url } = await setup(serve);
    const first = await reloadable(url);
    const waiting = reloadable(url, first.ticket);
    first.port.postMessage({ type: "disconnect" });
    await expect(waiting).rejects.toThrow(/failed/);
    expect(serve).toHaveBeenCalledOnce();
});

it("limits a handoff to this listener, origin and the minute after release", async () => {
    const serve = vi.fn();
    const { url } = await setup(serve);
    const other = await setup(serve);
    const first = await reloadable(url);
    const disposed = Promise.withResolvers();
    first.port.onmessage = ({ data }) => { if (data.type === "disconnect") disposed.resolve(); };
    first.release();
    await disposed.promise;
    await expect(reloadable(other.url, first.ticket)).rejects.toThrow(/failed/);
    from("https://untrusted.example");
    await expect(reloadable(url, first.ticket)).rejects.toThrow(/failed/);
    from(origin);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await expect(reloadable(url, first.ticket)).rejects.toThrow(/failed/);
    expect(serve).toHaveBeenCalledOnce();
});

it("can still sign in to an older listener without sending it a ticket", async () => {
    from(origin);
    const old = new WebSocketServer({
        host: "127.0.0.1", port: 0, path: "/hub",
        verifyClient: ({ req }) => !req.headers["sec-websocket-protocol"],
    });
    onTestFinished(() => {
        for (const ws of old.clients) ws.terminate();
        old.close();
    });
    await new Promise(resolve => old.once("listening", resolve));
    const received = [];
    old.on("connection", ws => ws.once("message", bytes => {
        received.push(bytes.toString());
        ws.send("connected");
    }));
    const url = "ws://127.0.0.1:" + old.address().port + "/hub";
    expect((await reloadable(url)).ticket).toBeUndefined();
    await expect(reloadable(url, crypto.randomUUID())).rejects.toThrow(/failed/);
    expect(received).toEqual([token]);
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
    const host = new PortHost({ hub, opened: () => chat, beingDeleted: () => false });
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
