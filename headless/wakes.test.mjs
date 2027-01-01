import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { Policy, ScriptedProvider } from "agex-ts";
import { expect, it, onTestFinished, vi } from "vitest";
import { planResponses } from "../src/lib/plan-responses.js";
import { createRegistry } from "./providers/registry.mjs";
import { openChoices } from "./providers/choices.mjs";
import { SiteApprovals } from "./approvals.mjs";
import { noWorker, step as reply, use } from "./check/scripted.mjs";
import { DurableRequestLedger } from "./ledger.mjs";
import { openSessions } from "./sessions.mjs";

const step = (text, fail = "") => reply({ text, fail });

async function fixture(steps, modelFor, options = {}) {
    const root = mkdtempSync(join(tmpdir(), "hub-wake-"));
    const ledger = new DurableRequestLedger(join(root, "admissions.sqlite"));
    const store = await Store.open(new Memory());
    for (const name of ["home", "home.child"]) await (await store.open(name)).close();
    const model = new ScriptedProvider(steps);
    let now = Date.now(), paused = false, left = 1;
    const background = {
        paused: () => paused, now: () => now,
        allowance: () => ({
            status: () => ({ left }),
            take() { if (!left) return false; left--; return true; },
            heard() { left = 10; },
        }),
    };
    const studio = await openSessions({ store, model, modelFor, runner: noWorker, ledger, background, ...options });
    onTestFinished(async () => {
        await studio.close();
        ledger.close();
        rmSync(root, { recursive: true, force: true });
    });
    const workspaces = await studio.workspaces();
    expect(workspaces.map(ws => ws.session)).toEqual(["home"]);
    const chat = studio.opened("home");
    const inbox = chat.session.inbox;
    const note = text => inbox.putSchedule(text, { origin: "check", fire: crypto.randomUUID(), final: true });
    const send = id => ledger.run(id, { method: "send", name: "home", args: ["hello"] },
        () => studio.hub.sendTracked("home", "hello", id));
    function ended() {
        const done = Promise.withResolvers();
        const leave = chat.watch(update => {
            if (update.type === "ended") {
                leave();
                done.resolve(update.status);
            }
        });
        return done.promise;
    }
    return {
        model, chat, studio, ledger, note, inbox, ended, send, wake: () => chat.checkWake(),
        pause(value) { paused = value; }, left: () => left,
        credit() { left++; }, advance(ms) { now += ms; },
    };
}

it("uses one admission for concurrent nudges, holds notes on pause and defers at zero", async () => {
    const f = await fixture([step("OK"), step("again")]);
    await f.note("Time for a briefing");
    f.pause(true);
    await f.wake();
    expect(f.left()).toBe(1);
    expect(f.model.seen).toHaveLength(0);
    f.pause(false);
    const done = f.ended();
    const [a, b] = await Promise.all([f.wake(), f.wake()]);
    expect(a.type).toBe("started");
    expect(b.runId).toBe(a.runId);
    expect(await done).toBe("completed");
    expect(f.left()).toBe(0);
    expect(f.ledger.pending()).toEqual([]);
    const [first] = await f.chat.session.runs();
    expect(first.runId).toBe(a.runId);
    expect(first.messages[0].parts[0].text).toContain("Time for a briefing");
    await f.note("second");
    await f.studio.hub.openSession("home");
    await f.wake();
    expect(f.model.seen).toHaveLength(1);
    expect(await f.inbox.pending()).toHaveLength(1);
    f.credit();
    const again = f.ended();
    await f.wake();
    expect(await again).toBe("completed");
    expect(await f.inbox.pending()).toEqual([]);
});

it("leaves the active turn alone and refills only on a new owner admission", async () => {
    const blocked = Promise.withResolvers();
    const f = await fixture(() => blocked.promise);
    const done = f.ended();
    const admission = await f.send("owner");
    expect(f.left()).toBe(10);
    await f.note("queued");
    expect(await f.wake()).toBeUndefined();
    blocked.resolve(step("done"));
    await done;
    const delivered = f.ended();
    await f.wake();
    await delivered;
    expect(f.left()).toBe(9);
    expect(await f.send("owner")).toEqual(admission);
    expect(f.left()).toBe(9);
    expect(f.model.seen).toHaveLength(2);
});

