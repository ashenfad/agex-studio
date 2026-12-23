import { cborCodec } from "@agex-ts/kvgit";
import { MAX_FRAME } from "../../../../headless/transport/bridge.js";
import { impatient } from "./rtc.js";

/**
 * @typedef {{
 *   send(data: Uint8Array): Promise<void>,
 *   receive(): Promise<Uint8Array>,
 *   closed: Promise<void>,
 *   close(): void,
 *   quiet?: () => boolean
 * }} Link
 */

// The ordered data channel carries one CBOR message at a time in each
// direction. Each packet starts with its frame's remaining byte count
// (including this packet's payload), a big-endian uint32.
const HEADER = 4;
const PAYLOAD = 16 * 1024 - HEADER;
const MAX_MESSAGES = 4096;

/**
 * Bind a single port after peer authentication. Both the Hub protocol
 * and the granted database exchange can use this transport. The caller
 * owns authorization and must supply the appropriate port for this link.
 * @param {Link} link
 * @param {MessagePort} port
 * @param {() => void} [dispose]
 */
export function bridgePeer(link, port, dispose) {
    let closed = false;
    let buffered = 0;
    /** @type {Uint8Array[]} */
    const queue = [];
    /** Stops waiting for the rest of a message. */
    let partial = () => {};

    function close() {
        if (closed) return;
        closed = true;
        partial();
        queue.length = 0;
        port.removeEventListener("close", close);
        port.onmessage = port.onmessageerror = null;
        // A close event isn't available in every browser. Notify both
        // protocols explicitly so outstanding requests always settle.
        port.postMessage({ type: "disconnect", closed: true });
        port.close();
        link.close();
        dispose?.();
    }

    async function drain() {
        while (queue.length) {
            const frame = queue[0];
            for (let offset = 0; offset < frame.length; offset += PAYLOAD) {
                if (closed) return;
                const remaining = frame.length - offset;
                const packet = new Uint8Array(HEADER + Math.min(PAYLOAD, remaining));
                new DataView(packet.buffer).setUint32(0, remaining);
                packet.set(frame.subarray(offset, offset + PAYLOAD), HEADER);
                await link.send(packet);
            }
            queue.shift();
            buffered -= frame.length;
        }
    }

    async function read() {
        /** @type {Uint8Array | undefined} */
        let frame;
        let offset = 0;
        while (!closed) {
            const packet = await link.receive();
            if (closed) return;
            partial();
            const remaining = new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(0);
            if (remaining < 1 || remaining > MAX_FRAME ||
                packet.length !== HEADER + Math.min(remaining, PAYLOAD)) return close();
            frame ??= new Uint8Array(remaining);
            if (remaining !== frame.length - offset) return close();
            frame.set(packet.subarray(HEADER), offset);
            offset += packet.length - HEADER;
            if (offset < frame.length) {
                partial = impatient(() => link.quiet?.() ?? false, close, 6);
                continue;
            }

            // Protocol envelopes are untagged CBOR maps (major type 5).
            // Some decoders also represent a bare break token as {}.
            if (frame[0] >> 5 !== 5) return close();
            port.postMessage(cborCodec.decode(frame));
            frame = undefined;
            offset = 0;
        }
    }

    port.addEventListener("close", close);
    port.onmessageerror = close;
    port.onmessage = ({ data }) => {
        if (closed || data?.type === "disconnect" || data?.closed === true) return close();
        try {
            // MessagePort has no backpressure. Bound both bytes and the
            // number of pending events, including the in-flight message.
            const frame = cborCodec.encode(data);
            if (frame.length > MAX_FRAME || buffered + frame.length > 2 * MAX_FRAME ||
                queue.length >= MAX_MESSAGES) return close();
            buffered += frame.length;
            if (queue.push(frame) === 1) drain().catch(close);
        } catch {
            close();
        }
    };
    link.closed.then(close, close);
    read().catch(close);
    return close;
}
