import { cborCodec } from "@agex-ts/kvgit";

/**
 * Ports of their own, over one connection. A transport ends a connection
 * whose message is too long or whose backlog is, so what each port sends
 * goes in parts, and only a few at a time until the other side has them.
 */

const PART = 256 * 1024;
/** What may be on its way before the other side says it has the first: this
 *  much, in this many parts. Small ones, such as a pointer's moves, are
 *  held back by neither: they'd queue here and be played late. */
const WINDOW = 4 * PART;
const PARTS = 64;
/** The most one message, or one port's backlog, may come to. */
const LIMIT = 256 * 1024 * 1024;

/** @typedef {{ type: "port", id: string, part?: Uint8Array, last?: boolean, ack?: true, closed?: true }} Envelope */
/** `going`: how long each part on its way is, `sent` in all.
 *  @typedef {{ inner: MessagePort, queue: { part: Uint8Array, last: boolean }[], queued: number, going: number[], sent: number, parts: Uint8Array[], received: number }} Channel */

/** @param {(message: Envelope) => void} send */
export function portChannels(send) {
    /** @type {Map<string, Channel>} */
    const live = new Map();

    /** @param {string} id */
    function drop(id) {
        const channel = live.get(id);
        if (!channel) return;
        live.delete(id);
        channel.inner.onmessage = null;
        // Not every browser tells a port that the other end closed. The
        // exchange reads one of these, and an app's calls the other.
        channel.inner.postMessage({ type: "disconnect", closed: true });
        channel.inner.close();
    }

    /** @param {string} id */
    function end(id) {
        if (!live.has(id)) return;
        drop(id);
        send({ type: "port", id, closed: true });
    }

    /** @param {string} id @param {Channel} channel */
    function drain(id, channel) {
        while (channel.sent < WINDOW && channel.going.length < PARTS) {
            const next = channel.queue.shift();
            if (!next) return;
            channel.going.push(next.part.length);
            channel.sent += next.part.length;
            channel.queued -= next.part.length;
            send({ type: "port", id, ...next });
        }
    }

    return {
        /** The end to hand on. @param {string} id @returns {MessagePort} */
        open(id) {
            if (live.has(id)) throw new Error("Port already open");
            const { port1: inner, port2 } = new MessageChannel();
            /** @type {Channel} */
            const channel = { inner, queue: [], queued: 0, going: [], sent: 0, parts: [], received: 0 };
            live.set(id, channel);
            inner.onmessage = ({ data }) => {
                if (data?.closed === true || data?.type === "disconnect") return end(id);
                try {
                    const bytes = cborCodec.encode(data);
                    channel.queued += bytes.length;
                    if (channel.queued > LIMIT) return end(id);
                    for (let at = 0; at < bytes.length; at += PART) {
                        // A copy: a view would send all it's a view of.
                        channel.queue.push({ part: bytes.slice(at, at + PART), last: at + PART >= bytes.length });
                    }
                } catch {
                    return end(id);
                }
                drain(id, channel);
            };
            inner.onmessageerror = () => end(id);
            inner.addEventListener("close", () => end(id), { once: true });
            return port2;
        },

        /** @param {Envelope} message */
        receive({ id, part, last, ack, closed }) {
            const channel = live.get(id);
            // One still on its way when this side closed.
            if (!channel) return;
            if (closed) return drop(id);
            if (ack) {
                channel.sent -= channel.going.shift() ?? 0;
                return drain(id, channel);
            }
            if (!(part instanceof Uint8Array) || typeof last !== "boolean") return end(id);
            channel.received += part.length;
            if (channel.received > LIMIT) return end(id);
            channel.parts.push(part);
            if (last) {
                const { parts } = channel;
                const bytes = new Uint8Array(channel.received);
                let at = 0;
                for (const piece of parts) {
                    bytes.set(piece, at);
                    at += piece.length;
                }
                channel.parts = [];
                channel.received = 0;
                try {
                    channel.inner.postMessage(cborCodec.decode(bytes));
                } catch {
                    return end(id);
                }
            }
            send({ type: "port", id, ack: true });
        },

        drop,
        close() {
            for (const id of [...live.keys()]) drop(id);
        },
    };
}
