/** What the Hub sends a page that moves as (`extension/hub/capture.js`). */
const CODEC = "vp8";
/** Pieces in the decoder at most. */
const INSIDE = 4;

/**
 * A tab's video, decoded as it comes. Each piece follows from the one
 * before, so none is left out, and the first is whole.
 * @template T
 */
export class Film {
    /** @type {VideoDecoder | null} */
    #decoder = null;
    #show;
    #failed;
    /** What to show each piece in the decoder with, by its stamp. @type {Map<number, T>} */
    #inside = new Map();
    /** Pushes that wait for room. @type {Set<() => void>} */
    #waiting = new Set();

    /** @param {(frame: VideoFrame, tag: T) => void} show @param {() => void} failed called when it can't go on */
    constructor(show, failed) {
        this.#show = show;
        this.#failed = failed;
    }

    /** Whether this browser can. @returns {Promise<boolean>} */
    static async plays() {
        if (typeof VideoDecoder === "undefined") return false;
        return VideoDecoder.isConfigSupported({ codec: CODEC }).then(({ supported }) => supported === true, () => false);
    }

    /** @param {{ key: boolean, stamp: number, data: Uint8Array }} piece
     *  @param {T} [tag] without one it isn't shown
     *  @returns {Promise<void>} once there's room for more */
    push({ key, stamp, data }, tag) {
        if (key && !this.#decoder) this.#open();
        const decoder = this.#decoder;
        if (!decoder) return Promise.resolve();
        if (tag !== undefined) this.#inside.set(stamp, tag);
        decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: stamp, data }));
        if (decoder.decodeQueueSize < INSIDE) return Promise.resolve();
        return new Promise((resolve) => this.#waiting.add(resolve));
    }

    #open() {
        const decoder = this.#decoder = new VideoDecoder({
            output: (frame) => {
                const tag = this.#inside.get(frame.timestamp);
                this.#inside.delete(frame.timestamp);
                if (tag !== undefined && this.#decoder === decoder) this.#show(frame, tag);
                frame.close();
            },
            error: () => {
                if (this.#decoder !== decoder) return;
                this.close();
                this.#failed();
            },
        });
        decoder.addEventListener("dequeue", () => { if (this.#decoder === decoder) this.#makeRoom(); });
        decoder.configure({ codec: CODEC, optimizeForLatency: true });
    }

    #makeRoom() {
        for (const go of this.#waiting) go();
        this.#waiting.clear();
    }

    close() {
        const decoder = this.#decoder;
        this.#decoder = null;
        this.#inside.clear();
        this.#makeRoom();
        if (decoder && decoder.state !== "closed") decoder.close();
    }
}
