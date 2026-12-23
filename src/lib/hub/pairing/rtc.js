// One negotiated channel, no media. Signaling carries the complete SDP
// (including candidates), never individual ICE events. Authentication
// belongs above this layer and must bind these exact offer/answer strings.
const PACKET = 16 * 1024;
const WINDOW = 32;
/** How long an open link may be silent. A phone's screen going off is a
 * silence, and the same link picks up again after it. */
const PATIENCE = 5 * 60_000;
/** For the rest of the routes, once one is known from outside, and for
 * any at all. Gathering ends only when every network of the device has
 * answered, and a phone often has one that never does. */
const SETTLE_MS = 500;
const ROUTE_MS = 3000;

/**
 * @typedef {{ stun: string[], signal: AbortSignal }} PeerOptions
 * @typedef {{ send(data: Uint8Array): Promise<void>, receive(): Promise<Uint8Array>,
 *   received(): Uint8Array[], close(): void, closed: Promise<void>,
 *   quiet(): boolean, turned(was: boolean): Promise<boolean>, heard(): Promise<void> }} Link
 */

/**
 * Give up on a peer that is there but gets nowhere. Counts only time it
 * was there, in steps, so neither its sleep nor this page's own uses it up.
 * @param {() => boolean} quiet @param {() => void} close @param {number} steps  of five seconds
 * @returns {() => void} stops it
 */
export function impatient(quiet, close, steps) {
    const timer = setInterval(() => {
        if (quiet() || --steps) return;
        clearInterval(timer);
        close();
    }, 5000);
    return () => clearInterval(timer);
}

/** @param {string} sdp */
function checkDataOnly(sdp) {
    if (typeof sdp !== "string" || sdp.length > 64 * 1024 || sdp.includes("\0")) throw new Error("Invalid SDP");
    const media = sdp.split(/[\r\n]/).filter(line => /^m=/i.test(line));
    if (media.length !== 1 || !/^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0])) {
        throw new Error("Expected a WebRTC data channel");
    }
}

/**
 * Acknowledge each packet on consumption. SCTP bufferedAmount alone
 * cannot bound a slow receiver's queue, especially across Playwright.
 * Use text for credit and binary for payload so every byte is usable.
 * @param {RTCDataChannel} channel
 * @param {() => void} close
 * @param {Promise<void>} closed
 * @param {() => boolean} quiet
 * @returns {Omit<Link, "quiet" | "turned">}
 */
function packets(channel, close, closed, quiet) {
    /** @type {Uint8Array[]} */
    const incoming = [];
    /** @type {PromiseWithResolvers<Uint8Array>[]} */
    const readers = [];
    /** @type {PromiseWithResolvers<void>[]} */
    const writers = [];
    let outstanding = 0;
    /** @type {PromiseWithResolvers<void>} */
    let next = Promise.withResolvers();

    closed.then(() => {
        incoming.length = 0;
        for (const pending of [...readers, ...writers]) pending.reject(new Error("WebRTC disconnected"));
        readers.length = writers.length = 0;
    });

    channel.onmessage = ({ data }) => {
        next.resolve();
        next = Promise.withResolvers();
        if (data === "ack" && outstanding > 0) {
            outstanding--;
            writers.shift()?.resolve();
        } else if (data instanceof ArrayBuffer && data.byteLength <= PACKET && incoming.length < WINDOW) {
            const packet = new Uint8Array(data);
            const reader = readers.shift();
            if (reader) reader.resolve(packet);
            else incoming.push(packet);
        } else {
            close();
        }
    };

    function check() {
        if (channel.readyState !== "open" || channel.bufferedAmount > 2 * WINDOW * PACKET) {
            throw new Error("WebRTC disconnected or overloaded");
        }
    }
    return {
        closed, close,
        /** The next thing the peer sends, if only word that it read something. */
        heard: () => next.promise,
        async send(data) {
            try {
                check();
                if (!(data instanceof Uint8Array) || data.byteLength > PACKET || writers.length >= WINDOW) {
                    throw new Error("WebRTC packet or queue too large");
                }
                if (outstanding >= WINDOW) {
                    /** @type {PromiseWithResolvers<void>} */
                    const credit = Promise.withResolvers();
                    writers.push(credit);
                    const stop = impatient(quiet, close, 5);
                    try {
                        await credit.promise;
                    } finally {
                        stop();
                    }
                    check();
                }
                channel.send(data.slice());
                outstanding++;
            } catch (error) {
                close();
                throw error;
            }
        },
        /** Those that have come already. */
        received() {
            const all = incoming.splice(0);
            if (channel.readyState === "open") for (const _ of all) channel.send("ack");
            return all;
        },
        async receive() {
            try {
                check();
                if (readers.length >= WINDOW) throw new Error("Too many WebRTC readers");
                let next = incoming.shift();
                if (!next) {
                    /** @type {PromiseWithResolvers<Uint8Array>} */
                    const pending = Promise.withResolvers();
                    readers.push(pending);
                    next = await pending.promise;
                    check();
                }
                channel.send("ack");
                return next;
            } catch (error) {
                close();
                throw error;
            }
        },
    };
}

