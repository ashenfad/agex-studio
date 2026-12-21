import { describe, expect, it, vi } from "vitest";
import { createManagedBrowser } from "./index.js";
import { checkSite, documentFor } from "./sites.js";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";

vi.mock("node:dns/promises", () => ({
    resolve4: async (site) => site === "local.example.org" ? ["127.0.0.1"] : ["93.184.216.34"],
}));
vi.mock("node:https", () => ({
    get(url, options, receive) {
        expect(options.agent).toBe(false);
        options.lookup(url.hostname, {}, (_error, ip) => expect(ip).toBe("93.184.216.34"));
        const response = Readable.from([Buffer.from("<html><body>Site text<script>document.body.innerText='bad'</script></body></html>")]);
        const redirect = url.pathname === "/redirect";
        response.statusCode = redirect ? 302 : 200;
        response.headers = redirect ? { location: "https://other.test" } : { "content-type": "text/html" };
        receive(response);
        return new EventEmitter();
    },
}));

const grants = () => ["example.org"];
const signal = new AbortController().signal;

describe("anonymous HTTPS only", () => {
    it("requires permission for each host including redirects", async () => {
        checkSite(new URL("https://sub.example.org/"), grants());
        for (const url of ["http://example.org", "https://example.org:8888", "https://me@example.org",
            "https://notexample.org", "file:///tmp/x", "https://localhost/", "https://127.0.0.1"]) {
            expect(() => checkSite(new URL(url), [...grants(), "localhost", "127.0.0.1"])).toThrow();
        }
        await expect(documentFor(new URL("https://local.example.org"), grants, signal)).rejects.toThrow("public IPv4");
        await expect(documentFor(new URL("https://example.org/redirect"), grants, signal)).rejects.toThrow("granted");
        const first = await documentFor(new URL("https://example.org"), grants, signal);
        expect(first.contentType).toBe("text/html");
    });

    it("rejects unsupported actions and missing grants before browser startup", async () => {
        const hub = createManagedBrowser({ executablePath: "/absent" });
        const [test, browse] = hub.tools({});
        for (const [tool, args] of [
            [browse, { actions: [{ open: "https://example.org" }] }],
            [browse, { actions: [{ click: 1 }] }],
            [test, { live: true, actions: [{ read: "#status" }] }],
            [test, { actions: [{ eval: "1" }] }],
        ]) {
            const result = await tool.call(args);
            expect(result.isError).toBe(true);
            expect(result.text).toMatch(/unsupported|granted/);
        }
        await hub.close();
    });
});

it.runIf(process.env.CHROME)("renders a local app in a fresh offline context and reads only granted tabs", async () => {
    const files = {
        "index.html": '<div id="app"></div><button>add</button><script type="module" src="./main.js"></script>',
        "main.js": `const app = document.getElementById("app");
            let count = Number(localStorage.count || 0);
            const show = () => app.innerText = count + " @ " + innerWidth;
            show();
            document.querySelector("button").onclick = () => { localStorage.count = ++count; show(); };
            fetch("https://outside.invalid/deny").catch(() => app.dataset.offline = "yes");`,
    };
    const ws = { files: {
        list: async () => Object.keys(files),
        read: async (path) => Buffer.from(files[path.slice("/workspace/app/".length)]),
    } };
    let sites = grants();
    const hub = createManagedBrowser({ executablePath: process.env.CHROME });
    try {
        const [app, browser] = hub.tools({ ws, allowedSites: () => sites });
        const result = await app.call({ viewport: "mobile", actions: [
            { waitFor: "[data-offline=yes]" }, { click: "button" }, { reload: true },
            { read: "#app" }, { screenshot: true },
        ] });
        expect(result.isError, result.text).toBe(false);
        expect(result.text).toContain("1 @ 390");
        expect(result.images[0].data).toMatch(/^iVBOR/);
        expect((await app.call({ actions: [{ read: "#app" }] })).text).toContain("0 @ 800");
        const site = await browser.call({ actions: [{ open: "https://example.org" }, { read: true }, { screenshot: true }] });
        expect(site.isError, site.text).toBe(false);
        expect(site.text).toContain("Site text");
        const [, other] = hub.tools({ ws, allowedSites: grants });
        expect((await other.call({ tab: 1, actions: [{ read: true }] })).isError).toBe(true);
        sites = [];
        expect((await browser.call({ tab: 1, actions: [{ read: true }] })).isError).toBe(true);
    } finally {
        await hub.close();
    }
}, 30000);
