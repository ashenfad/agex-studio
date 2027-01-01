// Exercise the real CLI, provider adapters and two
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
import { withStudio, shot as capture } from "../check/studio.mjs";
import { createRegistry } from "./registry.mjs";

async function endpoint(t, path, models, chunks) {
    const calls = [], named = [];
    const server = createServer(async (req, res) => {
        if (req.url.startsWith("/v1/models")) return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ data: models }));
        if (req.url !== path) return res.writeHead(404).end();
        const body = JSON.parse(Buffer.concat(await Array.fromAsync(req)));
        // What names the session, beside its turn.
        if (!body.stream) {
            named.push(body);
            return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
                id: "name", object: "chat.completion", created: 0, model: body.model,
                choices: [{ index: 0, message: { role: "assistant", content: "Things to remember" }, finish_reason: "stop" }],
            }));
        }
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
    return { url: "http://127.0.0.1:" + server.address().port, calls, named };
}

test("a second Studio sees a model switch and continues the same conversation", { timeout: 90000 }, async t => {
    const first = await endpoint(t, "/v1/chat/completions", [{ id: "local" }, { id: "bigger", max_model_len: 32000 }, { id: "nomic-embed" }], [
        { choices: [{ index: 0, delta: { role: "assistant", content: "First answer" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    ]);
    const second = await endpoint(t, "/v1/messages", [{ id: "claude-one", display_name: "Claude One", max_input_tokens: 1000000 }], [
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
        // The composer names the session's model, and opens the choice of another.
        const modelOf = (page, name) => page.getByRole("button", { name: "Model: " + name + " via" });
        const picker = page => page.getByRole("dialog", { name: /^(Choose a model|Auto-fold)$/ });
        const search = page => picker(page).getByRole("combobox", { name: "Search models" });
        const option = (page, name) => picker(page).getByRole("option", { name });
        const shot = async (page, name) => { if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, name + ".png") }); };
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
            await modelOf(page, "local").waitFor();
            return page;
        };
        const turn = async (page, prompt, reply) => {
            await page.getByLabel("Message", { exact: true }).fill(prompt);
            await page.getByRole("button", { name: "Send", exact: true }).click();
            await page.getByText(reply, { exact: true }).waitFor();
            await page.getByRole("button", { name: "Send", exact: true }).waitFor();
        };

        const [desktop, phone] = await Promise.all([open(1400), open(390)]);
        // Setup is discoverable even when the provider isn't offered.
        await desktop.getByRole("button", { name: "Settings", exact: true }).click();
        await settings(desktop).getByText("Auto-fold · 150k").waitFor();
        const setup = settings(desktop).getByRole("region", { name: "ChatGPT on the Hub" });
        await setup.getByText("Disabled on this Hub").waitFor();
        await setup.getByText("Set up ChatGPT on the Hub computer").click();
        await setup.getByText("node headless/cli.mjs chatgpt login").waitFor();
        await shot(desktop, "hub-plan-setup");
        await desktop.keyboard.press("Escape");
        const meter = page => page.getByRole("button", { name: /^Context: [\d.]+k? of 150k tokens$/ });
        assert.equal(await meter(desktop).count(), 0);
        await turn(desktop, "Remember this", "First answer");
        // Its model names the session too.
        await desktop.locator("nav li.current", { hasText: "Things to remember" }).waitFor();
        await meter(desktop).click();
        const foldNow = page => page.getByRole("button", { name: "Fold now" });
        assert.equal(await foldNow(desktop).isEnabled(), true);
        await shot(desktop, "meter");
        await desktop.getByRole("button", { name: "Configure auto-fold" }).click();
        const save = page => picker(page).getByRole("button", { name: "Save for this session" });
        const threshold = page => picker(page).getByRole("button", { name: /^Auto-fold/ });
        const follow = picker(desktop).getByRole("radio", { name: /Follow Hub default/ });
        assert.equal(await follow.isChecked(), true);
        await follow.press("ArrowRight");
        assert.equal(await picker(desktop).getByRole("radio", { name: "50k", exact: true }).isChecked(), true);
        await picker(desktop).getByRole("radio", { name: "Custom" }).check();
        const custom = picker(desktop).getByLabel("Custom threshold in tokens");
        await custom.fill("9999");
        assert.equal(await save(desktop).isDisabled(), true);
        await custom.fill("64000");
        await shot(desktop, "auto-fold-desktop");
        await save(desktop).click();
        await threshold(desktop).filter({ hasText: "64k" }).waitFor();
        await desktop.keyboard.press("Escape");
        await foldNow(desktop).waitFor({ state: "detached" });
        await modelOf(phone, "local").click();
        await threshold(phone).filter({ hasText: "64k" }).click();
        assert.equal(await picker(phone).getByLabel("Custom threshold in tokens").inputValue(), "64000");
        await picker(phone).getByRole("radio", { name: /Follow Hub default/ }).check();
        await shot(phone, "auto-fold-phone");
        await save(phone).click();
        await threshold(phone).filter({ hasText: "Default · 150k" }).waitFor();
        await phone.keyboard.press("Escape");
        await meter(phone).click();
        await foldNow(phone).waitFor();
        await shot(phone, "meter-phone");
        await phone.keyboard.press("Escape");
        // Each provider's own list, after what the Hub's owner suggests.
        await modelOf(desktop, "local").click();
        await option(desktop, /Claude One/).getByText("1M").waitFor();
        assert.deepEqual(await picker(desktop).getByRole("listbox").getByRole("option").evaluateAll(rows => rows.map(row => row.querySelector(".name").textContent)),
            ["local", "bigger", "example", "Claude One"]);
        assert.equal(await option(desktop, "local").getAttribute("aria-selected"), "true");
        await shot(desktop, "models");
        const filter = page => picker(page).getByRole("combobox", { name: "Filter by provider" });
        assert.equal(await filter(desktop).inputValue(), "");
        await filter(desktop).selectOption({ label: "Meridian" });
        await search(desktop).fill("big");
        assert.equal(await option(desktop, /^bigger/).count(), 0);
        await threshold(desktop).click();
        await picker(desktop).getByRole("button", { name: "Back to models" }).click();
        assert.equal(await filter(desktop).inputValue(), "meridian");
        await filter(desktop).selectOption({ label: "OpenAI-compatible" });
        assert.equal(await search(desktop).inputValue(), "big");
        await option(desktop, /^bigger/).waitFor();
        await filter(desktop).selectOption("");
        await search(desktop).focus();
        await option(desktop, /^bigger/).waitFor();
        assert.equal(await option(desktop, /Claude/).count(), 0);
        // One that isn't listed, from the keyboard.
        await search(desktop).fill("meridian:custom");
        await option(desktop, "Use “custom” on Meridian").waitFor();
        await shot(desktop, "models-typed");
        await desktop.keyboard.press("Enter");
        await modelOf(desktop, "custom").waitFor();
        await picker(desktop).waitFor({ state: "detached" });
        // A phone keeps the full accessible name even with only an icon.
        assert.equal(await modelOf(desktop, "custom").getByText("Meridian").isVisible(), true);
        const phoneModel = phone.getByRole("button", { name: "Model: local via OpenAI-compatible", exact: true });
        assert.equal(await phoneModel.locator(".chip").isVisible(), true);
        assert.equal(await phoneModel.locator("span:visible").count(), 0);
        await modelOf(phone, "local").click();
        await modelOf(phone, "custom").waitFor();
        assert.equal(await search(phone).evaluate(input => input === document.activeElement), false);
        await filter(phone).selectOption({ label: "Meridian" });
        await option(phone, /Claude One/).waitFor();
        await shot(phone, "models-phone");
        await phone.keyboard.press("Escape");
        await picker(phone).waitFor({ state: "detached" });
        await turn(phone, "Continue", "Second answer");
        assert.equal(first.calls.length, 1);
        assert.deepEqual([first.named.length, second.named.length], [1, 0]);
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
        await desktop.getByRole("main").getByText("Offline", { exact: true }).waitFor();
        assert.ok(await modelOf(desktop, "custom").isDisabled());
        const dialog = settings(desktop);
        await desktop.getByRole("button", { name: "Settings", exact: true }).click();
        assert.equal(await meter(desktop).count(), 0);
        await desktop.getByText("Second answer", { exact: true }).waitFor();
        await writeFile(join(directory, ".env"),
            "HUB_MODEL=compatible:local\nCHATGPT_ENABLED=true\nCOMPATIBLE_BASE_URL=" + first.url + "/v1");
        await connect(desktop, await start());
        await dialog.getByText("Connected", { exact: true }).waitFor();
        await setup.getByText("Sign-in required").waitFor();
        await setup.getByText("node headless/cli.mjs chatgpt login").waitFor();
        await desktop.keyboard.press("Escape");
        await desktop.getByRole("button", { name: "Choose", exact: true }).click();
        await picker(desktop).getByText("meridian:custom is unavailable. Choose another to continue.").waitFor();
        await shot(desktop, "models-missing");
        await picker(desktop).getByRole("button", { name: "Use default" }).click();
        await modelOf(desktop, "local").waitFor();
        await desktop.getByRole("button", { name: "Choose", exact: true }).waitFor({ state: "detached" });
        assert.equal(first.calls.length, 1);

        // Folded on request by the model chosen now, and marked in the chat.
        await meter(desktop).click();
        await foldNow(desktop).click();
        await desktop.getByText("The conversation up to here is folded into a summary for the model").waitFor();
        assert.equal(first.calls.length, 2);
        await meter(desktop).click();
        assert.equal(await foldNow(desktop).isDisabled(), true);
        await shot(desktop, "folded");
        assert.doesNotMatch(received.join(""), /test-(first|second)-key/);
    } finally {
        await browser?.close();
        hub?.kill("SIGTERM");
        await exit;
        await vite.close();
        await rm(root, { recursive: true });
    }
});

test("refreshes the Hub's plan picker on a phone without replacing a stale selection", { timeout: 45000 }, async () => {
    let catalog = [{ id: "new", name: "New model" }];
    const registry = createRegistry({ CHATGPT_ENABLED: "true", HUB_MODEL: "chatgpt:old", HUB_MODELS: "chatgpt:custom" }, {
        plan: {
            models: ["old"], model() { throw new Error("unexpected inference"); },
            async list() {
                if (!catalog) throw new Error("private details");
                return catalog;
            },
        },
    });
    await withStudio({
        hub: { registry }, seed: async store => (await store.open("home")).close(),
    }, async ({ newPage, open }) => {
        const page = await newPage({ viewport: { width: 390, height: 850 } });
        const button = name => page.getByRole("button", { name, exact: true });
        await open(page);
        await page.locator("li", { hasText: "home" }).hover();
        await button("Download home").click();
        await button("Model: old via ChatGPT plan").click();
        await page.getByRole("option", { name: /New model/ }).waitFor();
        assert.match(await page.getByRole("option").first().innerText(), /custom/);
        assert.equal(await page.getByRole("option", { name: /old/ }).count(), 0);
        await page.getByText(/old is no longer listed/).waitFor();
        await page.keyboard.press("Escape");
        await button("Settings").click();
        const setup = page.getByRole("region", { name: "ChatGPT on the Hub" });
        await setup.getByText("Signed in on the Hub").waitFor();
        catalog = null;
        await button("Refresh models").click();
        await setup.getByText(/Keeping the last list/).waitFor();
        assert.doesNotMatch(await setup.innerText(), /private details/);
        catalog = [{ id: "next", name: "Next model" }];
        await button("Refresh models").click();
        await setup.getByText(/Model list refreshed/).waitFor();
        await page.keyboard.press("Escape");
        await button("Model: old via ChatGPT plan").click();
        await page.getByRole("option", { name: /Next model/ }).waitFor();
        assert.match(await page.getByRole("option").first().innerText(), /custom/);
        assert.equal(await page.getByRole("option", { name: /New model/ }).count(), 0);
        await capture(page, "plan-models");
    });
});

test("local choices survive reload, a changed default and switching sessions", { timeout: 45000 }, async () => {
    const registry = createRegistry({ HUB_MODEL: "compatible:test", COMPATIBLE_BASE_URL: "http://localhost:1/v1" });
    await withStudio({ hub: { registry } }, async ({ newPage, origin }) => {
        const page = await newPage();
        const button = name => page.getByRole("button", { name, exact: true });
        const model = id => button("Model: " + id + " via My endpoint");
        const picker = page.getByRole("dialog", { name: /^(Choose a model|Auto-fold)$/ });
        const settings = "agex-studio-settings";
        await page.addInitScript(key => {
            if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
                accessMode: "custom", wire: "openai", baseUrl: location.origin + "/fixture/v1", endpointModel: "one",
            }));
        }, settings);
        const requests = [];
        await page.route("**/fixture/v1/chat/completions", route => {
            const { model, stream } = route.request().postDataJSON();
            if (!stream) return route.fulfill({ json: { choices: [{ message: { role: "assistant", content: "Local test" }, finish_reason: "stop" }] } });
            requests.push(model);
            const delta = { role: "assistant", content: "Reply from " + model };
            const events = [{ delta, finish_reason: null }, { delta: {}, finish_reason: "stop" }];
            return route.fulfill({
                contentType: "text/event-stream",
                body: events.map(event => "data: " + JSON.stringify({ choices: [{ index: 0, ...event }] }) + "\n\n").join("") + "data: [DONE]\n\n",
            });
        });
        const turn = async id => {
            await page.getByLabel("Message", { exact: true }).fill("Check this session");
            await button("Send").click();
            await page.getByText("Reply from " + id, { exact: true }).waitFor();
            await button("Send").waitFor();
        };
        await page.route("**/fixture/v1/models", route => route.fulfill({ json: { data: [{ id: "one", context_length: 32000 }, { id: "two" }] } }));
        await page.goto(origin, { waitUntil: "domcontentloaded" });
        await model("one").click();
        await picker.getByText("Following default").waitFor();
        await picker.getByRole("button", { name: /Auto-fold.*24k/ }).click();
        await picker.getByText(/Limited to 75%/).waitFor();
        await picker.getByRole("radio", { name: "Never" }).check();
        await picker.getByRole("button", { name: "Save for this session" }).click();
        await picker.getByRole("button", { name: /Auto-fold.*Never/ }).waitFor();
        assert.equal(await picker.getByRole("combobox", { name: "Filter by provider" }).count(), 0);
        await picker.getByRole("option", { name: "one" }).click();
        await picker.waitFor({ state: "detached" });
        const setDefault = id => page.evaluate(({ key, id }) => {
            localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), endpointModel: id }));
        }, { key: settings, id });
        await setDefault("two");
        await page.reload({ waitUntil: "domcontentloaded" });
        await model("one").waitFor();
        await turn("one");
        await model("one").click();
        await picker.getByText("My endpoint · two").waitFor();
        await picker.getByRole("button", { name: /Auto-fold.*Never/ }).waitFor();
        await button("Use default").click();
        await model("two").waitFor();
        await turn("two");
        assert.deepEqual(requests, ["one", "two"]);
        await model("two").click();
        await picker.getByRole("option", { name: "one" }).click();
        await model("one").waitFor();
        await button("+ New session").click();
        await model("two").waitFor();
        assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).endpointModel, settings), "two");
    });
});

