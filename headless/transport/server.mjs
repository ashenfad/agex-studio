import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { MAX_FRAME, bridge, checkToken } from "./bridge.js";

/**
 * Loopback development server. The owner provides a freshly generated
 * secret and the exact origin of the trusted Studio UI. An approved
 * connection delivers one MessagePort to serve(), which may return
 * its connection cleanup. Closing the server leaves the Hub running.
 *
 * @param {{ serve: (port: MessagePort) => (() => void) | void, origin: string, token: string, port?: number }} options
 */
export async function listenHub({ serve, origin, token, port = 0 }) {
    checkToken(token);
    const allowed = new URL(origin);
    if (!["http:", "https:"].includes(allowed.protocol) || origin !== allowed.origin) {
        throw new Error("Expected an exact HTTP(S) Studio origin");
    }
    if (typeof serve !== "function") throw new TypeError("Expected a Hub port handler");
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError("Invalid port");

    const secret = Buffer.from(token);
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false });
    const server = createServer((_request, response) => {
        response.writeHead(404, { Connection: "close" }).end();
    });
    const host = "127.0.0.1";
    server.on("upgrade", (request, socket, head) => {
        const { headers } = request;
        const address = /** @type {import("node:net").AddressInfo | null} */ (server.address());
        if (!address || request.url !== "/hub" || headers.host !== host + ":" + address.port ||
            headers.origin !== origin || headers["sec-websocket-protocol"] !== undefined) {
            return socket.destroy();
        }
        sockets.handleUpgrade(request, socket, head, (/** @type {any} `ws` comes without types */ ws) => {
            // The first frame is the token, never a URL or protocol header.
            // Do not decode CBOR or give the caller a port until it matches.
            const deadline = setTimeout(() => ws.terminate(), 5000);
            ws.once("close", () => clearTimeout(deadline));
            ws.on("error", () => ws.terminate());
            ws.once("message", (/** @type {Buffer} */ bytes, /** @type {boolean} */ binary) => {
                clearTimeout(deadline);
                if (binary || bytes.length !== secret.length || !timingSafeEqual(bytes, secret)) {
                    return ws.terminate();
                }
                const { port1, port2 } = new MessageChannel();
                try {
                    const dispose = /** @type {(() => void) | undefined} */ (serve(port1));
                    bridge(ws, port2, dispose);
                    ws.send("connected");
                } catch {
                    port1.close();
                    port2.close();
                    ws.terminate();
                }
            });
        });
    });

    await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, resolve);
    }));
    /** @type {Promise<void> | undefined} */
    let closing;
    return {
        url: "ws://" + host + ":" + /** @type {import("node:net").AddressInfo} */ (server.address()).port + "/hub",
        close() {
            closing ??= new Promise((resolve) => {
                server.close();
                server.closeAllConnections();
                sockets.close(resolve);
                for (const socket of sockets.clients) socket.terminate();
            });
            return closing;
        },
    };
}
