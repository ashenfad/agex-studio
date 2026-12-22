// @vitest-environment happy-dom
// Compiled as for the page: on a server, effects never run.
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { layout } from "../layout.svelte.js";
import { MARKER, NO_CALL, SAID, liveCall } from "../persona-bridge.js";
import { HubCalls } from "./hub-calls.svelte.js";

beforeEach(() => vi.stubGlobal("sessionStorage", undefined));
afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    liveCall.bridge = null;
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const text = (words) => ({ kind: "text", text: words });
const run = (runId, prompt, reply, status = "completed", got = []) => ({ runId, status, messages: [
    { role: "user", parts: [text(prompt)] },
    ...got.map((content) => ({ role: "tool", parts: [{ kind: "tool_result", content }] })),
    { role: "assistant", parts: [text(reply)] },
] });
const began = (runId) => ({ kind: "RunStarted", runId });
const delivered = (words) => ({ kind: "Delivered", notes: [{ id: "n", kind: "principal", label: "", text: words }] });

/** A call as the page has it, without a voice. */
class Call {
    active = $state(true);
    phase = $state("live");
    session = $state("one");
    name = $state("Sabrina");
}

/** The page's sessions, without a store. */
class Hub {
    sync = new (class {
        remote = $state.raw(null);
        runs = [];
        library = { runs: async () => this.runs };
        bring = vi.fn(async () => {});
    })();
    sessions = $state.raw([{ name: "one", title: "First" }, { name: "two", title: "Second" }]);
    current = $state.raw({ name: "one" });
    name = "Desk";
}

function connection(fields = {}) {
    const watches = new Map();
    const ports = [];
    return {
        capabilities: ["sessions", "turns", "calls", "approvals", "activity"],
        openSession: vi.fn(async () => {}),
        live: null,
        watch(name, listener) {
            watches.set(name, listener);
            listener({ type: "snapshot", live: this.live });
            return () => watches.delete(name);
        },
        send: vi.fn(async () => ({ type: "started", runId: "r2" })),
        approvals: vi.fn(async () => []),
        activity: vi.fn(async () => ({ delegates: [], background: [], queued: [] })),
        callToken: vi.fn(async () => "short"),
        recap: vi.fn(async () => ({ fresh: true, text: "New." })),
        recordCall: vi.fn(async () => {}),
        callPort: vi.fn(async (name, voice) => {
            const { port1, port2 } = new MessageChannel();
            const got = [];
            port1.onmessage = ({ data }) => got.push(data);
            ports.push({ name, voice, got, port: port1 });
            return port2;
        }),
        watches, ports,
        emit: (name, update) => watches.get(name)?.(update),
        ...fields,
    };
}

async function open({ remote = connection(), runs = [run("r1", "Before", "Done before")] } = {}) {
    const hub = new Hub();
    hub.sync.runs = runs;
    hub.sync.remote = remote;
    const call = new Call();
    const calls = new HubCalls(hub, call);
    calls.deps.open();
    onTestFinished($effect.root(() => calls.follow()));
    const session = calls.session("one");
    const told = [];
    const leave = session.watchTurns((happening) => told.push(happening));
    await settle();
    /** Another connection, the last one gone. */
    async function reconnect(next = connection(), away = () => {}) {
        const old = hub.sync.remote;
        hub.sync.remote = null;
        old.capabilities = [];
        await settle();
        await away();
        hub.sync.remote = next;
        await settle();
        return next;
    }
    return { hub, call, calls, session, told, leave, remote, reconnect };
}

it("sends what was asked as a message, and tells the turns as they come", async () => {
    const f = await open();
    await f.session.say("Make a clock");
    expect(f.remote.send).toHaveBeenCalledWith("one", "Make a clock", expect.any(String));
    f.remote.emit("one", { type: "started", prompt: "Make a clock" });
    f.remote.emit("one", { type: "event", event: began("r2") });
    await settle();
    expect(f.session.running).toBe(true);
    expect(await f.calls.deps.working("one")).toBe(true);
    f.remote.emit("one", { type: "ended", status: "completed", reply: "It ticks.", error: null });
    await settle();
    expect(f.told).toEqual([
        { type: "started", prompt: "Make a clock" },
        { type: "event", event: began("r2") },
        { type: "ended", status: "completed", reply: "It ticks.", error: null },
    ]);
    expect(await f.calls.deps.working("one")).toBe(false);
    f.leave();
    expect(f.remote.watches.size).toBe(0);
});

