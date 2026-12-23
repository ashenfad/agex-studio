import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { sizeOf } from "../../src/lib/image-fit.js";
import { createChromiumRunner } from "./index.js";
import { createPackages } from "./packages.js";
import { openPdf } from "./pdf.js";

function run(handle, code, runId = 1, receive = assert.fail) {
    return new Promise((resolve, reject) => {
        const stop = handle.addErrorListener(({ message }) => reject(new Error(message)));
        const remove = handle.addMessageListener((message) => {
            if (message.type === "done") {
                stop();
                remove();
                resolve(message);
            } else if (message.type === "call") {
                try {
                    const value = receive(message);
                    handle.postMessage({ type: "reply", runId, callId: message.callId, ok: true, value });
                } catch (error) {
                    reject(error);
                }
            }
        });
        handle.postMessage({
            type: "run", runId, code, modules: [], hostObjects: [], values: {}, env: {}, secrets: [],
            hasCache: false, hasResolver: false, routeFetch: false, ui: false,
        });
    });
}

test("real world Web Worker", { timeout: 30000 }, async (t) => {
    const asked = [];
    const site = {
        "https://esm.sh/sum": () => new Response(null, { status: 302, headers: { location: "/sum@1.0.0" } }),
        "https://esm.sh/sum@1.0.0": () => new Response('export * from "/sum@1.0.0/es.mjs"', { headers: { "content-type": "text/javascript" } }),
        "https://esm.sh/sum@1.0.0/es.mjs": () => new Response("export const sum = (a, b) => a + b", { headers: { "content-type": "text/javascript" } }),
        "https://esm.sh/away": () => new Response(null, { status: 302, headers: { location: "https://outside.invalid/x.js" } }),
    };
    const packages = createPackages({ fetch: async (url) => {
        asked.push(url);
        return site[url]?.() ?? new Response("missing", { status: 404 });
    } });
    const runner = createChromiumRunner({ executablePath: process.env.CHROME, packages });
    t.after(() => runner.close());
    const { factory, url, target } = runner.worker;
    const handle = await factory(url, target);
    await new Promise((resolve) => handle.addMessageListener(({ type }) => type === "ready" && resolve()));

    const result = await run(handle, `
        await fs.write("a", new Uint8Array([1, 2, 3]));
        return (await fs.read("a"))[2];
    `, 1, (message) => {
        assert.equal(message.target, "fs");
        if (message.method === "write") assert.deepEqual(message.args[1], new Uint8Array([1, 2, 3]));
        else return new Uint8Array([1, 2, 7]);
    });
    assert.equal(result.error, null);
    assert.equal(result.value, "7");

    const first = await run(handle, `
        await caches.open("prior-run");
        return [typeof process, typeof require, typeof fromWorker, typeof document].join(",");
    `, 2);
    assert.equal(first.error, null);
    assert.equal(first.value, "undefined,undefined,undefined,undefined");
    const second = await run(handle, `
        if (await caches.has("prior-run")) throw new Error("previous run retained");
        // This resource exists at the runner origin. Even that fetch is forbidden.
        return await fetch("/worker.js").then(() => "connected", () => "blocked");
    `, 3);
    assert.equal(second.error, null);
    assert.equal(second.value, "blocked");

    // npm packages load from esm.sh, once. Nothing else does, even by import.
    const load = (runId, from) => run(handle, `return await import("${from}").then((m) => m.sum(2, 3), () => "refused")`, runId);
    assert.equal((await load(10, "https://esm.sh/sum")).value, "5");
    assert.equal((await load(11, "https://esm.sh/sum")).value, "5");
    assert.deepEqual(asked, Object.keys(site).slice(0, 3));
    for (const [i, from] of ["https://esm.sh/away", "https://esm.sh/none", "https://outside.invalid/x.js", "http://esm.sh/sum", "https://esm.sh.outside.invalid/x.js"].entries()) {
        assert.equal((await load(12 + i, from)).value, "refused", from);
    }
    assert.ok(asked.every((url) => url.startsWith("https://esm.sh/")));
    const fetched = await run(handle, 'return await fetch("https://esm.sh/sum").then(() => "connected", () => "blocked")', 20);
    assert.equal(fetched.value, "blocked");

    // The sandbox sees no binding to invoke host methods except the
    // world's. Reject forged envelopes before the kernel receives them.
    await assert.rejects(run(handle, `
        self.postMessage({ type: "call", runId: 4, callId: 1,
            target: "host", subject: "browser", method: "read", args: [] });
    `, 4), /undeclared host capability/);

    const another = await factory(url, target);
    await assert.rejects(run(another, 'self.postMessage({type:"done",runId:17,value:null,error:null})', 5), /invalid Chromium worker message/);
    await assert.rejects(factory("https://example.org/other.js", target), /expected the world browser worker/);

    // Closing while busy must stop code and report one transport error.
    const busy = await factory(url, target);
    let started;
    const running = new Promise(resolve => { started = resolve; });
    const interrupted = assert.rejects(run(busy, 'await fs.read("started"); while (true) {}', 6, started), /Chromium worker stopped/);
    await running;
    await runner.close();
    await interrupted;
    busy.terminate();
    await assert.rejects(factory(url, target), /Chromium runner closed/);
});

