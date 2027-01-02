/**
 * Frames on one monotonic clock. Keep times numeric until grid rendering.
 * Sequence numbers start at one so a reader can ask for everything after
 * zero, and distinguish two samples with the same timestamp.
 *
 * @typedef {Readonly<{ seq: number, at: number, data: string, format: "jpeg" | "png" }>} Frame
 */

/**
 * A bounded recording or rolling history. A recording ends at its duration
 * limit. A rolling window ages out old samples instead. The byte limit is
 * for the retained base64 payloads, independent of the number of grid tiles.
 * A producer owns its timer, capture budget and cancellation.
 */
export class FrameBuffer {
    /** @type {Frame[]} */
    #frames = [];
    #bytes = 0;
    #count = 0;
    #first = 0;
    #last = -Infinity;
    #capacity;
    #maxBytes;
    #duration;
    #rolling;

    /** @param {{ capacity: number, maxBytes: number, durationMs: number, rolling?: boolean }} limits */
    constructor({ capacity, maxBytes, durationMs, rolling = false }) {
        if (![capacity, maxBytes, durationMs].every(n => Number.isSafeInteger(n) && n > 0)) {
            throw new RangeError("Frame limits must be positive integers");
        }
        this.#capacity = capacity;
        this.#maxBytes = maxBytes;
        this.#duration = durationMs;
        this.#rolling = rolling;
    }

    get bytes() { return this.#bytes; }
    get size() { return this.#frames.length; }
    get dropped() { return this.#count - this.size; }

    /** @param {number} index */
    #drop(index) {
        this.#bytes -= this.#frames.splice(index, 1)[0].data.length;
    }

    /**
     * False if this capture falls past the end of a recording or cannot fit
     * by itself. Never let an oversize capture evict valid history for space.
     * @param {number} at capture time in ms
     * @param {{ data: string, format?: "jpeg" | "png" }} shot
     */
    push(at, { data, format = "png" }) {
        if (!Number.isFinite(at) || at < this.#last) throw new RangeError("Expected monotonic capture times");
        if (!data) throw new Error("Empty frame");
        if (!this.#count) this.#first = at;
        this.#last = at;
        const seq = ++this.#count;
        if (this.#rolling) {
            while (this.size && this.#frames[0].at < at - this.#duration) this.#drop(0);
        } else if (at - this.#first > this.#duration) return false;
        if (data.length > this.#maxBytes) return false;
        this.#frames.push(Object.freeze({ at, seq, data, format }));
        this.#bytes += data.length;
        while (this.size > this.#capacity || this.#bytes > this.#maxBytes) {
            // Thin dense intervals first. Preserve both ends whenever they
            // fit together, and prefer the newest if only one fits.
            let remove = 0;
            let shortest = Infinity;
            for (let i = 1; i < this.size - 1; i++) {
                const span = this.#frames[i + 1].at - this.#frames[i - 1].at;
                if (span < shortest) {
                    shortest = span;
                    remove = i;
                }
            }
            this.#drop(remove);
        }
        return true;
    }

    /**
     * Read without advancing a consumer's cursor. `now` can be later than
     * the last capture if a rolling source stalls. For replay, feed only
     * captures available by the requested time, since later ones can evict.
     * @param {{ after?: number, now?: number }} [options]
     */
    read({ after = 0, now = this.#last } = {}) {
        const start = this.#rolling ? now - this.#duration : -Infinity;
        return this.#frames.filter(f => f.seq > after && f.at >= start && f.at <= now);
    }
}

/**
 * Closest samples to evenly spaced times. Reserve one distinct sample per
 * remaining slot, including the newest. Prefer the later sample on a tie.
 * @template {{ at: number }} T
 * @param {readonly T[]} frames in capture order
 * @param {number} limit
 * @returns {T[]}
 */
export function uniformFrames(frames, limit) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Expected a positive frame count");
    if (frames.length <= limit) return frames.slice();
    if (limit === 1) return frames.slice(-1);
    const last = frames[frames.length - 1];
    const step = (last.at - frames[0].at) / (limit - 1);
    const picks = [frames[0]];
    let next = 1;
    for (let i = 1; i < limit - 1; i++) {
        const target = frames[0].at + i * step;
        const end = frames.length - (limit - i);
        while (next < end && Math.abs(frames[next + 1].at - target) <= Math.abs(frames[next].at - target)) next++;
        picks.push(frames[next++]);
    }
    picks.push(last);
    return picks;
}
