import { describe, expect, it, vi } from "vitest";
import { TurnJournal } from "./journal.js";

const started = { type: "started", prompt: "go" };
const run = { kind: "RunStarted", runId: "r1" };
const cancelled = { type: "ended", status: "cancelled", reply: "", error: null };
const delta = (text) => ({ type: "event", event: { kind: "TextDelta", text } });

function setup({ live = null, limit } = {}) {
    let push;
    const leave = vi.fn();
    const hub = {
        watch(name, listener) {
            expect(name).toBe("s1");
            push = listener;
            push({ type: "snapshot", live });
            return leave;
        },
        stop: vi.fn(),
    };
    const journal = new TurnJournal("h1", "s1", hub, limit);
    const view = (cursor = null) => {
        const frames = [];
        const disconnect = journal.watch(cursor, (frame) => frames.push(frame));
        return { frames, disconnect };
    };
    return { journal, push, view, leave, hub };
}

describe("TurnJournal", () => {
    it("keeps observing with no viewers and replays up through cancellation exactly once", () => {
        const { journal, push, view, leave, hub } = setup();
        const first = view();
        expect(first.frames).toEqual([{ type: "reset", cursor: null, live: null }]);
        push(started);
        expect(journal.currentRunId).toBeNull();
        push({ type: "event", event: run });
        const { cursor } = first.frames.at(-1);
        expect(cursor).toEqual({ hubId: "h1", name: "s1", runId: "r1", sequence: 1 });
        expect(journal.currentRunId).toBe("r1");
        first.disconnect();
        push(delta("a"));
        push(cancelled);
        expect(journal.currentRunId).toBeNull();
        expect(first.frames).toHaveLength(3);
        expect(leave).not.toHaveBeenCalled();

        const { frames } = view(cursor);
        expect(frames.map((f) => f.update)).toEqual([delta("a"), cancelled]);
        expect(frames.map((f) => f.cursor.sequence)).toEqual([2, 3]);
        expect(view(frames.at(-1).cursor).frames).toEqual([]);
        expect(view().frames).toEqual([{ type: "reset", cursor: frames.at(-1).cursor, live: null }]);
        journal.close();
        journal.close();
        expect(leave).toHaveBeenCalledOnce();
        expect(hub.stop).not.toHaveBeenCalled();
        expect(() => view()).toThrow("closed");
    });

    it("adopts a running snapshot, replays a bounded suffix, and resets outside that window", () => {
        const live = { prompt: "go", events: [run, delta("a").event] };
        const { journal, view, push } = setup({ live, limit: 2 });
        const { frames } = view();
        expect(journal.currentRunId).toBe("r1");
        expect(frames[0].live).toEqual(live);
        push(delta("b"));
        push(delta("c"));
        push(delta("d"));
        const cursor = frames[0].cursor;
        expect(view(frames[1].cursor).frames).toEqual(frames.slice(2));
        for (const sequence of [cursor.sequence, 0, 2.5, 99]) {
            expect(view({ ...cursor, sequence }).frames).toEqual([{
                type: "reset", cursor: frames.at(-1).cursor, live: { prompt: "go", events: [run, delta("abcd").event] },
            }]);
        }
        expect(() => view({ ...cursor, hubId: "other" })).toThrow("another Hub");
        expect(() => view({ ...cursor, name: "other" })).toThrow("session");
    });

    it("handles an automatic wake before a run ID and a turn that ends without one", () => {
        const { push, view } = setup({ live: { prompt: "", events: [] } });
        expect(view().frames[0]).toEqual({ type: "reset", cursor: null, live: { prompt: "", events: [] } });
        push({ type: "event", event: run, prompt: "wake" });
        expect(view().frames[0].live).toEqual({ prompt: "wake", events: [run] });
        push(cancelled);
        push(started);
        expect(view().frames[0]).toEqual({ type: "reset", cursor: null, live: { prompt: "go", events: [] } });
        push(cancelled);
        expect(view().frames[0]).toEqual({ type: "reset", cursor: null, live: null });
    });

    it.each(["r1", "r2"])("resets an older cursor on a subsequent turn with ID %s", (runId) => {
        const { push, view } = setup({ live: { prompt: "go", events: [run] } });
        push(cancelled);
        const { cursor } = view().frames[0];
        push(started);
        expect(view(cursor).frames[0].type).toBe("reset");
        push({ type: "event", event: { ...run, runId } });
        push(delta("new"));
        const fresh = view().frames;
        expect(view(cursor).frames).toEqual(fresh);
        expect(fresh[0].cursor.sequence).toBeGreaterThan(cursor.sequence);
    });

    it("isolates nested data and attaches during delivery without duplicating the current event", () => {
        const { journal, push, view } = setup({ live: { prompt: "go", events: [run] } });
        let late;
        journal.watch(null, (frame) => {
            if (!frame.update) return;
            frame.update.event.args.command = "changed";
            frame.cursor.sequence = -1;
            late = view();
        });
        const other = view();
        const event = { kind: "ToolStarted", args: { command: "echo hello" } };
        push({ type: "event", event });
        event.args.command = "changed";
        expect(late.frames).toHaveLength(1);
        expect(late.frames[0].live.events.at(-1).args.command).toBe("echo hello");
        late.frames[0].live.events.at(-1).args.command = "also changed";
        const replay = view(other.frames[0].cursor).frames;
        expect(replay).toEqual(other.frames.slice(1));
        expect(replay[0].update.event.args.command).toBe("echo hello");
        expect(replay[0].cursor.sequence).toBe(2);
    });

    it("queues reentrant updates behind the whole replay and behind each pending live update", () => {
        const { journal, push, view } = setup({ live: { prompt: "go", events: [run] } });
        const { cursor } = view().frames[0];
        push(delta("a"));
        push(delta("b"));
        const replay = [];
        journal.watch(cursor, (frame) => {
            replay.push(frame.update.event.text);
            if (frame.update.event.text === "a") push(delta("c"));
            if (frame.update.event.text === "d") push(delta("e"));
        });
        const second = view();
        push(delta("d"));
        expect(replay).toEqual(["a", "b", "c", "d", "e"]);
        expect(second.frames.slice(1).map((f) => f.update)).toEqual([delta("d"), delta("e")]);
    });
});
