import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { RemoteHub } from "../src/lib/hub/remote.js";
import { bridge } from "./transport/bridge.js";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createRegistry } from "./providers/registry.mjs";
import { options } from "./cli.mjs";
import { openHubStore } from "./store.mjs";

const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));

test("init creates a private named Hub with one home session", async (t) => {
    const base = await mkdtemp(join(tmpdir(), "hub-cli-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    const directory = join(base, "demo");
    const init = () => promisify(execFile)(process.execPath, [cli, "init", "Demo", "--dir", directory]);
    const { stdout } = await init();
    assert.equal(JSON.parse(stdout).name, "Demo");
    await assert.rejects(init(), /EEXIST/);
    const status = () => promisify(execFile)(process.execPath, [cli, "chatgpt", "status", "--dir", directory]);
    assert.match((await status()).stdout, /Signed out/);
    await writeFile(join(directory, ".env"), "HUB_MODEL=chatgpt:test\nCHATGPT_ENABLED=true");
    const serve = promisify(execFile)(process.execPath, [cli, "serve", "--origin", "http://127.0.0.1:5173", "--dir", directory]);
    await assert.rejects(serve, error => error.code === 1 && /run chatgpt login/.test(error.stderr));
    const handle = await openHubStore(directory);
    try {
        assert.match((await status()).stdout, /enabled in .env.*\nSigned out/);
        for (const action of ["login", "logout"]) {
            await assert.rejects(promisify(execFile)(process.execPath, [cli, "chatgpt", action, "--dir", directory]), /already in use/);
        }
        assert.deepEqual(handle.identity, JSON.parse(stdout));
        assert.deepEqual(await handle.store.sessions(), ["home"]);
    } finally {
        handle.close();
    }
});

test("the owner must pick a trusted origin, a model or explicit scripted mode", () => {
    assert.throws(() => options(["serve"]));
    assert.throws(() => options(["serve", "--origin", "*"]));
    assert.throws(() => options(["serve", "--origin", "https://localhost/path"]));
    assert.throws(() => options(["serve", "--origin", "https://localhost", "--port", "99999"]));
    assert.throws(() => options(["serve", "--origin", "https://localhost", "--site", "*.example.org"]));
    const opts = options(["serve", "--origin", "https://localhost", "--scripted", "--site", "example.org"]);
    assert.equal(opts.scripted, true);
    assert.deepEqual(opts.allowedSites, ["example.org"]);
    assert.throws(() => createRegistry({}), /HUB_MODEL/);
    assert.throws(() => createRegistry({ HUB_MODEL: "demo" }), /OPENAI_API_KEY/);
    assert.throws(() => createRegistry({ HUB_MODEL: "demo", OPENAI_BASE_URL: "http://example.org" }), /HTTPS/);
    const legacy = createRegistry({ HUB_MODEL: "demo", OPENAI_BASE_URL: "http://127.0.0.1:8000/v1" });
    assert.equal(legacy.model(legacy.defaultModel, "home").modelId, "demo");
    assert.equal(opts.adBlocker, true);
    assert.equal(options(["serve", "--origin", "https://localhost", "--no-ad-blocker"]).adBlocker, false);
    assert.throws(() => options(["chatgpt", "login", "extra"]));
    assert.throws(() => options(["chatgpt", "unknown"]));
    assert.deepEqual(options(["chatgpt", "status", "--dir", "here"]), {
        command: "chatgpt", action: "status", directory: "here",
    });
});

test("the authenticated CLI runs a worker and delivers a scheduled reminder", {
    timeout: 60000,
}, async (t) => {
    const base = await mkdtemp(join(tmpdir(), "hub-demo-"));
    t.after(() => rm(base, { recursive: true, force: true }));
    const directory = join(base, "demo");
    await promisify(execFile)(process.execPath, [cli, "init", "Demo", "--dir", directory]);
    // Scripted demos must ignore even broken real-provider settings.
    await writeFile(join(directory, ".env"), "HUB_MODEL=openai:test\nOPENAI_BASE_URL=invalid\nCHATGPT_ENABLED=true");
    await writeFile(join(directory, "chatgpt.json"), "unreadable");
    const origin = "http://127.0.0.1:5173";
    const child = spawn(process.execPath, [
        cli, "serve", "--dir", directory, "--origin", origin, "--scripted",
    ], { stdio: ["ignore", "pipe", "inherit"] });
    const exit = once(child, "exit");
    const remote = new RemoteHub();
    let socket;
    try {
        const lines = createInterface({ input: child.stdout });
        const [line] = await Promise.race([once(lines, "line"), exit]);
        assert.equal(typeof line, "string", "CLI exited before it printed its connection details");
        const { url, token } = JSON.parse(line);
        socket = new WebSocket(url, { origin });
        await once(socket, "open");
        socket.send(token);
        const [reply] = await once(socket, "message");
        assert.equal(String(reply), "connected");
        const { port1, port2 } = new MessageChannel();
        bridge(socket, port1);
        await remote.connect(port2);
        assert.ok(!remote.capabilities.includes("models"));
        await remote.openSession("home");
        const done = [0, 1, 2].map(() => Promise.withResolvers());
        let finished = 0;
        remote.watch("home", update => {
            if (update.type === "ended") done[finished++]?.resolve(update.status);
        });
        assert.equal((await remote.send("home", "demo")).type, "started");
        assert.equal(await done[0].promise, "completed");
        const [run] = await remote.getRuns("home");
        assert.match(run.messages.at(-1).parts[0].text, /42/);
        assert.equal(new TextDecoder().decode(await remote.readFile("home", "hello.txt")), "hello from Chromium");

        assert.equal((await remote.send("home", "schedule demo")).type, "started");
        assert.equal(await done[1].promise, "completed");
        const [scheduled] = (await remote.schedules("home")).schedules;
        assert.match(scheduled.name, /^at-/);
        assert.equal(await done[2].promise, "completed");
        const history = await remote.getRuns("home");
        assert.equal(history.length, 3);
        assert.match(history[2].messages.at(-1).parts[0].text, /delivered your scheduled reminder/);
        assert.equal((await remote.schedules("home")).budget.left, 9);
    } finally {
        remote.disconnect();
        socket?.terminate();
        child.kill("SIGTERM");
        await exit;
    }
    assert.equal(child.exitCode, 0);
    (await openHubStore(directory)).close();
});