it("says why a message wasn't taken", async () => {
    const f = await open({ remote: connection({ send: vi.fn(async () => ({ type: "not-sent", message: "Resume the turn first" })) }) });
    await expect(f.session.say("Go")).rejects.toThrow("Resume the turn first");
    expect(f.calls.session("gone")).toBeNull();
});

it("sends the same request again when the connection dropped before its answer", async () => {
    const lost = connection();
    lost.send = vi.fn(async () => {
        lost.capabilities = [];
        return { type: "error", message: "Hub disconnected" };
    });
    const f = await open({ remote: lost });
    const said = f.session.say("Make a clock");
    await settle();
    const next = await f.reconnect();
    await said;
    expect(next.send.mock.calls).toEqual(lost.send.mock.calls);
    expect(next.send).toHaveBeenCalledTimes(1);
});

it("tells what ended while the connection was away, once, from the record", async () => {
    const asked = `${MARKER}\nPerson: make it blue`;
    const f = await open();
    f.remote.emit("one", { type: "started", prompt: "Make a clock" });
    f.remote.emit("one", { type: "event", event: began("r2") });
    await settle();
    f.told.length = 0;
    await f.reconnect(connection(), () => {
        f.hub.sync.runs = [run("r1", "Before", "Done before"), run("r2", "Make a clock", "It's blue.", "completed", [`ok\n${asked}`]), run("r3", "And red", "", "failed")];
    });
    expect(f.hub.sync.bring).toHaveBeenCalledWith("one");
    expect(f.told).toMatchObject([
        { type: "event", event: { kind: "Delivered", notes: [{ kind: "mechanism", text: `ok\n${asked}` }] } },
        { type: "ended", status: "completed", reply: "It's blue." },
        { type: "started", prompt: "And red" },
        { type: "ended", status: "failed" },
    ]);
    f.told.length = 0;
    await f.reconnect();
    expect(f.told).toEqual([]);
});

it("goes on with a turn still running after a drop, telling only what's new", async () => {
    const f = await open();
    f.remote.emit("one", { type: "started", prompt: "Make a clock" });
    f.remote.emit("one", { type: "event", event: began("r2") });
    f.remote.emit("one", { type: "event", event: delivered("first") });
    await settle();
    f.told.length = 0;
    const next = connection({ live: { prompt: "Make a clock", events: [began("r2"), delivered("first"), delivered("second")] } });
    await f.reconnect(next, () => { f.hub.sync.runs = [...f.hub.sync.runs, run("r2", "Make a clock", "", "interrupted")]; });
    expect(f.told).toEqual([{ type: "event", event: delivered("second") }]);
    next.emit("one", { type: "ended", status: "completed", reply: "Done.", error: null });
    await settle();
    expect(f.told.at(-1)).toMatchObject({ type: "ended", reply: "Done." });
});

it("tells a turn once that comes and goes while the record is brought up to date", async () => {
    const f = await open();
    const pulled = Promise.withResolvers();
    f.hub.sync.bring = vi.fn(() => pulled.promise);
    const next = await f.reconnect();
    // One ended unseen. Another is seen whole, before the record is here.
    next.emit("one", { type: "started", prompt: "And red" });
    next.emit("one", { type: "event", event: began("r3") });
    next.emit("one", { type: "ended", status: "completed", reply: "It's red.", error: null });
    f.hub.sync.runs = [...f.hub.sync.runs, run("r2", "Make a clock", "It ticks."), run("r3", "And red", "It's red.")];
    pulled.resolve();
    await settle();
    expect(f.told).toEqual([
        { type: "started", prompt: "Make a clock" },
        { type: "ended", status: "completed", reply: "It ticks.", error: null },
        { type: "started", prompt: "And red" },
        { type: "event", event: began("r3") },
        { type: "ended", status: "completed", reply: "It's red.", error: null },
    ]);
});

