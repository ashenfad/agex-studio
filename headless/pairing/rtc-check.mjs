import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium } from "playwright";
import { createResponder } from "./rtc.mjs";

const executablePath = process.env.CHROME;
const modulePath = fileURLToPath(new URL("../../src/lib/hub/pairing/rtc.js", import.meta.url));

test("two independent Chromium peers, no GitHub or external ICE server", { timeout: 60000 }, async t => {
    const responder = await createResponder({ executablePath });
    t.after(() => responder.close());
    const browser = await chromium.launch({ executablePath, chromiumSandbox: true, env: {} });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("https://test.invalid/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html>" }));
    await page.route("https://test.invalid/rtc.js", route => route.fulfill({ contentType: "text/javascript", path: modulePath }));
    await page.goto("https://test.invalid/");

    const controller = new AbortController();
    const options = { stun: [], signal: controller.signal };
    const offer = await page.evaluate(async () => {
        const { offerPeer } = await import("/rtc.js");
        window.peer = await offerPeer({ stun: [], signal: new AbortController().signal });
        return window.peer.offer;
    });
    assert.match(offer, /^a=candidate:/m);
    await assert.rejects(responder.answerPeer(offer + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n", options));
    const peer = await responder.answerPeer(offer, options);
    assert.match(peer.answer, /^a=candidate:/m);
    const [link] = await Promise.all([
        peer.connect(),
        page.evaluate(async answer => { window.link = await window.peer.connect(answer); }, peer.answer),
    ]);

    const payload = randomBytes(16384);
    await link.send(payload);
    await page.evaluate(async () => window.link.send(await window.link.receive()));
    assert.deepEqual(Buffer.from(await link.receive()), payload);

    // Stall the reader across a full window, then drain in order.
    await page.evaluate(() => {
        window.sent = 0;
        window.writes = (async () => {
            for (let i = 0; i < 80; i++) {
                await window.link.send(new Uint8Array([i]));
                window.sent++;
            }
        })();
    });
    await page.waitForFunction(() => window.sent >= 32);
    assert.equal(await page.evaluate(() => window.sent), 32);
    for (let i = 0; i < 80; i++) assert.deepEqual(await link.receive(), new Uint8Array([i]));
    await page.evaluate(() => window.writes);

    const reader = assert.rejects(link.receive(), /receive failed/);
    controller.abort();
    await Promise.all([reader, link.closed, page.evaluate(() => window.link.closed)]);
    await assert.rejects(link.send(payload));
    await assert.rejects(responder.answerPeer(offer, options), { name: "AbortError" });
});
