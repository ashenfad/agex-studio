import { bridge, checkToken } from "./bridge.js";

/** Connect the browser's RemoteHub to a local development server.
 * Keep the secret in memory and out of the URL, logs and history.
 * @param {{ url: string, token: string }} server @returns {Promise<MessagePort>} */
export async function connectHub({ url, token }) {
    checkToken(token);
    if (typeof url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/hub$/.test(url)) {
        throw new Error("Invalid loopback Hub URL");
    }
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(url);
        const deadline = setTimeout(failed, 10000);
        function cleanup() {
            clearTimeout(deadline);
            socket.removeEventListener("close", failed);
            socket.removeEventListener("error", failed);
        }
        function failed() {
            cleanup();
            socket.close();
            reject(new Error("Loopback Hub connection failed"));
        }
        socket.addEventListener("close", failed);
        socket.addEventListener("error", failed);
        socket.addEventListener("open", () => socket.send(token), { once: true });
        socket.addEventListener("message", ({ data }) => {
            if (data !== "connected") return failed();
            cleanup();
            const { port1, port2 } = new MessageChannel();
            bridge(socket, port1);
            resolve(port2);
        }, { once: true });
    });
}