it("applies World's failed-wake backoff and never resumes an interrupted turn automatically", async () => {
    const f = await fixture([step("", "error"), step("", "provider")]);
    await f.note("check");
    const first = f.ended();
    await f.wake();
    expect(await first).toBe("failed");
    f.credit();
    await f.wake();
    expect(f.model.seen).toHaveLength(1);
    f.advance(60000);
    const second = f.ended();
    await f.wake();
    expect(await second).toBe("interrupted");
    await f.note("must wait");
    f.advance(3600000);
    f.credit();
    await f.wake();
    expect(f.left()).toBe(1);
    expect(f.model.seen).toHaveLength(2);
});

it("pins the selected model for every round and keeps history when a wake uses the next one", async () => {
    const blocked = Promise.withResolvers();
    const first = new ScriptedProvider(() => first.seen.length === 1
        ? { ...step(""), tool_calls: [{ name: "terminal", args: { command: "echo hello" } }] }
        : blocked.promise);
    const next = new ScriptedProvider([step("awake")]);
    let selected = first;
    const modelFor = vi.fn(() => selected);
    const f = await fixture([], modelFor);
    expect(modelFor).not.toHaveBeenCalled();
    const apply = vi.fn(() => { selected = next; return "saved"; });
    const done = f.ended();
    await f.send("owner");
    await expect(f.chat.changeModel(apply)).rejects.toThrow("Session busy");
    expect(apply).not.toHaveBeenCalled();
    blocked.resolve(step("original answer"));
    expect(await done).toBe("completed");
    expect(first.seen).toHaveLength(2);
    expect(await f.chat.changeModel(apply)).toBe("saved");
    await f.note("new note");
    const end = f.ended();
    await f.wake();
    expect(await end).toBe("completed");
    expect(modelFor.mock.calls).toEqual([["home", "home"], ["home", "home"]]);
    expect(next.seen[0].flatMap(m => m.parts).map(p => p.text)).toContain("original answer");
    expect(await f.inbox.pending()).toEqual([]);
    expect(f.model.seen).toHaveLength(0);
});

it("rejects a change if a turn started and ended during the history read", async () => {
    const f = await fixture([], () => new ScriptedProvider([step("done")]));
    const read = Promise.withResolvers();
    vi.spyOn(f.chat.session, "runs").mockReturnValueOnce(read.promise);
    const apply = vi.fn();
    const changing = f.chat.changeModel(apply);
    const end = f.ended();
    await f.send("owner");
    await end;
    read.resolve([]);
    await expect(changing).rejects.toThrow("Session busy");
    expect(apply).not.toHaveBeenCalled();
});

it("rebinds on resume and declines changes until the interrupted turn ends", async () => {
    const modelFor = vi.fn()
        .mockReturnValueOnce(new ScriptedProvider([step("", "provider")]))
        .mockReturnValueOnce(new ScriptedProvider([step("resumed")]));
    const f = await fixture([], modelFor);
    const first = f.ended();
    const { runId } = await f.send("owner");
    expect(await first).toBe("interrupted");
    const apply = vi.fn();
    await expect(f.chat.changeModel(apply)).rejects.toThrow("interrupted");
    expect(apply).not.toHaveBeenCalled();
    const end = f.ended();
    await f.ledger.run("retry", { method: "resume", name: "home", args: [runId] },
        () => f.studio.hub.resume("home", runId, "retry"));
    expect(await end).toBe("completed");
    expect(modelFor.mock.calls).toEqual([["home", "home"], ["home", "home"]]);
    await f.chat.changeModel(apply);
    expect(apply).toHaveBeenCalledOnce();
});

