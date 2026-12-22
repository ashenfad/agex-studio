// The managed browser's only way out. Pages run their own scripts, on a
// machine whose loopback and network they must not reach: the Hub's own
// port, a router, another device. Chromium resolves nothing itself. This
// looks each host up and connects to the very address it checked, so a
// name can't pass the check and then lead somewhere else.
import { createServer } from "node:http";
import { connect } from "node:net";
import { publicAddresses } from "./sites.js";

const CONNECT_MS = 15_000;

/** @typedef {(host: string) => Promise<import("node:net").Socket>} Dial */

/** A connection to a public host, on port 443. @type {Dial} */
export async function dialPublic(host) {
    const addresses = (await publicAddresses(host)).map((address) => ({ address, family: 4 }));
    return connect({
        host, port: 443, autoSelectFamily: true,
        lookup: (_host, options, done) => options.all ? done(null, addresses) : done(null, addresses[0].address, 4),
    });
}

/** Tunnels to port 443 (HTTPS and secure WebSockets), and nothing else.
 *  `inside`: names that lead to the Hub itself, on port 80, each with what
 *  takes the connection.
 *  @param {Dial} [dial] @param {Record<string, (socket: import("node:stream").Duplex) => void>} [inside] */
export async function openProxy(dial = dialPublic, inside = {}) {
    /** @type {Set<import("node:stream").Duplex>} */
    const sockets = new Set();
    /** @template {import("node:stream").Duplex} S @param {S} socket */
    const keep = (socket) => {
        sockets.add(socket);
        socket.on("error", () => socket.destroy());
        socket.once("close", () => sockets.delete(socket));
        return socket;
    };
    // No answer at all: a page takes any for a server that's there.
    const server = createServer((request) => request.socket.destroy());
    server.on("connection", keep);
    server.on("connect", async (request, client, head) => {
        const refuse = () => client.destroy();
        const [, host, port] = /^([^:\s]+):(\d+)$/.exec(request.url) ?? [];
        if (port === "80" && Object.hasOwn(inside, host)) {
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            if (head.length) client.unshift(head);
            return inside[host](client);
        }
        if (port !== "443") return refuse();
        try {
            const site = keep(await dial(host.toLowerCase()));
            client.once("close", () => site.destroy());
            site.once("close", () => client.destroy());
            if (client.destroyed) return site.destroy();
            const slow = setTimeout(() => site.destroy(), CONNECT_MS);
            site.once("close", () => clearTimeout(slow));
            site.once("connect", () => {
                clearTimeout(slow);
                client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                site.write(head);
                site.pipe(client).pipe(site);
            });
        } catch {
            refuse();
        }
    });
    await /** @type {Promise<void>} */ (new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve)));
    server.unref();
    return {
        url: "http://127.0.0.1:" + /** @type {import("node:net").AddressInfo} */ (server.address()).port,
        close() {
            server.close();
            for (const socket of sockets) socket.destroy();
        },
    };
}
