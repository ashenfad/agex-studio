import { connect } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dialPublic, openProxy } from "./proxy.js";
import { checkSite, publicAddresses } from "./sites.js";

const names = { "example.org": ["93.184.216.34"], "inside.example.org": ["192.168.1.1"], "mixed.example.org": ["93.184.216.34", "127.0.0.1"], "metadata.example.org": ["169.254.169.254"] };
vi.mock("node:dns/promises", () => ({
    // Only the system's own lookup, which follows a change of network.
    lookup: async (host, options) => {
        expect(options).toEqual({ all: true, family: 4 });
        if (!Object.hasOwn(names, host)) throw new Error("ENOTFOUND");
        return names[host].map((address) => ({ address, family: 4 }));
    },
}));

describe("sites", () => {
    it("takes only granted HTTPS sites on the usual port", () => {
        checkSite(new URL("https://sub.example.org/"), ["example.org"]);
        for (const url of ["http://example.org", "https://example.org:8888", "https://me@example.org", "https://notexample.org",
            "file:///tmp/x", "https://localhost/", "https://127.0.0.1", "about:blank", "blob:https://example.org/1", "chrome://version"]) {
            expect(() => checkSite(new URL(url), ["example.org", "localhost", "127.0.0.1"]), url).toThrow();
        }
    });

    it("finds only public addresses", async () => {
        expect(await publicAddresses("example.org")).toEqual(["93.184.216.34"]);
        for (const host of ["inside.example.org", "mixed.example.org", "metadata.example.org", "localhost", "a.localhost",
            "127.0.0.1", "192.168.1.1", "[::1]", "2130706433", "0x7f.1"]) {
            await expect(publicAddresses(host), host).rejects.toThrow("public IPv4");
        }
    });
});

describe("the browser's proxy", () => {
    let proxy;
    afterEach(() => proxy?.close());

    /** The proxy's first line back, or nothing when it hangs up. */
    const ask = (request) => new Promise((resolve, reject) => {
        const socket = connect(Number(new URL(proxy.url).port), "127.0.0.1", () => socket.write(request + "\r\nHost: x\r\n\r\n"));
        socket.once("data", (data) => { resolve(String(data).split("\r\n")[0]); socket.destroy(); }).once("error", reject).once("close", () => resolve("refused"));
    });

    it("tunnels to public hosts on 443 and nothing else", async () => {
        const dialed = [];
        proxy = await openProxy(async (host) => {
            dialed.push(host);
            // Stands in for a site. Everything else meets the real rule.
            return host === "example.org" ? connect(Number(new URL(proxy.url).port), "127.0.0.1") : dialPublic(host);
        });
        expect(await ask("CONNECT example.org:443 HTTP/1.1")).toContain("200");
        for (const target of ["inside.example.org:443", "mixed.example.org:443", "127.0.0.1:443", "localhost:443", "[::1]:443", "unknown.example.org:443"]) {
            expect(await ask(`CONNECT ${target} HTTP/1.1`), target).toBe("refused");
        }
        dialed.length = 0;
        for (const request of ["CONNECT example.org:80", "CONNECT example.org:22", "CONNECT example.org", "GET http://example.org/", "GET http://127.0.0.1/", "GET /"]) {
            expect(await ask(request + " HTTP/1.1"), request).toBe("refused");
        }
        expect(dialed).toEqual([]);
    });
});