test("identical IDs on the plan and API stay distinct in search, filtering and the composer", { timeout: 45000 }, async () => {
    const registry = createRegistry({
        CHATGPT_ENABLED: "true", HUB_MODEL: "chatgpt:gpt-5.4", OPENAI_API_KEY: "fixture",
    }, {
        fetch: async () => Response.json({ data: ["gpt-5.4", "gpt-5.4-mini", "gpt-5.4-nano"].map(id => ({ id })) }),
        plan: {
            models: [], model() { throw new Error("unexpected inference"); },
            list: async () => ["gpt-5.4", "gpt-5.4-mini"].map(id => ({ id, name: id })),
        },
    });
    await withStudio({ hub: { registry }, seed: async store => (await store.open("home")).close() }, async ({ newPage, open }) => {
        const page = await newPage({ viewport: { width: 390, height: 850 } });
        const button = name => page.getByRole("button", { name, exact: true });
        await open(page);
        await page.locator("li", { hasText: "home" }).hover();
        await button("Download home").click();
        const plan = button("Model: gpt-5.4 via ChatGPT plan");
        await plan.click();
        await button("All models from OpenAI API").waitFor();
        const picker = page.getByRole("dialog", { name: /^(Choose a model|Auto-fold)$/ });
        await picker.getByRole("group", { name: "ChatGPT plan" }).getByRole("option", { selected: true }).waitFor();
        await capture(page, "sources-phone");
        await button("All models from OpenAI API").click();
        await picker.getByText("gpt-5.4-nano", { exact: true }).waitFor();
        const search = picker.getByRole("combobox", { name: "Search models" });
        await search.fill("gpt-5.4");
        const filter = picker.getByRole("combobox", { name: "Filter by provider" });
        assert.equal(await filter.inputValue(), "openai");
        await filter.selectOption("");
        assert.equal(await picker.getByText("gpt-5.4", { exact: true }).count(), 2);
        await picker.getByRole("group", { name: /OpenAI API/ }).getByText("gpt-5.4", { exact: true }).click();
        const api = button("Model: gpt-5.4 via OpenAI API");
        await api.waitFor();
        await capture(page, "composer-phone");
        await page.setViewportSize({ width: 1200, height: 850 });
        // Resize just the composer, as happens when the workbench takes
        // more space. The model and source stay in the accessible name.
        const composer = page.locator(".card").filter({ has: api });
        for (const [width, mode] of [["40rem", "full"], ["30rem", "model"], ["22rem", "icon"], ["40rem", "full"]]) {
            await composer.evaluate((node, width) => { node.style.width = width; }, width);
            assert.equal(await api.locator(".provider").isVisible(), mode === "full");
            assert.equal(await api.locator(".name").isVisible(), mode !== "icon");
            assert.equal(await api.locator(".arrow").isVisible(), mode !== "icon");
            assert.equal(await api.locator(".chip").isVisible(), mode === "icon");
            assert.equal(await api.getAttribute("title"), "OpenAI API · gpt-5.4");
            if (process.env.SHOT) await composer.screenshot({ path: join(process.env.SHOT, "composer-" + mode + ".png") });
        }
        await composer.evaluate(node => node.style.removeProperty("width"));
        await api.click();
        await button("Use default").waitFor();
        await picker.getByRole("group", { name: "ChatGPT plan" }).getByText("gpt-5.4-mini", { exact: true }).waitFor();
        await capture(page, "sources-desktop");
        await button("Use default").click();
        await plan.waitFor();
    });
});

