import { beforeEach, expect, it, vi } from "vitest";
import { endOf, furthest, newSince, readSeen, splitAt, writeSeen } from "./seen.js";

const text = (words = "Hello") => ({ kind: "text", text: words });
const thought = { kind: "thinking", text: "Hm" };
const call = (result = "ok") => ({ kind: "tool", name: "run_ts", args: {}, result, isError: false, images: [] });
/** A stored turn of `steps` replies. */
const run = (runId, steps = 1) => ({
    runId, status: "completed",
    messages: [
        { id: runId + "-u", role: "user", parts: [{ kind: "text", text: "Do it" }] },
        { id: runId + "-a", role: "assistant", parts: Array.from({ length: steps }, (_, i) => ({ kind: "text", text: "Part " + i })) },
    ],
});
const [one, two, three] = [run("1"), run("2", 3), run("3")];

let kept;
beforeEach(() => {
    kept = new Map();
    vi.stubGlobal("localStorage", { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) });
});

it("counts a running turn's finished steps, and no thought or half-written reply", () => {
    expect(endOf([one], null)).toEqual({ after: "1", part: null });
    expect(endOf([], [])).toEqual({ after: "", part: 0 });
    expect(endOf([one], [thought, call(), text()])).toEqual({ after: "1", part: 1 });
    expect(endOf([one], [text(), call(null)])).toEqual({ after: "1", part: 1 });
    expect(endOf([one], [text(), call(), call(null)])).toEqual({ after: "1", part: 2 });
});

it("finds nothing new at the end, on a first look, or when the turn it names was undone", () => {
    expect(newSince(null, [one, two], null)).toBeNull();
    expect(newSince({ after: "2", part: null }, [one, two], null)).toBeNull();
    expect(newSince({ after: "gone", part: null }, [one, two], null)).toBeNull();
    expect(newSince({ after: "1", part: 3 }, [one, two], null)).toBeNull();
    expect(newSince({ after: "1", part: 1 }, [one], [call()])).toBeNull();
});

it("starts what's new before a turn, or after the steps of it that were seen", () => {
    expect(newSince({ after: "1", part: null }, [one, two, three], null)).toEqual({ after: "1", part: null });
    // left mid-turn: it ran on, and ended
    expect(newSince({ after: "1", part: 1 }, [one], [call(), text()])).toEqual({ after: "1", part: 1 });
    expect(newSince({ after: "1", part: 1 }, [one, two], null)).toEqual({ after: "1", part: 1 });
    // all of that turn was seen, and another came
    expect(newSince({ after: "1", part: 3 }, [one, two, three], null)).toEqual({ after: "2", part: null });
    expect(newSince({ after: "1", part: 3 }, [one, two], [])).toEqual({ after: "2", part: null });
    // a first turn, seen from its start
    expect(newSince({ after: "", part: 0 }, [one], null)).toEqual({ after: "", part: 0 });
});

it("goes on, and not back to a turn's start before it's heard of", () => {
    expect(furthest(null, { after: "1", part: null })).toEqual({ after: "1", part: null });
    expect(furthest({ after: "1", part: 2 }, { after: "1", part: null })).toEqual({ after: "1", part: 2 });
    expect(furthest({ after: "1", part: 2 }, { after: "1", part: 4 })).toEqual({ after: "1", part: 4 });
    expect(furthest({ after: "1", part: 2 }, { after: "2", part: null })).toEqual({ after: "2", part: null });
});

it("splits after that many steps, whatever thoughts are between", () => {
    const items = [thought, call(), thought, text(), call()];
    expect([0, 1, 2, 3, 9].map((steps) => splitAt(items, steps))).toEqual([0, 2, 4, 5, 5]);
});

it("keeps each session's place, and forgets the ones longest unchanged", () => {
    expect(readSeen("a")).toBeNull();
    for (let i = 0; i < 301; i++) writeSeen("s" + i, { after: "r" + i, part: null });
    writeSeen("s1", { after: "later", part: 2 });
    writeSeen("new", { after: "x", part: 0 });
    expect(readSeen("s0")).toBeNull();
    expect(readSeen("s2")).toBeNull();
    expect(readSeen("s1")).toEqual({ after: "later", part: 2 });
    expect(Object.keys(JSON.parse(kept.get("agex-seen")))).toHaveLength(300);
    kept.set("agex-seen", '{"a":7}');
    expect(readSeen("a")).toBeNull();
});