it("tells the end of a turn once that is resumed while the record is brought up to date", async () => {
    const f = await open();
    f.remote.emit("one", { type: "started", prompt: "Make a clock" });
    f.remote.emit("one", { type: "event", event: began("r2") });
    await settle();
    const pulled = Promise.withResolvers();
    f.hub.sync.bring = vi.fn(() => pulled.promise);
    const next = await f.reconnect();
    next.emit("one", { type: "started", prompt: "" });
    next.emit("one", { type: "event", event: began("r2") });
    next.emit("one", { type: "ended", status: "completed", reply: "It ticks.", error: null });
    f.hub.sync.runs = [...f.hub.sync.runs, run("r2", "Make a clock", "It ticks.")];
    pulled.resolve();
    await settle();
    expect(f.told.filter(({ type }) => type === "ended")).toHaveLength(1);
});

it("says nothing of turns from before the call, or taken back during a drop", async () => {
    const f = await open({ remote: connection({ live: { prompt: "Earlier", events: [began("r1")] } }) });
    expect(f.told).toEqual([]);
    expect(f.session.running).toBe(true);
    await f.reconnect(connection(), () => { f.hub.sync.runs = [run("r0", "Older", "Old")]; });
    expect(f.told).toEqual([{ type: "ended", status: "cancelled", reply: "", error: null }]);
});

it("says the agent's words after the start of its turn, however late that is told", async () => {
    const f = await open();
    liveCall.bridge = /** @type {any} */ ({ speak: (_session, words) => (f.told.push(words), SAID) });
    const pulled = Promise.withResolvers();
    f.hub.sync.bring = vi.fn(() => pulled.promise);
    const next = await f.reconnect();
    next.emit("one", { type: "started", prompt: "Make a clock" });
    next.emit("one", { type: "event", event: began("r2") });
    next.ports[0].port.postMessage({ id: "1", type: "say", text: "It ticks." });
    await settle();
    expect(f.told).toEqual([]);
    next.emit("one", { type: "ended", status: "completed", reply: "Done.", error: null });
    pulled.resolve();
    await settle();
    expect(f.told.map((told) => told.type ?? told)).toEqual(["started", "event", "It ticks.", "ended"]);
    expect(next.ports[0].got).toEqual([{ id: "1", text: SAID, isError: false }]);
});

it("leaves words unsaid when the connection drops before their turn is told", async () => {
    const f = await open();
    const speak = vi.fn(() => SAID);
    liveCall.bridge = /** @type {any} */ ({ speak });
    const pulled = Promise.withResolvers();
    f.hub.sync.bring = vi.fn(() => pulled.promise);
    const next = await f.reconnect();
    next.emit("one", { type: "started", prompt: "Make a clock" });
    next.emit("one", { type: "event", event: began("r2") });
    next.ports[0].port.postMessage({ id: "1", type: "say", text: "It ticks." });
    await settle();
    // It ends unseen, so its reply is what the call hears.
    await f.reconnect(connection(), () => { f.hub.sync.runs = [...f.hub.sync.runs, run("r2", "Make a clock", "It ticks.")]; });
    pulled.resolve();
    await settle();
    expect(speak).not.toHaveBeenCalled();
    expect(f.told).toEqual([
        { type: "started", prompt: "Make a clock" },
        { type: "ended", status: "completed", reply: "It ticks.", error: null },
    ]);
});

