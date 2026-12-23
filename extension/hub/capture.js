/**
 * Tabs as video, for the owner's views (`view.js`), which says when: a worker
 * can't film a tab, so this is a page of the extension's that nobody sees.
 *
 * Each piece of video follows from the one before, so none may be left out
 * once it's encoded. What there's no room for is dropped before that: only a
 * tab's latest picture is ever encoded.
 */

export const CODEC = "vp8";
/** How far ahead of its bitrate a film may be, in ms. The encoder goes well
 *  over it when a large page scrolls fast, which would queue on a slow link:
 *  fewer pictures are encoded then. */
const AHEAD_MS = 100;

/**
 * `on`: whether its pictures are wanted now. `room`: whether the views can
 * take more. `key`: whether the next must be whole, following from none.
 * `latest`: the tab's latest picture, `fresh` until it's encoded. `paid`:
 * when what has been sent fits the bitrate. `quiet`: the pieces sent ahead.
 * @typedef {{ track: MediaStreamTrack, encoder: VideoEncoder, bitrate: number, on: boolean, room: boolean, key: boolean,
 *   latest?: VideoFrame, fresh: boolean, stamp: number, paid: number, quiet: Set<number> }} Film
 */
/** @type {Map<number, Film>} */
const films = new Map();
/** The filming asked for of each tab, which takes a while to begin. @type {Map<number, number>} */
const asked = new Map();
const port = chrome.runtime.connect({ name: "capture" });

/** @param {ArrayBuffer} bytes */
const base64 = (bytes) => /** @type {any} */ (new Uint8Array(bytes)).toBase64();

/** The tab's latest picture sent, if it's wanted and there's room. A whole
 *  one goes even while none is wanted, to be decoded and not shown: it's
 *  large, and would hold up the first ones of a page that begins to move.
 *  @param {Film} film */
function encode(film) {
    const { latest, encoder, on } = film;
    if (!latest || !film.room || !(film.key || (on && film.fresh))) return;
    if (encoder.state !== "configured" || encoder.encodeQueueSize > 1 || film.paid - performance.now() > AHEAD_MS) return;
    // Its own time could repeat, and says nothing the other end needs.
    const frame = new VideoFrame(latest, { timestamp: ++film.stamp });
    if (!on) film.quiet.add(film.stamp);
    encoder.encode(frame, { keyFrame: film.key });
    frame.close();
    film.key = film.fresh = false;
}

/** @param {number} tab */
function stop(tab) {
    asked.delete(tab);
    const film = films.get(tab);
    if (!film) return;
    films.delete(tab);
    film.track.stop();
    film.latest?.close();
    if (film.encoder.state !== "closed") film.encoder.close();
}

/** @param {{ tab: number, run: number, stream: string, width: number, height: number, bitrate: number }} ask */
async function start({ tab, run, stream, width, height, bitrate }) {
    stop(tab);
    asked.set(tab, run);
    const media = await navigator.mediaDevices.getUserMedia(/** @type {any} */ ({
        video: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: stream, minWidth: width, maxWidth: width, minHeight: height, maxHeight: height, maxFrameRate: 60 } },
    }));
    const [track] = media.getVideoTracks();
    if (asked.get(tab) !== run) return track.stop();
    /** @type {Film} */
    let film;
    const failed = (/** @type {unknown} */ error) => {
        if (films.get(tab) !== film) return;
        stop(tab);
        port.postMessage({ type: "failed", tab, run, error: String(error) });
    };
    const encoder = new VideoEncoder({
        output(chunk) {
            const data = new ArrayBuffer(chunk.byteLength);
            chunk.copyTo(data);
            film.paid = Math.max(film.paid, performance.now()) + data.byteLength * 8000 / film.bitrate;
            const quiet = film.quiet.delete(chunk.timestamp);
            port.postMessage({ type: "chunk", tab, run, key: chunk.type === "key", stamp: chunk.timestamp, data: base64(data), ...(quiet && { quiet }) });
        },
        error: failed,
    });
    encoder.configure({ codec: CODEC, width, height, bitrate, framerate: 60, latencyMode: "realtime" });
    film = { track, encoder, bitrate, on: false, room: true, key: true, fresh: false, stamp: 0, paid: 0, quiet: new Set() };
    films.set(tab, film);
    encoder.addEventListener("dequeue", () => encode(film));
    port.postMessage({ type: "started", tab, run });
    const frames = new /** @type {any} */ (globalThis).MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
    for (;;) {
        const { value, done } = await frames.read();
        if (done) return failed("the tab's picture ended");
        if (films.get(tab) !== film) return void value.close();
        film.latest?.close();
        film.latest = value;
        film.fresh = true;
        encode(film);
    }
}

port.onMessage.addListener((message) => {
    const { type, tab } = message;
    if (type === "start") return void start(message).catch((error) => port.postMessage({ type: "failed", tab, run: message.run, error: String(error) }));
    if (type === "stop") return stop(tab);
    const film = films.get(tab);
    if (!film) return;
    if (type === "key") film.key = true;
    else if (type === "on") film.on = message.on;
    else film.room = message.on;
    encode(film);
});
