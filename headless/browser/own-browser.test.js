// @vitest-environment node
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import WebSocket from "ws";
import { idOf } from "../../extension/build.mjs";
import { OwnBrowser, openLink } from "./own-browser.js";

const ours = "chrome-extension://" + idOf(readFileSync("extension/hub/key.pub", "utf8").trim());
let link, server, url;
beforeEach(async () => {
    link = openLink("the token");
    // As the proxy hands them over.
    server = createServer(link.accept);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${server.address().port}/`;
});
afterEach(() => { link.close(); server.close(); });

/** An end that answers each op with its name, once it has sent `token`. */
function dial(token, origin = ours) {
    const socket = new WebSocket(url, { origin });
    socket.on("open", () => socket.send(token));
    socket.on("message", (data) => { const { id, op } = JSON.parse(data); socket.send(JSON.stringify({ id, value: op })); });
    return { socket, closed: new Promise((resolve) => { socket.on("close", resolve); socket.on("error", () => {}); }) };
}

it("answers only our extension, with this start's token", async () => {
    await dial("the token", "https://example.org").closed;
    await dial("another").closed;
    await expect(link.ready(50)).rejects.toThrow("didn't connect");
    dial("the token");
    expect(await link.call("tabs")).toBe("tabs");
});

it("fails what was asked when the link drops, and goes on when it's back", async () => {
    const { socket } = dial("the token");
    await link.ready(2000);
    socket.removeAllListeners("message");
    const asked = link.call("read");
    setTimeout(() => socket.terminate(), 50);
    await expect(asked).rejects.toThrow("stopped answering");
    const next = link.call("read");
    dial("the token");
    expect(await next).toBe("read");
});

it.skipIf(!process.env.CHROME)("runs the extension as it is now, in a profile that has run others", { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "own-browser-"));
    const source = join(root, "extension");
    for (const part of ["src", "hub", "manifest.json"]) cpSync(join("extension", part), join(source, part), { recursive: true });
    const view = join(source, "hub/view.js");
    const code = readFileSync(view, "utf8");
    try {
        for (const says of ["first", "second", "second", "third", "first"]) {
            writeFileSync(view, code.replace("async viewTabs() {", `async viewTabs() { return "${says}";`));
            const browser = new OwnBrowser({ directory: root, executablePath: process.env.CHROME, source });
            try {
                expect(await browser.call("viewTabs")).toBe(says);
            } finally {
                await browser.close();
            }
        }
    } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
});
