import { expect, it, onTestFinished, vi } from "vitest";
import { ReconnectHost } from "./host.js";
import { RemoteHub } from "./remote.js";
import { Spoke } from "./spoke.svelte.js";

// Only the Studio is a double. Every connection gets a fresh pair of
// ports and shares the host's real admission ledger and turn journal.
function setup(options) {
    const chat = { ws: {} };
    const runs = [];
    let emit;
    const hub = {
        listSessions: async () => [{ name: "chat" }],
        openSession: vi.fn(async (name) => ({ name })),
        getRuns: async () => runs,
        sendTracked: vi.fn(),
        stop: vi.fn(),
        watch: vi.fn((name, listener) => {
            if (name === "chat") emit = listener;
            listener({ type: "snapshot", live: null });
            return () => {};
        }),
    };
    const host = new ReconnectHost({ hub, opened: () => chat, beingDeleted: () => false }, options);
    onTestFinished(() => host.close());

    function link(capabilities) {
        const { port1, port2 } = new MessageChannel();
        const drop = host.serve(port1, capabilities);
        onTestFinished(() => port2.close());
        return { port: port2, drop };
    }

    async function client() {
        const remote = new RemoteHub();
        const { port, drop } = link();
        await remote.connect(port, { hubId: host.hubId });
        await remote.openSession("chat");
        return { remote, drop };
    }

    function start(runId) {
        emit({ type: "started", prompt: "write" });
        emit({ type: "event", event: { kind: "RunStarted", runId } });
    }

    return { hub, link, client, start, runs, emit: (message) => emit(message) };
}

const delta = (text) => ({ type: "event", event: { kind: "TextDelta", text } });

it("pins the Hub on reconnect and checks capabilities before opening a session", async () => {
    const first = setup();
    const other = setup();
    const { remote } = await first.client();
    expect(remote.capabilities).not.toContain("background");
    await expect(remote.pauseBackground("chat", true)).rejects.toThrow("capability");
    remote.disconnect();
    await expect(remote.connect(other.link().port)).rejects.toThrow(/wrong Hub/i);
    expect(other.hub.openSession).not.toHaveBeenCalled();

    const limited = new RemoteHub();
    await expect(limited.connect(first.link(["sessions"]).port, { requires: ["turns"] })).rejects.toThrow(/capability/);
    await limited.connect(first.link(["sessions"]).port, { requires: ["sessions"] });
    await limited.openSession("chat");
    expect(await limited.getRuns("chat")).toEqual([]);
    await expect(limited.stop("chat", "r1")).rejects.toThrow(/capability/);
    expect(first.hub.stop).not.toHaveBeenCalled();
});

it("resumes a watcher at its cursor and only stops the addressed turn on explicit request", async () => {
    const { hub, client, link, start, emit } = setup();
    const { remote } = await client();
    const seen = [];
    const detach = remote.watch("chat", (update) => seen.push(update));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    start("r1");
    emit(delta("a"));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(delta("a")));
    remote.disconnect();
    emit(delta("b"));
    await remote.connect(link().port);
    emit(delta("c"));
    await vi.waitFor(() => expect(seen.at(-1)).toEqual(delta("c")));
    expect(seen).toEqual([
        { type: "snapshot", live: null },
        { type: "started", prompt: "write" },
        { type: "event", event: { kind: "RunStarted", runId: "r1" } },
        delta("a"), delta("b"), delta("c"),
    ]);
    expect(hub.watch).toHaveBeenCalledOnce();
    expect(hub.stop).not.toHaveBeenCalled();
    await expect(remote.stop("chat", "older")).rejects.toThrow("turn changed");
    await remote.stop("chat", "r1");
    expect(hub.stop).toHaveBeenCalledExactlyOnceWith("chat");

    detach();
    remote.disconnect();
    emit(delta("d"));
    await remote.connect(link().port);
    await remote.openSession("chat");
    await remote.getRuns("chat");
    expect(seen.at(-1)).toEqual(delta("c"));
});

it("recovers the stored answer in the same Spoke when the missed ending outgrew the replay window", async () => {
    const { client, link, start, emit, runs } = setup({ replayLimit: 1 });
    const { remote } = await client();
    const view = new Spoke(remote, "chat");
    const detach = view.watch();
    await view.refresh();
    start("r1");
    emit(delta("he"));
    await vi.waitFor(() => expect(view.live).toEqual([{ kind: "text", text: "he" }]));
    remote.disconnect();

    emit(delta("llo"));
    emit({ type: "event", event: { kind: "RunEnded", status: "completed" } });
    runs.push({ runId: "r1", status: "completed", messages: [{ role: "assistant", parts: [{ kind: "text", text: "hello" }] }] });
    emit({ type: "ended", status: "completed", reply: "hello", error: null });

    await remote.connect(link().port);
    // No explicit refresh. The new idle snapshot must replace stale live text.
    await vi.waitFor(() => expect(view.runs).toEqual(runs));
    expect(view.busy).toBe(false);
    expect(view.live).toEqual([]);
    expect(view.problem).toBe("");
    detach();
});

it("recovers an uncertain admission on another port without sending the prompt twice", async () => {
    const { hub, client } = setup();
    const entered = Promise.withResolvers();
    const receipt = Promise.withResolvers();
    hub.sendTracked.mockImplementation(() => {
        entered.resolve();
        return receipt.promise;
    });
    const { remote, drop } = await client();
    const sending = remote.send("chat", "write", "attempt-1");
    await entered.promise;
    drop();
    expect(await sending).toMatchObject({ type: "error", requestId: "attempt-1" });

    const next = (await client()).remote;
    const retry = next.send("chat", "write", "attempt-1");
    const result = { type: "started", runId: "r1" };
    receipt.resolve(result);
    expect(await retry).toEqual(result);
    expect(await next.send("chat", "write", "attempt-1")).toEqual(result);
    expect(await next.send("chat", "different", "attempt-1")).toMatchObject({ type: "error" });
    expect(hub.sendTracked).toHaveBeenCalledExactlyOnceWith("chat", "write", "attempt-1");
});

it("retires only the watch for a session deleted while disconnected", async () => {
    const { hub, client, link, start } = setup();
    const { remote } = await client();
    await remote.openSession("gone");
    const missing = new Spoke(remote, "gone");
    missing.watch();
    const seen = [];
    remote.watch("chat", (event) => seen.push(event));
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    remote.disconnect();
    hub.openSession.mockImplementation(async (name) => {
        if (name === "gone") throw new Error("No such session: gone");
        return { name };
    });
    await remote.connect(link().port);
    expect(missing.problem).toMatch(/No such session/);
    expect(await remote.listSessions()).toEqual([{ name: "chat" }]);
    start("r2");
    await vi.waitFor(() => expect(seen.at(-1).event.runId).toBe("r2"));
    remote.disconnect();
    hub.openSession.mockClear();
    await remote.connect(link().port);
    expect(hub.openSession).toHaveBeenCalledExactlyOnceWith("chat");
});
