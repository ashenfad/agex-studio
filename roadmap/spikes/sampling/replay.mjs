// Drive the fixture through the Hub's test_app without a model or camera.
// Capture at known *scene* times so every selector can use the same input.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { serveApps } from "../../../headless/apps/apps-page.mjs";
import { createManagedBrowser } from "../../../headless/browser/index.js";
import { gridRenderer } from "../../../headless/chromium/images.js";
import { FrameBuffer, uniformFrames } from "../../../src/lib/frame-sampling.js";

const html = await readFile(new URL("./index.html", import.meta.url));
const ws = { files: { list: async () => ["index.html"], read: async () => html } };
const executablePath = process.env.CHROME || chromium.executablePath();
const hub = createManagedBrowser({
    executablePath,
    async serveApps(context) {
        await serveApps(context);
        // The test server's default renderer draws blank rectangles. Our
        // target is already a canvas. Keep the real screenshot encoder.
        await context.route("**/vendor/html-to-image.js", route => route.fulfill({
            contentType: "text/javascript", body: "export const toCanvas = canvas => canvas",
        }));
    },
});
const [tool] = hub.tools({ ws });
const history = new FrameBuffer({ capacity: 24, maxBytes: 2_000_000, durationMs: 10_000 });
const times = Array.from({ length: 81 }, (_, i) => i * 125);
try {
    for (let i = 0; i < times.length; i += 27) {
        const batch = times.slice(i, i + 27);
        const result = await tool.call({ actions: batch.flatMap(at => [
            { eval: `seek(${at})` }, { screenshot: "#stage" },
        ]) });
        assert.equal(result.isError, false, result.text);
        assert.equal(result.images.length, batch.length);
        for (const [j, image] of result.images.entries()) {
            assert.equal(image.format, "png");
            assert.ok(history.push(batch[j], image));
        }
    }
} finally {
    await hub.close();
}
const retained = history.read();
const selected = uniformFrames(retained, 6);
// Score only after selection. The workbench's timeline never reaches the
// buffer or the selector. A missed flash can disappear at either step.
const cues = [
    ["red pulse", 2625, 2875],
    ["bolt right and clear", 4750, 5750],
    ["bolt back at rest", 6125, 8500],
    ["green confirmation", 9250, 10001],
];
console.table(cues.map(([cue, start, end]) => {
    const hits = frames => frames.filter(f => f.at >= start && f.at < end).length;
    return { cue, captured: hits(times.map(at => ({ at }))), retained: hits(retained), selected: hits(selected) };
}));
assert.equal(selected.length, 6);
assert.equal(selected[0].at, 0);
assert.equal(selected.at(-1).at, 10000);
assert.notEqual(selected[0].data, selected.at(-1).data);
const browser = await chromium.launch({ executablePath, chromiumSandbox: true });
try {
    const tile = gridRenderer(async () => browser);
    const jpeg = await tile(selected.map(frame => ({ ...frame, label: frame.at + "ms" })), "jpeg");
    const path = process.argv[2] ?? "uniform.jpg";
    await writeFile(path, Buffer.from(jpeg, "base64"));
    console.log({ path, candidates: times.length, retained: history.size, bytes: history.bytes, selected: selected.map(f => f.at) });
} finally {
    await browser.close();
}