it("does what the agent asks of the call, where the call is", async () => {
    const f = await open();
    const speak = vi.fn(() => SAID);
    liveCall.bridge = /** @type {any} */ ({ speak });
    const [line] = f.remote.ports;
    expect(line).toMatchObject({ name: "one", voice: "Sabrina" });
    line.port.postMessage({ id: "1", type: "say", text: "Ready." });
    await settle();
    expect(speak).toHaveBeenCalledWith(f.session, "Ready.");
    layout.show("chat");
    line.port.postMessage({ id: "2", type: "view", show: "split", hasApp: true });
    await settle();
    expect(layout.view).toBe("split");
    f.hub.current = { name: "two" };
    line.port.postMessage({ id: "3", type: "view", show: "chat", hasApp: true });
    await settle();
    expect(layout.view).toBe("split");
    expect(line.got).toMatchObject([{ id: "1", text: SAID }, { id: "2", isError: false }, { id: "3", text: expect.stringContaining("another session") }]);

    // Moved: a turn begun by then is still heard.
    f.call.session = "two";
    await settle();
    expect(line.got.at(-1)).toEqual({ left: true });
    expect(f.remote.ports[1]).toMatchObject({ name: "two" });
    line.port.postMessage({ id: "4", type: "say", text: "Done here." });
    await settle();
    expect(line.got.at(-1)).toMatchObject({ id: "4", text: SAID });

    // A new connection takes the call where it is now.
    const next = await f.reconnect();
    expect(next.ports.map((port) => port.name)).toEqual(["two"]);

    liveCall.bridge = null;
    next.ports[0].port.postMessage({ id: "5", type: "say", text: "Hello?" });
    await settle();
    expect(next.ports[0].got).toMatchObject([{ id: "5", text: NO_CALL }]);
    f.call.active = false;
    await settle();
    expect(next.ports[0].got).toContainEqual({ type: "disconnect" });
});

it("tells the call of each question once, and of none after", async () => {
    let questions = [{ id: "q1", kind: "sites", hostOnly: false, domains: ["a.example"] }];
    const f = await open({ remote: connection({ approvals: vi.fn(async () => questions) }) });
    const heard = [];
    const { asks } = f.calls.deps;
    asks.listen((name, ask) => heard.push([name, ask.kind, ask.id]));
    expect(asks.asking.one).toMatchObject({ kind: "sites", domains: ["a.example"] });
    questions = [{ id: "q2", kind: "handoff", hostOnly: true }];
    await vi.waitFor(() => expect(heard).toEqual([["one", "host", "q2"]]), { timeout: 2000 });
    await f.reconnect(connection({ approvals: vi.fn(async () => questions) }));
    expect(heard).toHaveLength(1);
    f.call.active = false;
    await settle();
    expect(asks.asking.one).toBeUndefined();
});

it("keeps a call that ended offline once the Hub is back", async () => {
    const f = await open();
    f.hub.sync.remote = null;
    await settle();
    const record = /** @type {any} */ ({ id: "call-a-b", lines: [] });
    const kept = f.session.recordCall(record);
    await settle();
    const next = connection();
    f.hub.sync.remote = next;
    await kept;
    expect(next.recordCall).toHaveBeenCalledWith("one", record, expect.any(String));
});

it("gets a token from the Hub, or says why not", async () => {
    const f = await open();
    expect(f.calls.why).toBe("");
    expect(await f.calls.token()).toBe("short");
    f.remote.callToken.mockRejectedValue(new Error("This Hub has no Phonic key."));
    expect(await f.calls.check({ service: "phonic", model: "", voice: "", setup: "" })).toEqual({ ok: false, text: "This Hub has no Phonic key." });
    f.hub.sync.remote = connection({ capabilities: ["sessions", "turns"] });
    expect(f.calls.why).toBe("Restart Desk on the latest version to call from here.");
    f.hub.sync.remote = null;
    expect(f.calls.why).toMatch(/^Reconnect/);
    // Nobody waits for a recap: the voice says it couldn't catch up.
    await expect(f.calls.deps.brief("one")).rejects.toThrow("isn’t connected");
});

/** A Hub that says what it can call with. */
const voices = (services, fields = {}) => connection({
    capabilities: ["sessions", "turns", "calls", "voices"],
    callServices: vi.fn(async () => services),
    phonicVoices: vi.fn(async () => [{ id: "ours", name: "Ours", description: "" }]),
    nuanceToken: vi.fn(async () => "nuance-short"),
    liveAnswer: vi.fn(async () => "v=answer"),
    liveCheck: vi.fn(async () => ({ ok: true, text: "Taken." })),
    ...fields,
});
const PERSONAS = [{ name: "builder", description: "" }];

