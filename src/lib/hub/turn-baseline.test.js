/**
 * The existing ChatSession is the reference for a local Hub turn.
 * Pause at model requests so observers can leave and return without
 * timing assumptions about the worker, the tool or the watch callbacks.
 */
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { ScriptedProvider } from "agex-ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLocks, installLocks } from "../fake-locks.js";
import { lastWords } from "../notify.js";
import { ChatSession } from "../session.svelte.js";

vi.mock("../settings.js", async (importOriginal) => {
    const real = await importOriginal();
    return { ...real, getSettings: () => ({ ...real.DEFAULTS, accessMode: "scripted" }), isConfigured: () => true };
});
vi.mock("../scripted.js", async (importOriginal) => ({
    ...(await importOriginal()),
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
        // Surface an early turn failure instead of timing out at the barrier.
        asked: (turn) => Promise.race([asked.promise, turn.then(() => {
            throw new Error("turn ended before its model request");
        })]),
        reply: (step) => answer.resolve({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...step }),
    };
}

let session;
let uninstall;

beforeEach(async () => {
    uninstall = installLocks(new FakeLocks());
    const items = new Map();
    vi.stubGlobal("localStorage", {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: (k) => items.delete(k),
    });
    const store = await Store.open(new Memory());
    session = new ChatSession("s1", { current: null, opened: () => undefined });
    await session.open(await store.open("s1"));
});

afterEach(async () => {
    if (session.busy) session.cancel();
    await session.settled();
    await session.close();
    respond.mockReset();
    vi.unstubAllGlobals();
    uninstall();
});

describe("observing a local turn", () => {
    it("keeps the tool's work across a gap in observation, then undoes it with the answer", async () => {
        const first = request();
        const second = request();
        const before = [];
        const leave = session.watchTurns((h) => before.push(h));
        const turn = session.say("make a file");
        await first.asked(turn);
        leave();

        // No watchers while the terminal call runs.
        const seen = before.length;
        first.reply({ tool_calls: [{ name: "terminal", args: { command: "echo hi > /workspace/made.txt" } }] });
        await second.asked(turn);
        expect(session.live).toContainEqual(expect.objectContaining({ kind: "tool", name: "terminal", isError: false }));
        const after = [];
        const detach = session.watchTurns((h) => after.push(h));
        expect(after).toEqual([]);
        second.reply({ text: "Made it." });
        await turn;
        detach();

        expect(before[0]).toEqual({ type: "started", prompt: "make a file" });
        const start = before.find((h) => h.event?.kind === "RunStarted");
        expect(start).toBeDefined();
        expect(before).toHaveLength(seen);
        // watchTurns only reports future activity. The returning view
        // gets its earlier history from the session, never a second start.
        expect(after.some((h) => h.type === "started" || h.event?.kind === "RunStarted" || h.event?.kind === "ToolStarted")).toBe(false);
        const streamed = after.filter((h) => h.event?.kind === "TextDelta").map((h) => h.event.text).join("");
        expect(streamed).toBe("Made it.");
        expect(after.at(-1)).toMatchObject({ type: "ended", status: "completed", reply: streamed });
        expect(session.live).toEqual([]);
        expect(session.runs).toHaveLength(1);
        const [run] = session.runs;
        expect(run.runId).toBe(start.event.runId);
        expect(lastWords(run)).toBe(streamed);
        expect(await session.ws.files.readText("made.txt")).toBe("hi\n");

        await session.undo(run.runId);
        expect(session.runs).toEqual([]);
        expect(await session.ws.files.exists("made.txt")).toBe(false);
    });

    it("keeps a mid-turn message on the same run while the view is away", async () => {
        const first = request();
        const second = request();
        const turn = session.say("check the folder");
        await first.asked(turn);
        await session.say("include hidden files");
        expect(session.queued.map((note) => note.text)).toEqual(["include hidden files"]);
        first.reply({ tool_calls: [{ name: "terminal", args: { command: "ls -a" } }] });
        await second.asked(turn);
        second.reply({ text: "Checked." });
        await turn;

        const late = vi.fn();
        const detach = session.watchTurns(late);
        expect(late).not.toHaveBeenCalled();
        expect(session.queued).toEqual([]);
        expect(session.runs).toHaveLength(1);
        expect(JSON.stringify(session.runs[0].messages)).toContain("include hidden files");
        expect(lastWords(session.runs[0])).toBe("Checked.");
        detach();
    });

    it("lets one observer leave while the other sees the person stop the turn", async () => {
        const first = request();
        const viewer = vi.fn();
        const leave = session.watchTurns(viewer);
        const peer = [];
        const detach = session.watchTurns((h) => peer.push(h));
        const turn = session.say("wait");
        await first.asked(turn);
        leave();
        expect(session.busy).toBe(true);
        const seen = viewer.mock.calls.length;
        session.cancel();
        await turn;
        detach();

        expect(viewer).toHaveBeenCalledTimes(seen);
        expect(peer[0]).toEqual({ type: "started", prompt: "wait" });
        expect(peer.at(-1)).toMatchObject({ type: "ended", status: "cancelled" });
        expect(session.runs).toMatchObject([{ status: "cancelled" }]);
    });
});
