import { setImmediate } from "node:timers/promises";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { withAttachments } from "../notes.js";
import { lastWords } from "../notify.js";
import { sendDraft } from "../send-draft.js";
import { Studio } from "../studio.svelte.js";
import { Spoke } from "./spoke.svelte.js";

// Copy at dispatch, deliver on a later task. Only the six Hub operations
// cross this test boundary. Listeners and disposers stay on their own side.
const post = (data) => setImmediate(structuredClone(data));

/** @param {import("./contract.js").Hub} host @returns {import("./contract.js").Hub} */
function across(host) {
    async function call(method, ...args) {
        const request = await post({ method, args });
        try {
            return post(await host[request.method](...request.args));
        } catch (error) {
            throw await post(error);
        }
    }
    return {
        listSessions: () => call("listSessions"),
        openSession: (name) => call("openSession", name),
        getRuns: (name) => call("getRuns", name),
        send: (name, prompt) => call("send", name, prompt),
        stop: (name) => call("stop", name),
        watch(name, listener) {
            let active = true;
            const subscription = post(name).then((target) => {
                if (!active) return;
                return host.watch(target, (update) => {
                    void post(update).then((copy) => {
                        if (active) listener(copy);
                    });
                });
            });
            return () => {
                if (!active) return;
                active = false;
                void subscription.then((leave) => leave?.());
            };
        },
    };
}

let store, uninstall;
vi.mock("../store.js", async (original) => ({ ...await original(), openStore: async () => store }));
vi.mock("../settings.js", async (original) => {
    const real = await original();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (original) => ({
    ...await original(),
    scriptedNow: () => new ScriptedProvider(respond),
}));

const respond = vi.fn();
function request() {
    const asked = Promise.withResolvers();
    const answer = Promise.withResolvers();
    respond.mockImplementationOnce(() => {
        asked.resolve();
        return answer.promise;
    });
    return {
        asked: asked.promise,
        reply: (step) => answer.resolve({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...step }),
    };
}

beforeEach(() => {
    uninstall = installLocks(new FakeLocks());
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    uninstall();
});

// The original ChatSession API resolves say at settlement. A Hub reports
// admission earlier. Hold the model at each request to compare the same
// points in the turn, independent of scheduling.
async function exercise(path) {
    store = await Store.open(new Memory());
    const ws = await store.open("chat");
    ws.plane("studio").set("meta", { title: "Chat", createdAt: 1, updatedAt: 1 });
    await ws.commit();
    await ws.close();
    const studio = new Studio();
    const hub = path === "original" ? null : path === "direct" ? studio.hub : across(studio.hub);
    const view = hub && new Spoke(hub, "chat");
    const updates = [];
    const disposers = [];
    try {
        if (hub) {
            const rows = await hub.listSessions();
            expect(rows).toEqual([{ name: "chat", title: "Chat", createdAt: 1, updatedAt: 1 }]);
            expect(await hub.openSession("chat")).toEqual(rows[0]);
        } else await studio.ensureOpen("chat");
        const chat = studio.opened("chat");
        const record = (update) => updates.push(update);
        disposers.push(hub ? hub.watch("chat", record) : chat.watchTurns(record));
        const leave = view?.watch();
        if (view) await view.refresh();

        const first = request();
        const second = request();
        const prompt = "write a file";
        const turn = view ? view.send(prompt) : chat.say(prompt);
        if (view) expect(await turn).toEqual({ type: "started" });
        await first.asked;
        leave?.();
        const note = "include a greeting";
        if (view) {
            const queued = await view.send(note);
            expect(queued).toEqual({ type: "queued", id: chat.queued[0].id });
        } else await chat.say(note);
        first.reply({ tool_calls: [{ name: "terminal", args: { command: "echo hello > /workspace/hello.txt" } }] });
        await second.asked;

        // Rejoin after the tool. Only the snapshot can supply its output.
        if (view) {
            expect(view.live.some((p) => p.kind === "tool")).toBe(false);
            disposers.push(view.watch());
            await view.refresh();
            expect(view.live).toEqual(chat.live);
            expect(view.runs).toEqual([]);
        }
        const parts = (view ?? chat).live;
        expect(parts).toContainEqual(expect.objectContaining({ kind: "tool", isError: false }));
        second.reply({ text: "Done." });
        await turn;
        await chat.settled();
        if (view) await vi.waitFor(() => expect(view.busy).toBe(false));
        const runs = (view ?? chat).runs;
        expect(runs).toHaveLength(1);
        expect(lastWords(runs[0])).toBe("Done.");
        expect(JSON.stringify(runs[0].messages)).toContain(note);
        const file = await chat.ws.files.readText("hello.txt");
        expect(file).toBe("hello\n");

        // Undo and workspace access are deliberately host-side.
        await chat.undo(runs[0].runId);
        if (view) await view.refresh();
        expect((view ?? chat).runs).toEqual([]);
        expect(await chat.ws.files.exists("hello.txt")).toBe(false);

        const waiting = request();
        const stopped = view ? view.send("wait") : chat.say("wait");
        if (view) expect(await stopped).toEqual({ type: "started" });
        await waiting.asked;
        // Refusing a note restores its draft. The turn it was meant to
        // join must still report its own outcome to every observer.
        vi.spyOn(chat.inbox, "put").mockRejectedValueOnce(new Error("offline"));
        const files = ["uploads/a.txt"];
        if (view) {
            chat.draft = "check";
            chat.attached = files;
            await sendDraft(view, chat, studio.shares);
            expect(chat.composerProblem).toContain("offline");
        } else {
            const message = withAttachments("check", files);
            await expect(chat.say(message)).rejects.toThrow("offline");
            chat.unsend(message);
        }
        expect(chat.draft).toBe("check");
        expect(chat.attached).toEqual(files);
        if (view) await view.stop();
        else chat.cancel();
        await stopped;
        await chat.settled();
        if (view) await vi.waitFor(() => expect(view.runs.at(-1)?.status).toBe("cancelled"));
        const cancelled = (view ?? chat).runs;
        expect(cancelled).toMatchObject([{ status: "cancelled" }]);
        if (hub) expect(updates.shift()).toEqual({ type: "snapshot", live: null });
        expect(updates.filter((u) => u.type === "ended").map((u) => u.status)).toEqual(["completed", "cancelled"]);
        expect(updates.at(-1)).toMatchObject({ type: "ended", status: "cancelled", error: null });
        return { updates, parts, runs, file, cancelled };
    } finally {
        for (const leave of disposers) leave();
        const chat = studio.opened("chat");
        chat?.cancel();
        await chat?.settled();
        if (hub) await studio.hub.shutdown();
        else if (chat) await studio.retire(chat);
        respond.mockReset();
    }
}

// Keep order, content and ID relationships (including each RunStarted
// and the corresponding stored run). Only generated values may differ.
function comparable(trace) {
    const ids = new Map();
    function visit(value, key) {
        if ((key === "runId" || key === "id") && typeof value === "string") {
            if (!ids.has(value)) ids.set(value, ids.size);
            return ids.get(value);
        }
        if ((key === "startedAt" || key === "endedAt") && typeof value === "number") return "<time>";
        if (Array.isArray(value)) return value.map((v) => visit(v));
        if (value && typeof value === "object") {
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(v, k)]));
        }
        return value;
    }
    return visit(trace);
}

