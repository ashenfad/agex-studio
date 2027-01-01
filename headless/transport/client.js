import { RELOAD_CLOSE, RELOAD_PROTOCOL, bridge, checkToken } from "./bridge.js";

/** @typedef {{ ticket: string, release: () => void }} Reload */
/** @typedef {{ url: string, token: string, resume?: boolean, onReload?: (reload: Reload) => void }} Connection */

/** Connect the browser's RemoteHub to a local Hub. Keep the launch token
 *  in memory and out of the URL, logs and history.
 *  @param {Connection} server @returns {Promise<MessagePort>} */
export async function connectHub(server) {
    const { url, token, resume, onReload } = server;
    checkToken(token);
    if (typeof url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/hub$/.test(url)) {
        throw new Error("Invalid loopback Hub URL");
    }
    if (onReload || resume) {
        const port = await dial(server, true);
        if (port) return port;
        // Older Hubs reject the protocol during upgrade, before the token
        // is sent. Only the launch token works with those Hubs.
        if (resume) throw new Error("Loopback Hub connection failed");
    }
    const port = await dial(server, false);
    if (!port) throw new Error("Loopback Hub connection failed");
    return port;
}

/** Null only if the newer handshake never opened.
 *  @param {Connection} server @param {boolean} reload @returns {Promise<MessagePort | null>} */
function dial({ url, token, resume, onReload }, reload) {
    return new Promise((resolve, reject) => {
        const socket = reload ? new WebSocket(url, RELOAD_PROTOCOL) : new WebSocket(url);
        let opened = false;
        const deadline = setTimeout(failed, 10000);
        function cleanup() {
            clearTimeout(deadline);
            socket.removeEventListener("close", failed);
            socket.removeEventListener("error", failed);
        }
        function failed() {
            cleanup();
            socket.close();
            if (!opened && reload) return resolve(null);
            reject(new Error("Loopback Hub connection failed"));
        }
        socket.addEventListener("close", failed);
        socket.addEventListener("error", failed);
        socket.addEventListener("open", () => {
            opened = true;
            socket.send(resume ? "resume " + token : token);
        }, { once: true });
        socket.addEventListener("message", ({ data }) => {
            if (reload) {
                if (typeof data !== "string" || !/^connected [A-Za-z0-9_-]{43}$/.test(data)) return failed();
                onReload?.({ ticket: data.slice(10), release: () => socket.close(RELOAD_CLOSE) });
            } else if (data !== "connected") return failed();
            cleanup();
            const { port1, port2 } = new MessageChannel();
            bridge(socket, port1);
            resolve(port2);
        }, { once: true });
    });
}
