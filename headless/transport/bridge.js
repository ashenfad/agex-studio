import { cborCodec } from "@agex-ts/kvgit";

// Development transport for one trusted, ordered port. Large transfers
// must be chunked by the application protocol. Never silently drop a
// frame or retry a mutation when a peer can't keep up.
export const MAX_FRAME = 16 * 1024 * 1024;
// Peers that can hand off a local connection on reload. The first
// message still carries the secret, never the WebSocket headers.
export const RELOAD_PROTOCOL = "studio-reload-v1";
export const RELOAD_CLOSE = 4001;

/** @param {unknown} token */
export function checkToken(token) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
        throw new Error("Expected a random loopback token (32–128 base64url characters)");
    }
}

/** Only bridge after authentication. Both ends use the browser socket API.
 * @param {Pick<WebSocket, "binaryType" | "bufferedAmount" | "send" | "close" | "addEventListener">} socket
 * @param {MessagePort} port @param {() => void} [dispose] */
export function bridge(socket, port, dispose) {
    socket.binaryType = "arraybuffer";
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        port.onmessage = port.onmessageerror = null;
        port.postMessage({ type: "disconnect" });
        port.close();
        socket.close();
        dispose?.();
    };
    port.addEventListener("close", close, { once: true });
    port.onmessageerror = close;
    port.onmessage = ({ data }) => {
        try {
            const frame = cborCodec.encode(data);
            if (frame.byteLength > MAX_FRAME || socket.bufferedAmount + frame.byteLength > 2 * MAX_FRAME) return close();
            socket.send(frame);
            if (data?.type === "disconnect") close();
        } catch {
            close();
        }
    };
    socket.addEventListener("error", close);
    socket.addEventListener("close", close);
    socket.addEventListener("message", ({ data }) => {
        if (closed) return;
        try {
            if (!(data instanceof ArrayBuffer) || data.byteLength > MAX_FRAME) return close();
            const message = cborCodec.decode(new Uint8Array(data));
            if (!message || typeof message !== "object" || Array.isArray(message)) return close();
            port.postMessage(message);
        } catch {
            close();
        }
    });
}