it("keeps unavailable sessions readable and switchable without spending a wake or falling back", async () => {
    const modelFor = vi.fn(() => { throw new Error("Provider unavailable"); });
    let ready = false;
    const f = await fixture([step("wrong")], modelFor, { modelReady: () => ready });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    await expect(f.send("owner")).rejects.toThrow("Provider unavailable");
    await f.wake();
    expect(warn).not.toHaveBeenCalled();
    await f.note("held");
    // The clock checks every few seconds. None of these may be recorded.
    const admit = vi.spyOn(f.ledger, "run");
    for (let i = 0; i < 5; i++) {
        expect(await f.wake()).toBeUndefined();
        f.advance(3000);
    }
    expect(admit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0][0]).toMatch(/^home: .*unavailable/);
    expect(f.left()).toBe(1);
    expect(await f.inbox.pending()).toHaveLength(1);
    expect(f.model.seen).toHaveLength(0);
    expect(await f.studio.hub.getRuns("home")).toEqual([]);
    await f.chat.changeModel(() => {
        ready = true;
        modelFor.mockReturnValue(new ScriptedProvider([step("ok")]));
    });
    const end = f.ended();
    await f.wake();
    expect(await end).toBe("completed");
    expect(f.left()).toBe(0);
    expect(await f.inbox.pending()).toEqual([]);
});

it("folds a long history for the selected model and keeps the stored turns whole", async () => {
    const first = new ScriptedProvider([{ ...step("original answer"), input_tokens: 5000 }]);
    const next = new ScriptedProvider([step("SUMMARY"), step("continued")]);
    let selected = first;
    const f = await fixture([], () => selected, { compaction: new Policy(1000) });
    const turn = async id => {
        const end = f.ended();
        await f.send(id);
        expect(await end).toBe("completed");
    };
    await turn("one");
    expect(first.seen).toHaveLength(1);
    selected = next;
    await turn("two");
    // The replacement writes the summary, then continues from it.
    expect(next.seen).toHaveLength(2);
    const sent = next.seen[1].flatMap(m => m.parts).map(p => p.text).join("\n");
    expect(sent).toContain("SUMMARY");
    expect(sent).not.toContain("original answer");
    const runs = await f.studio.hub.getRuns("home");
    expect(runs).toHaveLength(2);
    expect(JSON.stringify(runs[0])).toContain("original answer");
});

/** A session whose `browser` has a step to confirm and a tab to hand over,
 *  with an owner who answers within `patience` or not at all. */
function asking(steps, patience) {
    const approvals = new SiteApprovals({ patience });
    const on = { tab: 1, title: "A page", url: "https://example.org/" };
    const browser = { tools: ({ asks }) => [{
        name: "browser", description: "", parameters: { type: "object", properties: {} },
        call: async ({ kind }) => {
            try {
                const yes = await (kind === "confirm" ? asks.confirm("home", { step: "Click Pay", ...on }) : asks.handoff("home", { what: "Sign in", ...on }));
                return { text: `answered ${yes}`, images: [], isError: false };
            } catch (error) { return { text: error.message, images: [], isError: true }; }
        },
    }] };
    return fixture(steps, undefined, { approvals, browser }).then(f => ({
        ...f, ...approvals.controls,
        results: async () => (await f.chat.session.runs()).map(({ messages }) => messages.flatMap(({ parts }) => parts).find(({ kind }) => kind === "tool_result")?.content),
    }));
}
const site = use("request_sites", { domains: ["example.org"], why: "Read the news" });

it.each([
    ["a site", site, "Nobody answered"],
    ["a step to confirm", use("browser", { kind: "confirm" }), "nobody answered, so this step wasn't taken: Click Pay"],
    ["a handoff", use("browser", { kind: "handoff" }), "nobody answered, so this wasn't done: Sign in"],
])("finishes a scheduled turn that asks for %s with nobody there, and starts the next", async (_, asks, said) => {
    const f = await asking([asks, step("Reported"), step("Next")], 30);
    f.credit();
    await f.note("Collect the news");
    const first = f.ended();
    await f.wake();
    expect(await first).toBe("completed");
    expect((await f.results())[0]).toContain(said);
    await f.note("Collect it again");
    const next = f.ended();
    await f.wake();
    expect(await next).toBe("completed");
    expect(await f.chat.session.runs()).toHaveLength(2);
});

