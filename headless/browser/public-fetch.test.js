// @vitest-environment node
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "@agex-ts/world";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPublicFetch } from "./public-fetch.js";
import { publicAddresses } from "./sites.js";

const root = mkdtempSync(join(tmpdir(), "public-fetch-"));
const dialled = [];
let site, get;

beforeAll(async () => {
    const [key, cert] = [join(root, "key"), join(root, "cert")];
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.org",
        "-addext", "subjectAltName=DNS:example.org,DNS:api.example.org", "-keyout", key, "-out", cert], { stdio: "ignore" });
    site = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, response) => {
        const to = { "/away": "https://api.example.org/", "/home": "https://127.0.0.1/", "/router": "https://192.168.1.1/", "/plain": "http://example.org/", "/port": "https://example.org:8443/" }[request.url];
        if (to) return response.writeHead(302, { location: to }).end();
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ host: request.headers.host, method: request.method, cookie: request.headers.cookie ?? null, key: request.headers["x-key"] ?? null }));
    });
    await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
    get = createPublicFetch({
        ca: readFileSync(cert),
        // As dialPublic, for the names here.
        async dial(host) {
            if (!["example.org", "api.example.org"].includes(host)) await publicAddresses(host);
            dialled.push(host);
            return connect(site.address().port, "127.0.0.1");
        },
    });
});
afterAll(() => {
    site.closeAllConnections();
    site.close();
    rmSync(root, { recursive: true, force: true });
});

it("reaches a public HTTPS site, and follows it to another", async () => {
    const response = await get("https://example.org/a", { headers: new Headers({ "x-key": "k" }), method: "POST", body: "hi" });
    expect(await response.json()).toEqual({ host: "example.org", method: "POST", cookie: null, key: "k" });
    const moved = await get(new URL("https://example.org/away"));
    expect(moved.url).toBe("https://api.example.org/");
    expect((await get("https://example.org/away", { redirect: "manual" })).status).toBe(302);
});

it("reaches nothing else, asked for or redirected to", async () => {
    for (const url of ["http://example.org/", "https://example.org:8443/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://192.168.1.1/", "https://2130706433/",
        "https://example.org/home", "https://example.org/router", "https://example.org/plain", "https://example.org/port"]) {
        await expect(get(url), url).rejects.toThrow();
    }
    expect(new Set(dialled)).toEqual(new Set(["example.org", "api.example.org"]));
});

it("fails for `http` and `curl` as a network does, not as a browser", async () => {
    const secrets = /** @type {any} */ ({ now: () => ({ refersToBound: () => false, fill: (text) => text, scrub: (text) => text, names: () => [] }) });
    expect(await request({ url: "https://example.org/" }, secrets, { fetch: get })).toMatchObject({ status: 200 });
    await expect(request({ url: "https://192.168.1.1/" }, secrets, { fetch: get })).rejects.toThrow(/^Could not reach 192\.168\.1\.1/);
});
