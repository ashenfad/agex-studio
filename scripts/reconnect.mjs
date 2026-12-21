// node scripts/reconnect.mjs — one real Studio and two Spokes, each
// with its own browser storage. Only the relay sees the lost receipt.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { createServer } from "vite";

const server = await createServer({ logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
const failure = Promise.withResolvers();
const timeout = setTimeout(() => failure.reject(new Error("reconnect check timed out")), 60_000);
let browser;
try {
    await server.listen();
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME });
    await Promise.race([exercise(origin), failure.promise]);
    console.log("Reconnect passed: one admission, one reply, one append, stale undo refused.");
} finally {
    clearTimeout(timeout);
    await browser?.close();
    await server.close();
}

async function exercise(origin) {
    async function context() {
        const ctx = await browser.newContext();
        ctx.on("weberror", (event) => failure.reject(event.error()));
        await ctx.route("**/*", (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) return route.abort();
            if (url.pathname === "/spoke") return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
            return route.continue();
        });
        return ctx;
    }

    const host = await (await context()).newPage();
    await host.goto(origin);
    await host.waitForFunction(() => window.__studio?.ready);
    const { hubId, name } = await host.evaluate(async () => {
        const { studio } = await import("/src/lib/studio.svelte.js");
        const { ReconnectHost } = await import("/src/lib/hub/host.js");
        const { script } = await import("/src/lib/scripted.js");
        window.__studio.configure({ accessMode: "scripted" });
        window.hub = new ReconnectHost(studio);
        window.links = new Map();
        // Stop at both model requests so we can observe the live tool
        // result on the other device before allowing the final answer.
        const write = Promise.withResolvers();
        const finish = Promise.withResolvers();
        script.push(write.promise, finish.promise);
        const step = { kind: "model", thinking: "", text: "", input_tokens: 0, tool_calls: [], fail: "" };
        window.writeFile = () => write.resolve({
            ...step, tool_calls: [{ name: "terminal", args: { command: "echo once >> /workspace/log.txt" } }],
        });
        window.finish = () => finish.resolve({ ...step, text: "Appended." });
        return { hubId: hub.hubId, name: studio.current.name };
    });

    // MessagePorts can't cross isolated contexts. Relay their messages
    // in order through Playwright without exposing a server to the network.
    function ordered(deliver) {
        let tail = Promise.resolve();
        return (frame) => {
            tail = tail.then(() => deliver(frame)).catch(failure.reject);
        };
    }
    let dropped;
    async function connect(ctx, id, cut = false) {
        const page = await ctx.newPage();
        await page.goto(origin + "/spoke");
        await page.exposeFunction("toHost", ordered((frame) =>
            host.evaluate(({ id, frame }) => window.links.get(id)?.port.postMessage(frame), { id, frame })));
        await host.exposeFunction(id, ordered(async (frame) => {
            if (cut && dropped) return;
            if (cut && frame.type === "reply" && frame.value?.type === "started") {
                dropped = frame.value;
                await host.evaluate((id) => {
                    const link = window.links.get(id);
                    link.dispose();
                    link.port.close();
                    window.links.delete(id);
                }, id);
                await page.evaluate(() => window.remote.disconnect());
                return;
            }
            await page.evaluate((frame) => window.link.postMessage(frame), frame);
        }));
        await host.evaluate((id) => {
            const { port1, port2 } = new MessageChannel();
            port2.onmessage = ({ data }) => window[id](data);
            window.links.set(id, { port: port2, dispose: window.hub.serve(port1) });
        }, id);
        await page.evaluate(async ({ hubId, name }) => {
            const { RemoteHub } = await import("/src/lib/hub/remote.js");
            const { Spoke } = await import("/src/lib/hub/spoke.svelte.js");
            const { port1, port2 } = new MessageChannel();
            window.link = port2;
            port2.onmessage = ({ data }) => window.toHost(data);
            window.remote = new RemoteHub();
            await remote.connect(port1, { hubId });
            await remote.openSession(name);
            window.view = new Spoke(remote, name);
            window.detach = view.watch();
            await view.refresh();
        }, { hubId, name });
        return page;
    }

    const phone = await context();
    const first = await connect(phone, "toFirst", true);
    const other = await connect(await context(), "toOther");
    const stale = await other.evaluate((name) => remote.head(name), name);
    const send = (page) => page.evaluate((name) => remote.send(name, "Append once", "phone-1"), name);
    assert.equal((await send(first)).type, "error");
    assert.ok(dropped?.runId);
    await first.close();
    await other.waitForFunction(() => view.busy && view.prompt === "Append once");
    await host.evaluate(() => window.writeFile());
    await other.waitForFunction(() => view.live.some((part) => part.kind === "tool" && part.result !== null && !part.isError));
    await host.evaluate(() => window.finish());
    await other.waitForFunction(() => !view.busy && view.runs.length > 0);

    const back = await connect(phone, "toReturning");
    assert.deepEqual(await send(back), dropped);
    for (const page of [other, back]) {
        const runs = await page.evaluate(async () => {
            const { lastWords } = await import("/src/lib/notify.js");
            return view.runs.map((run) => [run.runId, run.status, lastWords(run)]);
        });
        assert.deepEqual(runs, [[dropped.runId, "completed", "Appended."]]);
    }
    const observed = await back.evaluate(async (name) => ({
        files: await remote.files(name),
        text: new TextDecoder().decode(await remote.readFile(name, "log.txt")),
        approvals: await remote.approvals(name),
        schedules: (await remote.schedules(name)).schedules,
    }), name);
    assert.ok(observed.files.includes("log.txt"));
    assert.equal(observed.text, "once\n");
    assert.deepEqual(observed.approvals, []);
    assert.deepEqual(observed.schedules, []);
    const head = await back.evaluate((name) => remote.head(name), name);
    assert.notEqual(head, stale);
    await assert.rejects(back.evaluate(({ name, runId, stale }) =>
        remote.undo(name, runId, stale, "phone-2"), { name, runId: dropped.runId, stale }), /stale|changed|head|moved/i);
    assert.equal(await back.evaluate((name) => remote.head(name), name), head);
    await host.evaluate(() => window.__studio.wait());
    assert.equal(await host.evaluate(() => window.__studio.read("log.txt")), "once\n");
    assert.equal(await host.evaluate(async () => (await window.__studio.transcript()).length), 1);

    // The same ledger protects non-chat operations across connections.
    const fork = (page) => page.evaluate(({ name, head }) =>
        remote.fork(name, "Copy", head, "phone-3"), { name, head });
    const child = await fork(back);
    assert.equal(await fork(other), child);
    const copies = await other.evaluate(async () => (await remote.listSessions())
        .filter((row) => row.title === "Copy").map((row) => row.name));
    assert.deepEqual(copies, [child]);
}