it("waits for the owner past that in a turn they started", async () => {
    const f = await asking([site, step("Read it")], 20);
    const done = f.ended();
    await f.send("owner");
    const [ask] = await vi.waitFor(async () => {
        const asked = await f.approvals("home");
        expect(asked).toHaveLength(1);
        return asked;
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(await f.approvals("home")).toEqual([ask]);
    expect(ask.missed).toBeUndefined();
    await f.answer("home", ask.id, true);
    expect(await done).toBe("completed");
    expect((await f.results())[0]).toContain("Owner allowed");
});

// Exercise admission, the SDK and agex's actual run loop together.
const delta = { type: "response.output_text.delta", item_id: "demo", delta: "hi", output_index: 0, content_index: 0, sequence_number: 0 };
const sse = (...events) => new Response(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""),
    { headers: { "content-type": "text/event-stream" } });

async function planFixture(send) {
    const root = mkdtempSync(join(tmpdir(), "hub-wake-plan-"));
    const registry = createRegistry({ HUB_MODEL: "chatgpt:demo", CHATGPT_ENABLED: "true", OPENAI_API_KEY: "private" }, {
        plan: { models: [], model: id => planResponses(id, "https://fake.invalid", send, "chatgpt") },
    });
    const choices = openChoices(root, registry);
    onTestFinished(() => {
        choices.close();
        rmSync(root, { recursive: true, force: true });
    });
    return { ...await fixture([], choices.modelFor, { modelReady: choices.modelReady }), choices, registry };
}

it.each([
    ["missing final event", () => sse(delta), "failed", /interrupted/],
    ["empty stream", () => sse(), "failed", /interrupted/],
    ["broken read", () => new Response(new ReadableStream({ start(c) { c.error(new Error("secret")); } }),
        { headers: { "content-type": "text/event-stream" } }), "failed", /interrupted/],
    ["temporary outage", () => Response.json({ error: { code: "subscription_sharing_usage_unavailable", message: "secret" } },
        { status: 503 }), "interrupted", /temporarily unavailable/],
    ["new login", () => Response.json({ error: "sign_in_required", detail: "secret" }, { status: 401 }), "failed", /chatgpt login/],
])("records %s safely and never replays the request", async (_, respond, status, hint) => {
    const send = vi.fn(respond);
    const f = await planFixture(send);
    const end = f.ended();
    const events = [];
    const leave = f.chat.watch(event => events.push(event));
    await f.send("once");
    expect(await end).toBe(status);
    expect(send).toHaveBeenCalledOnce();
    const history = JSON.stringify(await f.studio.hub.getRuns("home"));
    leave();
    expect(JSON.stringify(events.at(-1))).toMatch(hint);
    if (status !== "interrupted") expect(history).toMatch(hint);
    expect(JSON.stringify(events)).not.toMatch(/secret|private|fake.invalid/);
    expect(history).not.toMatch(/secret|private|fake.invalid/);
});

it("holds later scheduled notes on a ChatGPT limit until an owner turn succeeds", async () => {
    const send = vi.fn()
        .mockResolvedValueOnce(Response.json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "secret" } }, { status: 429 }))
        .mockImplementation(() => sse(delta, { type: "response.completed", response: {} }));
    const f = await planFixture(send);
    await f.note("first");
    const refused = f.ended();
    await f.wake();
    expect(await refused).toBe("failed");
    expect(f.choices.modelReady("home")).toBe(false);
    expect(f.registry.canWake("openai:other")).toBe(true);
    const history = JSON.stringify(await f.studio.hub.getRuns("home"));
    expect(history).toContain("chatgpt.com/settings/usage");
    expect(history).not.toContain("secret");
    f.credit();
    await f.note("pending");
    for (let i = 0; i < 3; i++) {
        f.advance(3600_000);
        await f.wake();
    }
    expect(f.left()).toBe(1);
    expect((await f.inbox.pending()).length).toBeGreaterThan(0);
    expect(send).toHaveBeenCalledOnce();
    const resumed = f.ended();
    await f.send("explicit");
    expect(await resumed).toBe("completed");
    expect(f.choices.modelReady("home")).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(await f.inbox.pending()).toEqual([]);
});
