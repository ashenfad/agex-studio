// @vitest-environment node
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { afterEach, beforeEach, expect, it } from "vitest";
import WebSocket from "ws";
import { idOf } from "../../extension/build.mjs";
import { openLink } from "./own-browser.js";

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