it("calls on the service chosen of those the Hub has keys for, or its first", async () => {
    // An earlier Hub has Phonic alone.
    const f = await open();
    expect(f.calls.serviceOf({ callService: "nuance" })).toMatchObject({ id: "phonic", label: "Phonic" });

    await f.reconnect(voices([{ id: "gpt-live" }, { id: "nuance", setups: PERSONAS }, { id: "later" }]));
    expect(f.calls.services.map(({ id }) => id)).toEqual(["gpt-live", "nuance"]);
    expect(f.calls.serviceOf({ callService: "nuance" })).toMatchObject({ id: "nuance", setups: PERSONAS });
    expect(f.calls.serviceOf({ callService: "phonic" }).id).toBe("gpt-live");
    const { remote } = f.hub.sync;
    expect(await f.calls.check({ service: "gpt-live", model: "m", voice: "cedar", setup: "" })).toEqual({ ok: true, text: "Taken." });
    expect(remote.liveCheck).toHaveBeenCalledWith("m", "cedar");
    expect(await f.calls.check({ service: "nuance", model: "", voice: "", setup: "builder" })).toMatchObject({ ok: true });
    expect(await f.calls.check({ service: "nuance", model: "", voice: "", setup: "gone" })).toMatchObject({ ok: false });
    expect(remote.nuanceToken).not.toHaveBeenCalled();
    expect(await f.calls.phonicVoices()).toEqual([{ id: "ours", name: "Ours", description: "" }]);

    // Not known yet, none at all, and one that can't say.
    const asked = Promise.withResolvers();
    await f.reconnect(voices([], { callServices: () => asked.promise }));
    asked.resolve([]);
    await settle();
    expect(f.calls.why).toBe("To call from here, put PHONIC_API_KEY, OPENAI_API_KEY or NUANCE_API_KEY in the Hub’s .env and restart it.");
    await f.reconnect(voices([], { callServices: async () => { throw new Error("Hub disconnected"); } }));
    expect(f.calls.serviceOf({ callService: "nuance" }).id).toBe("phonic");
});

/** The browser's side of a GPT-Live call. */
function browser() {
    const track = { stop: vi.fn(), enabled: true };
    const mic = { getTracks: () => [track], getAudioTracks: () => [track] };
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => mic } });
    vi.stubGlobal("RTCPeerConnection", class extends EventTarget {
        iceGatheringState = "complete";
        localDescription = { sdp: "v=0 offer" };
        addTrack() {}
        createDataChannel = () => Object.assign(new EventTarget(), { close() {} });
        createOffer = async () => ({ sdp: "v=0 offer" });
        async setLocalDescription() {}
        async setRemoteDescription() {}
        close() {}
    });
    return track;
}

it("sends a GPT-Live offer to the Hub once, and says why it couldn't start", async () => {
    const track = browser();
    const f = await open({ remote: voices([{ id: "gpt-live" }], { liveAnswer: vi.fn(async () => { throw new Error("OpenAI refused the Hub’s key (401)."); }) }) });
    const channel = f.calls.deps.open();
    expect(channel).toMatchObject({ name: "Marin", hasFace: false });
    const failed = await channel.connect().catch((error) => error);
    expect(channel.explain(failed)).toBe("OpenAI refused the Hub’s key (401).");
    expect(f.remote.liveAnswer.mock.calls).toEqual([["gpt-live-1.2", "marin", "v=0 offer"]]);
    expect(track.stop).toHaveBeenCalled();
});

it("drops a GPT-Live call hung up while the Hub starts it", async () => {
    browser();
    const f = await open({ remote: voices([{ id: "gpt-live" }], { liveAnswer: vi.fn(() => new Promise(() => {})) }) });
    const channel = f.calls.deps.open();
    const failed = channel.connect().catch((error) => error.message);
    await vi.waitFor(() => expect(f.remote.liveAnswer).toHaveBeenCalled());
    await channel.disconnect();
    expect(await failed).toBe("The call closed before it started.");
});
