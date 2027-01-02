import { describe, expect, it } from "vitest";
import { FrameBuffer, uniformFrames } from "./frame-sampling.js";

const limits = { capacity: 24, maxBytes: 200, durationMs: 10000 };
const shot = { data: "YWJj" };
const times = frames => frames.map(f => f.at);

describe("bounded frame history", () => {
    it("keeps both ends of ten seconds at 8 fps after thinning to 24 frames", () => {
        const history = new FrameBuffer(limits);
        for (let i = 0; i <= 80; i++) {
            history.push(i * 125, shot);
            expect(history.size).toBeLessThanOrEqual(24);
            expect(history.bytes).toBe(history.size * shot.data.length);
        }
        const picks = times(uniformFrames(history.read(), 6));
        expect(picks).toHaveLength(6);
        expect(picks[0]).toBe(0);
        expect(picks.at(-1)).toBe(10000);
        picks.forEach((time, i) => expect(Math.abs(time - 2000 * i)).toBeLessThanOrEqual(500));
        expect(history.dropped).toBe(57);
        expect(history.push(10001, shot)).toBe(false);
        expect(history.read().at(-1).seq).toBe(81);
    });

    it("counts encoded bytes and reports gaps when thinning or rejecting a large shot", () => {
        const history = new FrameBuffer({ ...limits, maxBytes: 12 });
        history.push(0, shot);
        history.push(10, shot);
        history.push(20, { data: "YWJjZA==", format: "jpeg" });
        expect(history.bytes).toBe(12);
        expect(history.push(30, { data: shot.data.repeat(4) })).toBe(false);
        expect(history.dropped).toBe(2);
        expect(times(history.read())).toEqual([0, 20]);
        expect(history.read({ after: 1 })[0]).toMatchObject({ seq: 3, format: "jpeg" });
        history.push(40, { data: shot.data.repeat(3) });
        expect(times(history.read())).toEqual([40]);
    });

    it("expires a rolling window even when queried during a pause", () => {
        const history = new FrameBuffer({ ...limits, rolling: true });
        for (const at of [100, 200, 200, 10200]) history.push(at, shot);
        expect(times(history.read())).toEqual([200, 200, 10200]);
        expect(history.read({ after: 2, now: 10200 }).map(f => f.seq)).toEqual([3, 4]);
        expect(times(history.read({ now: 10201 }))).toEqual([10200]);
        expect(history.read({ now: 20201 })).toEqual([]);
    });

    it("can retain just one frame and never expose later captures", () => {
        const history = new FrameBuffer({ ...limits, capacity: 1 });
        history.push(1, shot);
        history.push(2, shot);
        expect(history.read({ now: 1 })).toEqual([]);
        expect(times(history.read())).toEqual([2]);
    });

    it("rejects broken bounds and out-of-order timestamps", () => {
        for (const key of Object.keys(limits)) for (const n of [0, NaN, Infinity, -1, 0.5]) {
            expect(() => new FrameBuffer({ ...limits, [key]: n })).toThrow();
        }
        const history = new FrameBuffer(limits);
        history.push(5, shot);
        for (const at of [NaN, 4, Infinity]) expect(() => history.push(at, shot)).toThrow();
        expect(history.size).toBe(1);
    });
});

describe("uniform selection", () => {
    it("picks by time across irregular capture intervals", () => {
        const frames = [0, 1, 2, 3, 4, 6, 10].map(at => ({ at }));
        expect(times(uniformFrames(frames, 3))).toEqual([0, 6, 10]);
        expect(times(uniformFrames(frames, 1))).toEqual([10]);
        expect(uniformFrames(frames, 20)).toEqual(frames);
        expect(uniformFrames([], 2)).toEqual([]);
        expect(() => uniformFrames(frames, 0)).toThrow();
    });

    it("reserves unique slots even through long gaps and timestamp ties", () => {
        const frames = [1, 1, 2, 2, 1000, 1000].map((at, seq) => ({ at, seq }));
        expect(uniformFrames(frames, 5).map(f => f.seq)).toEqual([0, 2, 3, 4, 5]);
    });
});