// Stand-ins for pdf.js, whose own release comes from the CDN.
const pdfjs = `
export const GlobalWorkerOptions = {};
export const getDocument = ({ data }) => ({ promise: data[0] === 0x25 ? Promise.resolve({
    numPages: 2, destroy: async () => {},
    async getPage(n) {
        if (n === 2) await new Promise(() => {});
        const reached = await fetch("https://example.org/").then(() => "network", () => "sealed");
        return {
            getTextContent: async () => ({ items: [{ str: GlobalWorkerOptions.workerSrc + " " + reached, transform: [10, 0, 0, 10, 0, 0] }] }),
            getViewport: ({ scale }) => ({ width: 10 * scale, height: 20 * scale }),
            render: () => ({ promise: Promise.resolve() }),
        };
    },
}) : Promise.reject(new Error("Invalid PDF structure")) });`;

test("PDFs, speech and images, each in an offline browser of its own", { timeout: 60000 }, async (t) => {
    const packages = createPackages({ fetch: async () => new Response(pdfjs, { headers: { "content-type": "text/javascript" } }) });
    const runner = createChromiumRunner({ executablePath: process.env.CHROME, packages });
    t.after(() => runner.close());
    const pdf = await runner.openPdf(new Uint8Array([0x25, 0x50]));
    assert.equal(pdf.count, 2);
    assert.equal(await pdf.text(1), "/pdf.worker.mjs sealed");
    const { png, width, height } = await pdf.render(1, 2);
    assert.deepEqual([...png.slice(1, 4)], [0x50, 0x4e, 0x47]);
    assert.deepEqual([width, height], [20, 40]);
    await pdf.close();
    await assert.rejects(runner.openPdf(new Uint8Array([1])), { message: "Invalid PDF structure" });

    // Speech, in one too: null where Chromium can't encode it.
    const pcm = new Uint8Array(new Int16Array(24_000).buffer);
    assert.equal(Buffer.from(await runner.opus(pcm, 24_000, 1)).toString("latin1", 0, 4), "OggS");
    assert.equal(await runner.opus(pcm, 7, 1), null);

    const browser = await chromium.launch({ executablePath: process.env.CHROME, chromiumSandbox: true });
    t.after(() => browser.close());

    // A photo-like PNG no provider takes, over 5 MB of base64, and one too wide.
    const draw = async (width, height, noisy) => {
        const page = await browser.newPage();
        const data = await page.evaluate(([width, height, noisy]) => {
            const canvas = Object.assign(document.createElement("canvas"), { width, height });
            const g = canvas.getContext("2d");
            const image = g.createImageData(width, height);
            for (let i = 0; i < image.data.length; i++) image.data[i] = i % 4 === 3 ? 255 : noisy ? Math.random() * 256 : 90;
            g.putImageData(image, 0, 0);
            return canvas.toDataURL("image/png").split(",")[1];
        }, [width, height, noisy]);
        await page.close();
        return { data, mediaType: "image/png" };
    };
    const photo = await draw(1600, 1000, true);
    assert(photo.data.length > 5 * 1024 * 1024);
    const sent = await runner.fitImage(photo);
    assert.equal(sent.mediaType, "image/webp");
    assert(sent.data.length <= 4_000_000);
    assert.equal(await runner.fitImage(photo), sent);
    const kept = await runner.compactImage(photo);
    assert(kept.data.length < photo.data.length * 0.75);
    assert.deepEqual(sizeOf(kept.data), { width: 1600, height: 1000 });
    // A chat's, all in one page.
    await runner.shrinking(async ({ compact, thumbnail }) => {
        const small = await compact(photo);
        assert.deepEqual(small, kept);
        assert.equal(await compact(small), small);
        assert.deepEqual(sizeOf((await thumbnail(small)).data), { width: 480, height: 300 });
    });
    const wide = await draw(9000, 20, false);
    assert.equal(sizeOf((await runner.fitImage(wide)).data).width, 7680);
    const flat = await draw(200, 100, false);
    assert.equal(await runner.fitImage(flat), flat);
    assert.equal(await runner.compactImage(flat), flat);
    const broken = { data: "A".repeat(4_100_000), mediaType: "image/png" };
    assert.equal(await runner.fitImage(broken), broken);
    assert.equal(await runner.compactImage(broken), broken);

    const stuck = await openPdf(browser, packages, new Uint8Array([0x25]), 500);
    await assert.rejects(stuck.text(2), { message: "it took too long" });
    while (browser.contexts().length) await new Promise((resolve) => setTimeout(resolve, 20));

    const away = createChromiumRunner({ executablePath: process.env.CHROME, packages: createPackages({ fetch: async () => { throw new Error("offline"); } }) });
    t.after(() => away.close());
    await assert.rejects(away.openPdf(new Uint8Array([0x25])), /couldn't download pdf\.js/);
    await assert.rejects(away.bundle({ files: {}, entryPoint: "app/index.jsx" }), /couldn't download esbuild/);
});