/** @param {PeerOptions} options */
function peer({ stun, signal }) {
    signal.throwIfAborted();
    if (!stun.every(url => /^stun:/i.test(url))) throw new Error("Expected STUN URLs");
    const pc = new RTCPeerConnection({ iceServers: stun.map(url => ({ urls: url })) });
    const channel = pc.createDataChannel("studio", { negotiated: true, id: 0, ordered: true });
    channel.binaryType = "arraybuffer";
    /** @type {PromiseWithResolvers<void>} */
    const ended = Promise.withResolvers();
    /** @type {PromiseWithResolvers<void>} */
    const opened = Promise.withResolvers();
    /** @type {PromiseWithResolvers<void>} */
    const gathered = Promise.withResolvers();
    let done = false;
    let quiet = false;
    /** @type {PromiseWithResolvers<void>} */
    let turn = Promise.withResolvers();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let patience;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let settling;

    function close() {
        if (done) return;
        done = true;
        clearTimeout(patience);
        clearTimeout(settling);
        signal.removeEventListener("abort", close);
        ended.resolve();
        channel.close();
        pc.close();
    }
    signal.addEventListener("abort", close, { once: true });
    pc.onconnectionstatechange = () => {
        const state = pc.connectionState;
        if (state === "closed" || (state === "failed" && channel.readyState !== "open")) return close();
        // Even a failed one goes on answering the peer's checks, so it
        // comes back when the peer does.
        const silent = state === "disconnected" || state === "failed";
        if (silent === quiet) return;
        quiet = silent;
        clearTimeout(patience);
        if (quiet) patience = setTimeout(close, PATIENCE);
        turn.resolve();
        turn = Promise.withResolvers();
    };
    pc.ondatachannel = close;
    pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === "complete") gathered.resolve();
    };
    pc.onicecandidate = ({ candidate }) => {
        if (candidate?.type === "srflx") settling ??= setTimeout(gathered.resolve, SETTLE_MS);
    };
    channel.onopen = () => opened.resolve();
    channel.onerror = channel.onclose = close;
    /** @type {Link} */
    const link = {
        ...packets(channel, close, ended.promise, () => quiet),
        /** Whether nothing comes from the peer, for now. */
        quiet: () => quiet,
        /** Once that isn't as it `was`. */
        async turned(was) {
            while (quiet === was) await turn.promise;
            return quiet;
        },
    };

    /** @param {Promise<unknown>} event @param {number} ms */
    async function wait(event, ms) {
        /** @type {PromiseWithResolvers<void>} */
        const timeout = Promise.withResolvers();
        const timer = setTimeout(timeout.resolve, ms);
        try {
            await Promise.race([event, timeout.promise, ended.promise]);
            if (done) throw new Error("WebRTC disconnected");
        } finally {
            clearTimeout(timer);
        }
    }

    return {
        close,
        /** @param {string} [offer] */
        async describe(offer) {
            try {
                if (offer !== undefined) {
                    checkDataOnly(offer);
                    await pc.setRemoteDescription({ type: "offer", sdp: offer });
                }
                await pc.setLocalDescription();
                await wait(gathered.promise, ROUTE_MS);
                const sdp = pc.localDescription.sdp;
                if (!/^a=candidate:/m.test(sdp)) throw new Error("No WebRTC candidates available");
                return sdp;
            } catch (error) {
                close();
                throw error;
            }
        },
        /** @param {string} [answer] */
        async connect(answer) {
            try {
                if (answer !== undefined) {
                    checkDataOnly(answer);
                    await pc.setRemoteDescription({ type: "answer", sdp: answer });
                }
                await wait(opened.promise, 25000);
                if (channel.readyState !== "open") {
                    throw new Error("No direct WebRTC connection. Try another network.");
                }
                return link;
            } catch (error) {
                close();
                throw error;
            }
        },
    };
}

/** @param {PeerOptions} options */
export async function offerPeer(options) {
    const p = peer(options);
    return { offer: await p.describe(), connect: (/** @type {string} */ answer) => p.connect(answer), close: p.close };
}

/** @param {string} offer @param {PeerOptions} options */
export async function answerPeer(offer, options) {
    checkDataOnly(offer);
    const p = peer(options);
    return { answer: await p.describe(offer), connect: () => p.connect(), close: p.close };
}
