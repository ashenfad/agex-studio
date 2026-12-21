import { cborCodec, Repo, pullBranch, pushBranch } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { expect, it, onTestFinished, vi } from "vitest";
import { dbBranch } from "../../app-db.js";
import { exchangeRemote, serveExchange } from "../exchange.js";
import { ReconnectHost } from "../host.js";
import { RemoteHub } from "../remote.js";
import { bridgePeer } from "./bridge.js";

// Make send wait for a read. A second outstanding write would bypass
// backpressure. Closing either endpoint rejects pending reads and writes.
function pair() {
    const closed = Promise.withResolvers();
    const left = new TransformStream();
    const right = new TransformStream();
    function endpoint(input, output) {
        const reader = input.readable.getReader();
        const writer = output.writable.getWriter();
        closed.promise.then(() => reader.cancel());
        let sending = false;
        return {
            send: vi.fn(async (bytes) => {
                if (sending || bytes.length > 16384) throw new Error("invalid send");
                sending = true;
                await writer.write(bytes);
                sending = false;
            }),
            async receive() {
                const { value, done } = await reader.read();
                if (done) throw new Error("closed");
                return value;
            },
            close: closed.resolve,
            closed: closed.promise,
        };
    }
    onTestFinished(() => closed.resolve());
    return [endpoint(left, right), endpoint(right, left)];
}

function connect(link, dispose) {
    const { port1, port2 } = new MessageChannel();
    const close = bridgePeer(link, port1, dispose);
    onTestFinished(close);
    return port2;
}

it("round trips Hub RPC through fragmented CBOR frames and releases the host", async () => {
    const bytes = Uint8Array.from({ length: 60_000 }, (_, i) => i % 256);
    const view = { files: { read: () => bytes }, close() {} };
    const chat = { ws: { store: { resolve: async () => view } } };
    const hub = { openSession: async (name) => ({ name }), watch: () => () => {} };
    const host = new ReconnectHost({ hub, opened: () => chat, beingDeleted: () => false });
    onTestFinished(() => host.close());
    const [left, right] = pair();
    const { port1, port2 } = new MessageChannel();
    const dispose = vi.fn(host.serve(port1));
    bridgePeer(left, port2, dispose);
    const remote = new RemoteHub();
    await remote.connect(connect(right));
    await remote.openSession("chat");
    const [a, b] = await Promise.all(["a", "b"].map((name) => remote.readFile("chat", name)));
    expect(a).toEqual(bytes);
    expect(b).toEqual(bytes);
    expect(left.send.mock.calls.filter(([packet]) => packet.length === 16384)).toHaveLength(6);
    remote.disconnect();
    await left.closed;
    expect(dispose).toHaveBeenCalledOnce();
});

it("preserves the maps and byte values in a granted database exchange", async () => {
    const grant = { hubId: "host", dbId: "db-0123456789abcdef" };
    const branch = dbBranch(grant.dbId);
    const [left, right] = pair();
    serveExchange(connect(left), { kv: new Memory(), ...grant });
    const remote = exchangeRemote(connect(right), grant);
    const source = new Memory();
    const tree = await (await Repo.open(source)).worktree(branch, { create: true });
    tree.set("row", new Uint8Array([0, 42, 255]));
    await tree.commit();
    expect((await pushBranch(source, remote, branch)).status).toBe("created");
    const dest = new Memory();
    await pullBranch(dest, remote, branch);
    const copy = await (await Repo.open(dest)).worktree(branch);
    expect(await copy.get("row")).toEqual(new Uint8Array([0, 42, 255]));
    const pending = remote.listRefs();
    left.close();
    await expect(pending).rejects.toThrow("disconnected");
});

it("waits for each send and discards queued work when the link closes", async () => {
    const [left, right] = pair();
    const port = connect(left);
    const disconnect = new Promise((resolve) => { port.onmessage = ({ data }) => resolve(data); });
    port.postMessage({ name: "one", body: new Uint8Array(32768) });
    port.postMessage({ name: "two" });
    expect((await right.receive()).length).toBe(16384);
    await vi.waitFor(() => expect(left.send).toHaveBeenCalledTimes(2));
    right.close();
    await expect(disconnect).resolves.toMatchObject({ type: "disconnect" });
    expect(left.send).toHaveBeenCalledTimes(2);
});

it("closes a stalled outbound queue instead of silently losing updates", async () => {
    const [link] = pair();
    const port = connect(link);
    for (let i = 0; i < 4100; i++) port.postMessage({ i });
    await link.closed;
    expect(link.send).toHaveBeenCalledOnce();
});

function packet(remaining, payload) {
    const result = new Uint8Array(4 + payload.length);
    new DataView(result.buffer).setUint32(0, remaining);
    result.set(payload, 4);
    return result;
}

it.each([
    ["empty header", [new Uint8Array()]],
    ["oversized frame", [packet(16 * 1024 * 1024 + 1, new Uint8Array(16380))]],
    ["short packet", [packet(50, [1])]],
    ["mismatched continuation", [packet(16381, new Uint8Array(16380)), packet(2, [1, 2])]],
    ["break token", [packet(1, [255])]],
    ["truncated CBOR", [packet(1, [161])]],
    ["array", [packet(1, cborCodec.encode([]))]],
])("rejects %s without forwarding a message", async (_, packets) => {
    const [left, right] = pair();
    const port = connect(left);
    const first = new Promise((resolve) => { port.onmessage = ({ data }) => resolve(data); });
    for (const bytes of packets) await right.send(bytes);
    await right.closed;
    await expect(first).resolves.toMatchObject({ type: "disconnect", closed: true });
});

it("times out incomplete frames and leaves idle links alone", async () => {
    vi.useFakeTimers();
    try {
        const [left, right] = pair();
        const dispose = vi.fn();
        connect(left, dispose);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(dispose).not.toHaveBeenCalled();
        await right.send(packet(16381, new Uint8Array(16380)));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(dispose).toHaveBeenCalledOnce();
    } finally {
        vi.useRealTimers();
    }
});
