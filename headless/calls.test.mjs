import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { PortHost } from "../src/lib/hub/port-host.js";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { MARKER, NO_CALL } from "../src/lib/persona-bridge.js";
import { HubCalls } from "./calls.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

afterEach(() => vi.useRealTimers());

const runner = { worker: { target: "browser", factory: async () => { throw new Error("unexpected worker"); } } };
const step = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });
const use = (name, args) => step({ tool_calls: [{ name, args }] });
const record = (id, said) => ({ id, startedAt: 1, endedAt: 2, ended: "You hung up.", voice: "Sabrina", lines: [{ who: "you", text: said }, { who: "persona", text: "On it.", cut: true }] });

async function hub(steps, { keys, ...options } = {}) {
    const root = mkdtempSync(join(tmpdir(), "hub-calls-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    await (await store.open("home")).close();
    const model = new ScriptedProvider(steps);
    const calls = new HubCalls(keys);
    const studio = await openSessions({ store, model, runner, ledger, calls, ...options });
    const host = new PortHost(studio, { ledger, calls: {
        ...calls.starts, join: (...line) => calls.join(...line), recap: studio.recap, recordCall: studio.recordCall,
    } });
    onTestFinished(async () => {
        host.close();
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    async function connect() {
        const { port1, port2 } = new MessageChannel();
        host.serve(port1, ["sessions", "turns", "calls", "voices"]);
        const remote = new RemoteHub();
        await remote.connect(port2);
        await remote.openSession("home");
        return remote;
    }
    async function turn(remote, text) {
        const ended = Promise.withResolvers();
        const leave = remote.watch("home", update => { if (update.type === "ended") ended.resolve(update); });
        await remote.send("home", text);
        await ended.promise;
        leave();
        return (await remote.getRuns("home")).at(-1);
    }
    return { store, studio, model, connect, turn };
}

/** A device on a call: what it was asked, and its port. */
async function onCall(remote, answer, voice = "Sabrina") {
    const port = await remote.callPort("home", voice);
    const asked = [];
    port.onmessage = ({ data }) => {
        if (data.closed) return;
        asked.push(data);
        const reply = answer(data);
        if (reply) port.postMessage({ id: data.id, ...reply });
    };
    return { asked, hangUp: () => port.postMessage({ type: "disconnect" }) };
}

const results = run => run.messages.flatMap(message => message.parts).filter(part => part.kind === "tool_result").map(part => String(part.content));
/** Long enough for a port to have said it closed. */
const settled = () => new Promise(resolve => setTimeout(resolve, 50));
const text = sent => JSON.stringify(sent);

it("mints a token on the Hub's key, and never passes on what a refusal held", async () => {
    const answers = [Response.json({ session_token: "short" }), Response.json({ error: { message: "bad key ph_secret" } }, { status: 401 })];
    const fetch = vi.fn(async () => answers.shift());
    const calls = new HubCalls({ phonicKey: " ph_secret ", fetch });
    expect(await calls.token()).toBe("short");
    const [, init] = fetch.mock.calls[0];
    expect(init.redirect).toBe("error");
    expect(init.headers.authorization).toBe("Bearer ph_secret");
    const refused = await calls.token().catch(error => error.message);
    expect(refused).toBe("Phonic refused the Hub’s key (401).");
    await expect(new HubCalls({ fetch }).token()).rejects.toThrow("Set PHONIC_API_KEY in its .env");
    expect(fetch).toHaveBeenCalledTimes(2);
});

it("lists Phonic's voices on the Hub's key, and never passes on what a refusal held", async () => {
    const voice = { id: "ours", name: "Ours", description: "Calm" };
    const answers = [Response.json({ voices: [{ ...voice, audio_url: "https://signed" }] }), Response.json({ error: { message: "bad key ph_secret" } }, { status: 401 }), Response.json({})];
    const fetch = vi.fn(async () => answers.shift());
    const f = await hub([], { keys: { phonicKey: "ph_secret", fetch } });
    const remote = await f.connect();
    expect(await remote.phonicVoices()).toEqual([voice]);
    expect(fetch.mock.calls[0]).toMatchObject(["https://api.phonic.ai/v1/voices", { redirect: "error", headers: { authorization: "Bearer ph_secret" } }]);
    await expect(remote.phonicVoices()).rejects.toThrow(/^Phonic refused the Hub’s key \(401\)\.$/);
    await expect(remote.phonicVoices()).rejects.toThrow(/^Phonic answered the Hub without its voices\.$/);
    await expect(new HubCalls({ fetch }).phonicVoices()).rejects.toThrow("Set PHONIC_API_KEY in its .env");
});

it("offers the services it has keys for", async () => {
    const setups = { builder: { description: "A voice", token: { personality: { system_prompt: "You are Mira." } } } };
    expect(await new HubCalls({ phonicKey: " ", openaiKey: "" }).starts.callServices()).toEqual([]);
    const f = await hub([], { keys: { phonicKey: "ph_secret", openaiKey: "sk-secret", nuanceKey: "nk_secret", setups } });
    const remote = await f.connect();
    expect(await remote.callServices()).toEqual([{ id: "phonic" }, { id: "gpt-live" }, { id: "nuance", setups: [{ name: "builder", description: "A voice" }] }]);
    // The persona it ships is one Nuance would take.
    expect((await new HubCalls({ nuanceKey: "nk_secret" }).starts.callServices())[0].setups.map(({ name }) => name)).toContain("builder");
});

it("starts a GPT-Live call on the device's offer with the Hub's key, and never passes on what a refusal held", async () => {
    const answers = [
        Response.json({ session: { id: "live_1" }, transport: { sdp: "v=0 answer" } }),
        Response.json({ error: { message: "bad key sk-secret" } }, { status: 401 }),
        Response.json({ error: { message: "sk-secret can't", code: "model_not_found" } }, { status: 404 }),
        Response.json({ error: { message: "x", code: "sk-secret is bad" } }, { status: 403 }),
    ];
    const fetch = vi.fn(async () => { const answer = answers.shift(); if (answer) return answer; throw new TypeError("sk-secret"); });
    const f = await hub([], { keys: { openaiKey: " sk-secret ", fetch } });
    const remote = await f.connect();
    const start = () => remote.liveAnswer("gpt-live-1.2", "cedar", "v=0 offer");
    expect(await start()).toBe("v=0 answer");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/live/sessions");
    expect(init.redirect).toBe("error");
    expect(init.headers.Authorization).toBe("Bearer sk-secret");
    expect(JSON.parse(init.body)).toMatchObject({
        session: { model: "gpt-live-1.2", instructions: expect.stringContaining("You are Cedar"), audio: { output: { voice: "cedar" } } },
        transport: { type: "webrtc", sdp: "v=0 offer" },
    });
    await expect(start()).rejects.toThrow(/^OpenAI refused the Hub’s key \(401\)\.$/);
    await expect(start()).rejects.toThrow(/^OpenAI refused the call \(404, model_not_found\)\.$/);
    await expect(start()).rejects.toThrow(/^OpenAI doesn’t let the Hub’s key use GPT-Live \(403\)\.$/);
    await expect(start()).rejects.toThrow(/^The Hub couldn't reach OpenAI\.$/);
    const sent = fetch.mock.calls.length;
    for (const bad of [["", "cedar", "v=0"], ["m", "cedar", "hello"], ["m", "cedar", "v=0" + "x".repeat(65536)], ["m", 1, "v=0"]]) {
        await expect(remote.liveAnswer(...bad)).rejects.toThrow("invalid");
    }
    expect(fetch).toHaveBeenCalledTimes(sent);
    await expect(new HubCalls({ fetch }).liveAnswer("m", "cedar", "v=0")).rejects.toThrow("Set OPENAI_API_KEY in its .env");
});

it("gives up on an OpenAI that doesn't answer", async () => {
    vi.useFakeTimers();
    const fetch = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const started = new HubCalls({ openaiKey: "sk-secret", fetch }).liveAnswer("m", "cedar", "v=0").catch(error => error.message);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await started).toBe("OpenAI didn’t answer the Hub in time. Try again.");
});

it("mints a Nuance token for a persona on the Hub's key, and never passes on what a refusal held", async () => {
    const setups = { builder: { token: { personality: { system_prompt: "You are Mira." } } } };
    const answers = [Response.json({ token: "short" }), Response.json({ code: "legal_required", detail: "nk_secret" }, { status: 403 })];
    const fetch = vi.fn(async () => answers.shift());
    const f = await hub([], { keys: { nuanceKey: "nk_secret", setups, fetch } });
    const remote = await f.connect();
    expect(await remote.nuanceToken("builder")).toBe("short");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.nuancelabs.ai/session-tokens");
    expect(init.redirect).toBe("error");
    expect(init.headers.authorization).toBe("Bearer nk_secret");
    expect(JSON.parse(init.body)).toEqual({ ...setups.builder.token, end_user_id: expect.stringMatching(/^local-[a-f0-9]{24}$/) });
    await expect(remote.nuanceToken("builder")).rejects.toThrow(/^Nuance refused the Hub’s key \(403, legal_required\)\.$/);
    await expect(remote.nuanceToken("nobody")).rejects.toThrow("no such persona");
    await expect(new HubCalls({ fetch }).nuanceToken("builder")).rejects.toThrow("Set NUANCE_API_KEY in its .env");
    expect(fetch).toHaveBeenCalledTimes(2);
});

it("gives a turn the call's tools while a device is on one, and does what they ask there", async () => {
    const f = await hub([
        use("say", { text: "Your **clock** is ready." }),
        use("view", { show: "app" }),
        use("view", { show: "split" }),
        step({ text: "Done" }),
        step({ text: "Typed" }),
    ]);
    const remote = await f.connect();
    const call = await onCall(remote, ({ type, show, hasApp }) => type === "say" ? { text: "Told." } : { text: `${show} ${hasApp}`, isError: !hasApp });
    const run = await f.turn(remote, `${MARKER}\nPerson: make a clock`);
    expect(call.asked).toEqual([
        { id: expect.any(String), type: "say", text: "Your clock is ready." },
        { id: expect.any(String), type: "view", show: "app", hasApp: false },
        { id: expect.any(String), type: "view", show: "split", hasApp: false },
    ]);
    expect(results(run)).toEqual(["Told.", "app false", "split false"]);
    expect(text(f.model.seen[0])).toContain("on a voice call with Sabrina right now");

    call.hangUp();
    await settled();
    await f.turn(remote, "Thanks");
    const last = text(f.model.seen.at(-1));
    expect(last).not.toContain("right now: the voice in front of you");
    // What came by voice stays in its history.
    expect(last).toContain("A message that starts with");
});

it("tells the agent the call has ended when its device goes, or says nothing", async () => {
    const f = await hub([use("say", { text: "Nearly there." }), step({ text: "Done" })]);
    const remote = await f.connect();
    const watcher = await f.connect();
    const asked = Promise.withResolvers();
    await onCall(remote, () => { asked.resolve(); });
    const ended = f.turn(watcher, "Make a clock");
    await asked.promise;
    remote.disconnect();
    expect(results(await ended)).toEqual([NO_CALL]);

    const { port1, port2 } = new MessageChannel();
    const calls = new HubCalls({ answerMs: 5 });
    calls.join(port1, "home", "Sabrina");
    const [say] = calls.tools("home", null);
    expect((await say.call({ text: "Hello." })).text).toMatch(/didn't answer in time/);
    port2.close();
});

it("still hears a turn begun before the call moved on, and gives a later one no voice", async () => {
    const gate = Promise.withResolvers();
    const begun = Promise.withResolvers();
    const steps = [use("say", { text: "Done here." }), step({ text: "Done" }), step({ text: "Typed" })];
    const f = await hub(async () => { begun.resolve(); await gate.promise; return steps.shift(); });
    const remote = await f.connect();
    const port = await remote.callPort("home", "Sabrina");
    port.onmessage = ({ data }) => { if (data.id) port.postMessage({ id: data.id, text: "Told." }); };
    const turn = f.turn(remote, "Make a clock");
    await begun.promise;
    port.postMessage({ left: true });
    await settled();
    gate.resolve();
    expect(results(await turn)).toEqual(["Told."]);
    await f.turn(remote, "Thanks");
    expect(text(f.model.seen.at(-1))).not.toContain("on a voice call with Sabrina right now");
});

it("leaves the call to the latest device on it", async () => {
    const f = await hub([use("say", { text: "Hello." }), step({ text: "Done" })]);
    const [first, second] = [await f.connect(), await f.connect()];
    const old = await onCall(first, () => ({ text: "first" }), "Grant");
    await onCall(second, () => ({ text: "second" }));
    old.hangUp();
    await settled();
    expect(results(await f.turn(second, "Go"))).toEqual(["second"]);
});

it("keeps a call in its session, and tells the next one where things stand", async () => {
    const summary = "A clock is ready.";
    const asked = [];
    const summarizer = { provider: "test", async doGenerate({ prompt }) { asked.push(JSON.stringify(prompt)); return { content: [{ type: "text", text: summary }] }; } };
    const model = new ScriptedProvider([step({ text: "The clock ticks." })]);
    const f = await hub([], { modelFor: (_name, use) => use.endsWith(":recap") ? summarizer : model });
    const remote = await f.connect();
    expect(await remote.recap("home")).toMatchObject({ fresh: true });
    await f.turn(remote, "Make a clock");
    await remote.recordCall("home", record("call-abc-x1", "Make it blue next"), "r1");
    await remote.recordCall("home", record("call-abc-x1", "Make it blue next"), "r1");
    expect(f.studio.opened("home").ws.uncommitted).toBe(false);
    const recap = await remote.recap("home");
    expect(recap.fresh).toBe(false);
    expect(recap.text).toContain("Make a clock");
    expect(recap.text).toContain(summary);
    expect(asked[0]).toContain("Make it blue next");
    for (const bad of [{ id: "../x" }, { extra: 1 }, { lines: [{ who: "you", text: 1 }] }, { ended: 3 }]) {
        await expect(remote.recordCall("home", { ...record("call-abc-x1", "x"), ...bad })).rejects.toThrow("invalid call record");
    }
});

it.each([
    // What it writes goes through one batch, then its checkpoint is taken away.
    ["as a turn commits for the last time", "casMany"],
    ["just after a turn has", "remove"],
])("keeps a call that ends %s", async (_, method) => {
    const f = await hub([step({ text: "Done" })]);
    const remote = await f.connect();
    const chat = f.studio.opened("home");
    let said = false, kept;
    remote.watch("home", ({ event }) => { said ||= event?.kind === "TextDelta"; });
    const { kv } = chat;
    const ask = kv[method].bind(kv);
    vi.spyOn(kv, method).mockImplementation((...args) => {
        if (said && (method === "casMany" || args[0] === chat.key)) kept ??= chat.recordCall(record("call-abc-x1", "Make it blue next"));
        return ask(...args);
    });
    await f.turn(remote, "Make a clock");
    expect(kept).toBeDefined();
    await kept;
    const saved = await f.store.resolve("home");
    expect(await saved.plane("studio").get("calls/last")).toBe("call-abc-x1");
    expect((await saved.conversation.index()).runs).toHaveLength(1);
    await saved.close();
});