it("matches the original turn across both Hub paths", { timeout: 15000 }, async () => {
    const original = comparable(await exercise("original"));
    const direct = comparable(await exercise("direct"));
    const cloned = comparable(await exercise("cloned"));
    expect(direct).toStrictEqual(original);
    expect(cloned).toStrictEqual(direct);
});

it("delivers detached data asynchronously and drops updates in flight when the viewer leaves", async () => {
    const snapshot = { type: "snapshot", live: { prompt: "before", events: [] } };
    const leave = vi.fn();
    let publish;
    const stored = [{ messages: [] }];
    const missing = new Error("missing session");
    const host = {
        openSession: vi.fn().mockRejectedValue(missing),
        watch: vi.fn((name, listener) => {
            publish = listener;
            listener(snapshot);
            snapshot.live.prompt = "after";
            return leave;
        }),
        getRuns: vi.fn(async () => stored),
    };
    const hub = across(host);
    const seen = [];
    const detach = hub.watch("chat", (value) => seen.push(value));
    const reading = hub.getRuns("chat");
    expect(host.watch).not.toHaveBeenCalled();
    expect(host.getRuns).not.toHaveBeenCalled();
    const runs = await reading;
    expect(runs[0].messages).not.toBe(stored[0].messages);
    expect(seen).toEqual([{ type: "snapshot", live: { prompt: "before", events: [] } }]);
    publish({ type: "event", event: { kind: "TextDelta", text: "late" } });
    detach();
    await setImmediate();
    expect(seen).toHaveLength(1);
    expect(leave).toHaveBeenCalledOnce();

    const error = await hub.openSession("missing").catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBe(missing);
    expect(error.message).toBe(missing.message);
});
