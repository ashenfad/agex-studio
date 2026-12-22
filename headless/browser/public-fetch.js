// The network as the agent's `http` and `curl` reach it. They run in the
// Hub's own process, on a machine whose loopback and network they must not
// reach, so each connection, a redirect's too, is dialled as the managed
// browser's are: HTTPS on port 443, to the public address just checked.
import { Agent, buildConnector, fetch } from "undici";
import { dialPublic } from "./proxy.js";

const CONNECT_MS = 15_000;

/** `dial` and `ca` are for tests.
 *  @param {{ dial?: import("./proxy.js").Dial, ca?: Buffer }} [options]
 *  @returns {typeof globalThis.fetch} */
export function createPublicFetch({ dial = dialPublic, ca } = {}) {
    const secure = buildConnector({ timeout: CONNECT_MS, ca });
    /** @param {import("undici").buildConnector.Options} options
     *  @returns {Promise<import("node:net").Socket>} */
    async function connect(options) {
        if (options.protocol !== "https:" || (options.port && options.port !== "443")) throw new Error("only HTTPS on port 443 is reached from here");
        const socket = await dial(options.hostname);
        socket.setTimeout(CONNECT_MS, () => socket.destroy(new Error("no answer")));
        await /** @type {Promise<void>} */ (new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject).once("close", () => reject(new Error("closed")))));
        socket.setTimeout(0);
        return new Promise((resolve, reject) => secure({ ...options, httpSocket: socket }, (error, secured) => error ? reject(error) : resolve(secured)));
    }
    const dispatcher = new Agent({ connect: (options, done) => { connect(options).then((socket) => done(null, socket), (error) => done(error, null)); } });
    return /** @type {any} undici types its own Response */ (async (/** @type {any} */ url, /** @type {RequestInit | undefined} */ init) => {
        // What the world asks after a failure, to tell a browser's refusal
        // to share a response from a dead network. There's none here.
        if (init?.mode === "no-cors") throw new Error("not a browser");
        return fetch(url, /** @type {any} */ ({ ...init, dispatcher }));
    });
}
