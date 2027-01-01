import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { MAX_FRAME, RELOAD_CLOSE, RELOAD_PROTOCOL, bridge, checkToken } from "./bridge.js";

const GRACE = 60_000;

/** One ticket per socket. Only a tab leaving for another page releases
 *  it. A normal disconnect (including Forget) invalidates it instead.
 *  @param {import("ws").WebSocketServer} sockets */
function reloadTickets(sockets) {
    /** @type {Map<string, Promise<number>>} */
    const issued = new Map();
    sockets.once("close", () => issued.clear());
    return {
        /** @param {import("ws").WebSocket} ws */
        issue(ws) {
            const ticket = randomBytes(32).toString("base64url");
            const released = Promise.withResolvers();
            issued.set(ticket, released.promise);
            ws.once("close", code => {
                if (code === RELOAD_CLOSE) {
                    released.resolve(Date.now() + GRACE);
                    setTimeout(() => issued.delete(ticket), GRACE).unref();
                } else {
                    issued.delete(ticket);
                    released.resolve(0);
                }
            });
            return ticket;
        },
        /** @param {string} ticket */
        async redeem(ticket) {
            const release = issued.get(ticket);
            if (!release) return false;
            // The new page can get here before the previous socket closes.
            // Never evict a live connection. Only one page can win.
            const until = await Promise.race([release, delay(1500, 0, { ref: false })]);
            return until > Date.now() && issued.delete(ticket);
        },
    };
}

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
    const tickets = reloadTickets(sockets);
    const server = createServer((_request, response) => {
        response.writeHead(404, { Connection: "close" }).end();
    });
    const host = "127.0.0.1";
    server.on("upgrade", (request, socket, head) => {
        const { headers } = request;
        const address = /** @type {import("node:net").AddressInfo | null} */ (server.address());
        const protocol = headers["sec-websocket-protocol"];
        if (!address || request.url !== "/hub" || headers.host !== host + ":" + address.port ||
            headers.origin !== origin || (protocol !== undefined && protocol !== RELOAD_PROTOCOL)) {
            return socket.destroy();
        }
        sockets.handleUpgrade(request, socket, head, (/** @type {any} `ws` comes without types */ ws) => {
            // The first frame is the token, never a URL or protocol header.
            // Do not decode CBOR or give the caller a port until it matches.
            const deadline = setTimeout(() => ws.terminate(), 5000);
            ws.once("close", () => clearTimeout(deadline));
            ws.on("error", () => ws.terminate());
            ws.once("message", async (/** @type {Buffer} */ bytes, /** @type {boolean} */ binary) => {
                clearTimeout(deadline);
                if (binary || bytes.length > 128) return ws.terminate();
                const reload = protocol === RELOAD_PROTOCOL;
                const resume = reload && bytes.toString().startsWith("resume ");
                if (resume) {
                    if (!await tickets.redeem(bytes.toString().slice(7))) return ws.terminate();
                    if (ws.readyState !== ws.OPEN) return;
                } else if (bytes.length !== secret.length || !timingSafeEqual(bytes, secret)) return ws.terminate();
                const { port1, port2 } = new MessageChannel();
                try {
                    const dispose = /** @type {(() => void) | undefined} */ (serve(port1));
                    bridge(ws, port2, dispose);
                    ws.send(reload ? "connected " + tickets.issue(ws) : "connected");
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
