import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { APPS_ORIGIN } from "../apps-origin.js";
import { needsAsk } from "../app-needs-ask.svelte.js";
import { appAgent } from "../app-tasks.svelte.js";
import { grants } from "../grants.svelte.js";
import { serveAppCalls } from "./app-calls-host.js";
import { appCalls, installedAppKey } from "./app-calls.js";

// Real approval, rate limiter, meter, and MessagePorts. Only the agent
// runtime and the Hub's configured provider are scripted.
vi.mock("../settings.js", async (original) => {
    const real = await original();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (original) => ({
    ...(await original()),
    scriptedNow: () => ({
        name: "test",
        async *stream() {
            yield { kind: "TextDelta", text: "Hi" };
            const usage = { inputTokens: 42, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
            yield { kind: "Reply", message: { role: "assistant", parts: [], usage } };
        },
        transient: () => false,
    }),
}));
vi.mock("agex-ts", async (original) => ({
    ...(await original()),
    Agent: class {
        constructor({ model }) { this.model = model; }
        task() {
            return async ({ text }) => {
                for await (const _ of this.model.stream([], [], {})) void _;
                return text;
            };
        }
    },
}));

beforeEach(() => {
    const values = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (k) => values.get(k) ?? null,
        setItem: (k, v) => values.set(k, v),
        removeItem: (k) => values.delete(k),
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const task = { type: "agex-task", id: "t", spec: { name: "say", instructions: "Say it" }, inputs: { text: "Hello" } };
const model = { type: "agex-model", id: "m", messages: [{ role: "user", parts: [] }], tools: [], settings: {} };

function setup(appId) {
    const publication = { hubId: "home", appId, revision: "one", session: appId };
    const posted = [];
    const frame = { contentWindow: { postMessage: (message, origin) => {
        expect(origin).toBe(APPS_ORIGIN);
        posted.push(message);
    } } };
    const bridge = appCalls(frame, publication);
    onTestFinished(() => bridge.close());
    const send = (data, overrides = {}) => bridge.handle({ data, source: frame.contentWindow, origin: APPS_ORIGIN, ...overrides });
    function connect(opts = {}) {
        const { port1, port2 } = new MessageChannel();
        const close = serveAppCalls(port1, { ...publication, ...opts });
        onTestFinished(close);
        bridge.connect(port2);
        return close;
    }
    return { bridge, connect, posted, send, key: installedAppKey(publication) };
}

it("fails offline without queueing, and ignores other windows, origins and database messages", async () => {
    const { send, posted, connect } = setup("offline");
    const called = vi.spyOn(appAgent, "call");
    expect(send(task, { source: {} })).toBe(false);
    expect(send(model, { origin: "https://other.example" })).toBe(false);
    expect(send({ type: "agex-db", id: "d" })).toBe(false);
    expect(posted).toEqual([]);
    expect(send(task)).toBe(true);
    expect(send(model)).toBe(true);
    expect(posted).toEqual([
        { type: "agex-task-result", id: "t", value: null, error: expect.stringMatching(/unavailable offline/) },
        { type: "agex-model-end", id: "m", error: expect.objectContaining({ transient: false, message: expect.stringMatching(/unavailable offline/) }) },
    ]);
    connect();
    send(model);
    await vi.waitFor(() => expect(posted).toHaveLength(3));
    expect(posted[2].error.message).toMatch(/hasn't allowed/);
    expect(called).not.toHaveBeenCalled();
});

it("asks on the Hub, streams the answer and meters both calls against the bound session", async () => {
    const { send, posted, connect, key } = setup("calendar");
    connect({ prompt: true });
    send({ ...model, key: "session:other", session: "other", ask: false });
    await vi.waitFor(() => expect(needsAsk.asking.calendar).toMatchObject({ appKey: key, own: false }));
    expect(posted).toEqual([]);
    expect(appAgent.meterOf("calendar")).toBeNull();
    needsAsk.answer("calendar", {});
    await vi.waitFor(() => expect(posted).toHaveLength(3));
    expect(posted.map((m) => [m.type, m.id, m.event?.kind ?? null])).toEqual([
        ["agex-model-event", "m", "TextDelta"], ["agex-model-event", "m", "Reply"], ["agex-model-end", "m", null],
    ]);
    expect(posted.at(-1).error).toBeNull();
    send(task);
    send(task); // same pending request
    await vi.waitFor(() => expect(posted.at(-1)).toEqual({ type: "agex-task-result", id: "t", value: "Hello", error: null }));
    expect(appAgent.meterOf("calendar")).toMatchObject({ calls: 2, inputTokens: 84, outputTokens: 2 });
    expect(appAgent.meterOf("other")).toBeNull();
    grants.revokeModel(key);
    send(task);
    await vi.waitFor(() => expect(needsAsk.asking.calendar).toBeDefined());
    needsAsk.answer("calendar", null);
    await vi.waitFor(() => expect(posted.at(-1).error).toMatch(/hasn't allowed/));
    expect(appAgent.meterOf("calendar").calls).toBe(2);
});

it("refuses a port serving a different revision even if the new one has approval", async () => {
    const { send, posted, connect } = setup("stale");
    grants.allowModel(installedAppKey({ hubId: "home", appId: "stale", revision: "two" }));
    connect({ revision: "two" });
    send(task);
    await vi.waitFor(() => expect(posted[0]?.error).toMatch(/unavailable/));
    expect(appAgent.meterOf("stale")).toBeNull();
});

it("aborts pending approvals on cancellation, page replacement, and lost connection", async () => {
    const { send, posted, connect } = setup("closed");
    const close = connect({ prompt: true });
    for (const stop of [{ type: "agex-model-cancel", id: "m" }, { type: "agex-host-ready" }]) {
        send(model);
        await vi.waitFor(() => expect(needsAsk.asking.closed).toBeDefined());
        send(stop);
        await vi.waitFor(() => expect(needsAsk.asking.closed).toBeUndefined());
    }
    expect(posted).toEqual([]);
    send(task);
    await vi.waitFor(() => expect(needsAsk.asking.closed).toBeDefined());
    close();
    await vi.waitFor(() => expect(posted[0]?.error).toMatch(/won't be retried/));
    expect(needsAsk.asking.closed).toBeUndefined();
    expect(appAgent.meterOf("closed")).toBeNull();
});