test("reloading a local plan pin loads its context budget before the first turn without opening the picker", { timeout: 45000 }, async () => {
    const registry = createRegistry({ HUB_MODEL: "compatible:test", COMPATIBLE_BASE_URL: "http://localhost:1/v1" });
    await withStudio({ hub: { registry } }, async ({ newPage, origin }) => {
        const page = await newPage();
        await page.goto(origin, { waitUntil: "domcontentloaded" });
        await page.getByLabel("Message", { exact: true }).waitFor();
        await page.evaluate(() => {
            const name = localStorage.getItem("agex-studio-current");
            if (!name) throw new Error("Missing local session");
            const helperUrl = location.origin + "/fixture";
            localStorage.setItem("agex-studio-settings", JSON.stringify({
                accessMode: "custom", baseUrl: location.origin + "/default", endpointModel: "default",
                helperUrl, chatgptModel: "gpt-test", vision: false, foldBudget: 150000,
            }));
            localStorage.setItem("agex-studio-helper-keys", JSON.stringify({ [helperUrl]: "fixture" }));
            localStorage.setItem("agex-studio-model:" + name, "chatgpt:gpt-test");
        });
        const listing = Promise.withResolvers();
        const requests = [];
        await page.route("**/fixture/v1/models", async route => {
            await listing.promise;
            requests.push("models");
            await route.fulfill({ json: { models: [
                { slug: "gpt-test", visibility: "list", context_window: 32000, input_modalities: ["text", "image"] },
            ] } });
        });
        await page.route("**/fixture/v1/responses", route => {
            requests.push(route.request().postDataJSON().model);
            const events = [
                { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "demo" } },
                { type: "response.output_text.delta", item_id: "demo", delta: "From the plan", output_index: 0, content_index: 0, sequence_number: 0 },
                { type: "response.output_item.done", output_index: 0, item: { type: "message", id: "demo" } },
                { type: "response.completed", response: { id: "demo", status: "completed", usage: { input_tokens: 100, output_tokens: 3 } } },
            ];
            return route.fulfill({ contentType: "text/event-stream", body: events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") });
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "Model: gpt-test via ChatGPT plan" }).waitFor();
        await page.getByLabel("Message", { exact: true }).fill("Check the pin");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        listing.resolve();
        await page.getByText("From the plan", { exact: true }).waitFor();
        assert.deepEqual(requests.slice(0, 2), ["models", "gpt-test"]);
        await page.getByRole("button", { name: /Context: .* of 24k tokens/ }).waitFor();
    });
});
