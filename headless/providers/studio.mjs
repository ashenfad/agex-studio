// After pnpm build. Exercise the real CLI, provider adapters and two
// independent browser profiles. Only loopback fixture servers are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

async function endpoint(t, path, chunks) {
    const calls = [];
    const server = createServer(async (req, res) => {
        if (req.url !== path) return res.writeHead(404).end();
        const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)));
        calls.push({ body, headers: req.headers });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        for (const chunk of chunks) {
            if (chunk.type) res.write("event: " + chunk.type + "\n");
            res.write("data: " + JSON.stringify(chunk) + "\n\n");
        }
        res.end(chunks[0].type ? "" : "data: [DONE]\n\n");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    return { url: "http://127.0.0.1:" + server.address().port, calls };
}

test("a second Studio sees a model switch and continues the same conversation", { timeout: 90000 }, async t => {
    const first = await endpoint(t, "/v1/chat/completions", [
        { choices: [{ index: 0, delta: { role: "assistant", content: "First answer" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
    const second = await endpoint(t, "/v1/messages", [
        { type: "message_start", message: { id: "msg_test", model: "custom", role: "assistant",
            type: "message", content: [], usage: { input_tokens: 12, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Second answer" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
    ]);

    const vite = await preview({ preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const root = await mkdtemp(join(tmpdir(), "provider-ui-"));
    const directory = join(root, "hub");
    const cli = (...args) => spawn(process.execPath, ["headless/cli.mjs", ...args, "--dir", directory],
        { stdio: ["ignore", "pipe", "inherit"] });
    let browser, hub, exit;
    try {
        assert.equal((await once(cli("init", "Demo"), "exit"))[0], 0);
        await writeFile(join(directory, ".env"), [
            "HUB_MODEL=compatible:local", "HUB_MODELS=meridian:example",
            "COMPATIBLE_BASE_URL=" + first.url + "/v1", "COMPATIBLE_API_KEY=test-first-key",
            "MERIDIAN_BASE_URL=" + second.url, "MERIDIAN_API_KEY=test-second-key",
        ].join("\n"));
        const start = async () => {
            hub = cli("serve", "--origin", origin);
            exit = once(hub, "exit");
            const lines = createInterface({ input: hub.stdout });
            const [line] = await Promise.race([once(lines, "line"), exit]);
            assert.equal(typeof line, "string", "CLI failed to start");
            return JSON.parse(line);
        };
        const settings = page => page.getByRole("dialog", { name: "Settings" });
        const connect = async (page, { url, token }) => {
            const form = page.locator("details", { has: page.getByLabel("Hub URL") });
            if (!await form.evaluate(element => element.open)) await form.locator("summary").click();
            await page.getByLabel("Hub URL").fill(url);
            await page.getByLabel("Token").fill(token);
            await page.getByRole("button", { name: "Connect", exact: true }).click();
        };
        // Settings opens at the model of the session shown.
        const usesModel = async (page, spec) => {
            await page.getByLabel("Message", { exact: true }).waitFor();
            await page.getByRole("button", { name: "Settings", exact: true }).click();
            await settings(page).getByText("This session uses " + spec + ".").waitFor();
        };
        const credentials = await start();
        browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROME });
        const received = [];
        const open = async width => {
            const page = await browser.newPage({ viewport: { width, height: 850 } });
            page.setDefaultTimeout(15000);
            page.on("websocket", ws => ws.on("framereceived", frame => received.push(String(frame.payload))));
            await page.route("https://**/*", route => route.abort());
            await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
            await connect(page, credentials);
            await page.locator("li", { hasText: "home" }).hover();
            await page.getByRole("button", { name: "Download home" }).click();
            await usesModel(page, "compatible:local");
            await page.keyboard.press("Escape");
            return page;
        };
        const turn = async (page, prompt, reply) => {
            await page.getByLabel("Message", { exact: true }).fill(prompt);
            await page.getByRole("button", { name: "Send", exact: true }).click();
            await page.getByText(reply, { exact: true }).waitFor();
            await page.getByRole("button", { name: "Send", exact: true }).waitFor();
        };

        const [desktop, phone] = await Promise.all([open(1150), open(390)]);
        const meter = page => page.getByRole("button", { name: /^Context: about [\d.]+k? tokens of 150k$/ });
        assert.equal(await meter(desktop).count(), 0);
        await turn(desktop, "Remember this", "First answer");
        await meter(desktop).click();
        await desktop.getByText("Past 150k, earlier turns fold into a summary on their own.").waitFor();
        assert.equal(await desktop.getByRole("button", { name: "Fold now" }).count(), 0);
        if (process.env.SHOT) await desktop.screenshot({ path: join(process.env.SHOT, "meter.png") });
        await meter(desktop).click();
        await usesModel(desktop, "compatible:local");
        const dialog = settings(desktop);
        await dialog.getByLabel("Provider").selectOption("meridian");
        assert.equal(await dialog.getByLabel("Model ID").inputValue(), "example");
        await dialog.getByLabel("Model ID").fill("custom");
        await dialog.getByRole("button", { name: "Save model" }).click();
        await dialog.getByText("This session uses meridian:custom.").waitFor();
        await desktop.keyboard.press("Escape");
        await usesModel(phone, "meridian:custom");
        await phone.keyboard.press("Escape");
        await turn(phone, "Continue", "Second answer");
        assert.equal(first.calls.length, 1);
        assert.equal(first.calls[0].body.model, "local");
        assert.equal(first.calls[0].headers.authorization, "Bearer test-first-key");
        assert.equal(second.calls.length, 1);
        const { body, headers } = second.calls[0];
        assert.equal(body.model, "custom");
        assert.equal(headers["x-api-key"], "test-second-key");
        assert.equal(headers.authorization, undefined);
        assert.match(JSON.stringify(body.messages), /Remember this.*First answer.*Continue/);
        // The cached transcript stays readable, but an offline Spoke
        // cannot change the selection. Restart the same Hub without Meridian.
        await desktop.getByText("Second answer", { exact: true }).waitFor();
        // A streaming answer appears before the replica finishes syncing.
        await desktop.getByRole("button", { name: "Send", exact: true }).waitFor();
        hub.kill("SIGTERM");
        assert.equal((await exit)[0], 0);
        await desktop.getByRole("button", { name: "Settings", exact: true }).click();
        await dialog.getByText("Reconnect to change it", { exact: false }).waitFor();
        assert.equal(await meter(desktop).count(), 0);
        await desktop.getByText("Second answer", { exact: true }).waitFor();
        await writeFile(join(directory, ".env"),
            "HUB_MODEL=compatible:local\nCOMPATIBLE_BASE_URL=" + first.url + "/v1");
        await dialog.getByRole("tab", { name: "Hub" }).click();
        await connect(desktop, await start());
        await dialog.getByText("Connected", { exact: true }).waitFor();
        await dialog.getByRole("tab", { name: "Model" }).click();
        await dialog.getByText("This session uses meridian:custom.").waitFor();
        await dialog.getByText("This model is unavailable. Choose a replacement to continue.").waitFor();
        await dialog.getByLabel("Provider").selectOption("compatible");
        await dialog.getByRole("button", { name: "Save model" }).click();
        await dialog.getByText("This session uses compatible:local.").waitFor();
        assert.equal(first.calls.length, 1);
        assert.doesNotMatch(received.join(""), /test-(first|second)-key/);
    } finally {
        await browser?.close();
        hub?.kill("SIGTERM");
        await exit;
        await vite.close();
        await rm(root, { recursive: true });
    }
});
