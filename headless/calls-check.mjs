// Run after vite build. A voice call about a Hub's session, with a stand-in
// for Phonic: the Hub mints its token, what the person says becomes a
// message, the agent speaks and changes the view, the connection drops while
// it works, the call moves to another session, and both keep their part. Loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { preview } from "vite";
import { ScriptedProvider } from "agex-ts";
import { listenHub } from "./transport/server.mjs";
import { openHubStore } from "./store.mjs";
import { openRuntime } from "./runtime.mjs";

const KEY = "ph_fake_long_lived";
const VOICE = "[via: voice call]";
const step = fields => ({ kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields });
const use = (name, args) => step({ tool_calls: [{ name, args }] });
/** What the agent does next, by what it was last given. */
const red = Promise.withResolvers();
const model = new ScriptedProvider(async sent => {
    const [role, words] = sent.at(-1);
    if (words.startsWith(VOICE) && words.includes("red")) {
        await red.promise;
        return step({ text: "The hands are red now." });
    }
    if (role === "tool") return words.includes("Now showing") ? step({ text: "The clock is in the preview." })
        : words.includes("The voice will tell") ? use("view", { show: "split" }) : step({ text: "Answered: " + words });
    return words.startsWith(VOICE) && words.includes("clock") ? use("say", { text: "Your clock is ready." }) : step({ text: "Answer to " + words.split("\n").at(-1) });
});
const runner = { worker: { target: "browser", factory() { throw new Error("Unexpected worker"); } } };
const minted = [];
const phonic = async (url, init) => {
    minted.push([String(url), init.headers.authorization]);
    return Response.json({ session_token: "short-lived-" + minted.length });
};
const resources = new AsyncDisposableStack();
const errors = [];
let page;
try {
    const root = await mkdtemp(join(tmpdir(), "calls-check-"));
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const vite = await preview({ preview: { port: 0, host: "127.0.0.1" }, logLevel: "error" });
    resources.defer(() => vite.close());
    const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
    const storage = await openHubStore(join(root, "desk"), { init: true, name: "Desk" });
    resources.defer(() => storage.close());
    const runtime = await openRuntime({ ...storage, model, runner, phonicKey: KEY, fetch: phonic });
    resources.defer(() => runtime.close());
    const token = crypto.randomUUID();
    let server = await listenHub({ origin, token, serve: port => runtime.serve(port) });
    let serving = true;
    resources.defer(() => serving && server.close());
    const browser = await chromium.launch({ chromiumSandbox: true, executablePath: process.env.CHROME });
    resources.defer(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, colorScheme: "dark" });
    // A microphone that needs no device, nor the system's permission for one.
    await context.addInitScript(() => {
        navigator.mediaDevices.getUserMedia = async () => {
            const audio = new AudioContext();
            const [tone, out] = [audio.createOscillator(), audio.createMediaStreamDestination()];
            tone.connect(out);
            tone.start();
            return out.stream;
        };
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://**/*", route => route.abort());

    /** Phonic's end of the call. */
    const voice = { url: "", heard: [], audio: 0, send: () => {} };
    await page.routeWebSocket(/^wss:\/\/api\.phonic\.ai\//, ws => {
        voice.url = ws.url();
        voice.send = message => ws.send(JSON.stringify(message));
        ws.onMessage(data => {
            const message = JSON.parse(data);
            if (message.type === "audio_chunk") return void voice.audio++;
            voice.heard.push(message);
            if (message.type === "config") {
                voice.send({ type: "conversation_created", conversation_id: "conv-1" });
                voice.send({ type: "ready_to_start_conversation" });
            }
            if (message.type === "generate_reply") say("Okay.");
        });
    });
    function say(text) {
        voice.send({ type: "assistant_started_speaking" });
        voice.send({ type: "audio_chunk", text, audio: "" });
        voice.send({ type: "assistant_finished_speaking" });
    }
    let handed = 0;
    function ask(text) {
        voice.send({ type: "user_started_speaking" });
        voice.send({ type: "input_text", text });
        voice.send({ type: "user_finished_speaking" });
        voice.send({ type: "tool_call", tool_name: "hand_off", tool_call_id: "h" + ++handed, parameters: { request: text } });
        say("I'll get the builder on it.");
    }
    /** Waits for what the page tells the voice. */
    async function told(type, words) {
        const end = Date.now() + 15000;
        const found = () => voice.heard.find(message => message.type === type && String(message.system_message).includes(words));
        while (!found()) {
            assert.ok(Date.now() < end, `the voice wasn't told “${words}”: ${JSON.stringify(voice.heard.slice(-6))}`);
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return found().system_message;
    }
    const button = name => page.getByRole("button", { name, exact: true });
    const shot = async name => { if (process.env.SHOT) await page.screenshot({ path: join(process.env.SHOT, name + ".png") }); };
    const message = page.getByLabel("Message", { exact: true });

    await page.goto(origin + "/hub/", { waitUntil: "domcontentloaded" });
    async function connect() {
        await page.getByText("Use a Hub on this computer").click();
        await page.getByLabel("Hub URL").fill(server.url);
        await page.getByLabel("Token").fill(token);
        await button("Connect").click();
    }
    await connect();
    await button("+ New session").click();
    await message.fill("Plan a clock");
    await button("Send").click();
    await page.getByText("Answer to Plan a clock").waitFor();

    // Off until it's asked for, and tried from the settings.
    assert.equal(await button("Start a call about this session").count(), 0);
    await button("Settings").click();
    await page.getByRole("tab", { name: "Calls" }).click();
    await page.getByRole("switch", { name: "Enable calls" }).check();
    await page.getByLabel("Voice").selectOption("grant");
    await button("Test connection").click();
    await page.getByText("The Hub answers, and Phonic takes its key.").waitFor();
    await shot("settings");
    await page.keyboard.press("Escape");

    // The voice opens on where the session stands.
    await button("Start a call about this session").click();
    const band = page.getByRole("region", { name: "Call with Grant" });
    await band.waitFor();
    await told("generate_reply", "Greet the person");
    await told("add_system_message", "Plan a clock");
    assert.match(voice.url, /session_token=short-lived-2/);
    assert.ok(minted.every(([url, key]) => url.startsWith("https://api.phonic.ai/") && key === "Bearer " + KEY));

    // What's asked goes to the Hub. The agent answers aloud, and shows it.
    const app = page.getByRole("tab", { name: "App", exact: true });
    await button("Hide the app, files and schedules").click();
    await app.waitFor({ state: "hidden" });
    ask("Make the clock blue");
    await told("generate_reply", "Your clock is ready.");
    await page.getByText("The clock is in the preview.").waitFor();
    await app.waitFor();
    await band.getByText("Make the clock blue").waitFor();
    await shot("call");
    const [first] = await runtime.studio.hub.listSessions();
    const prompts = async name => (await runtime.studio.hub.getRuns(name)).map(run => run.messages[0].parts[0].text);
    assert.match((await prompts(first.name)).at(-1), /^\[via: voice call\]\n(?:.*\n)*Person: Make the clock blue\nVoice: I'll get the builder on it\.$/);

    // Typed words are told quietly.
    await message.fill("With roman numerals");
    await button("Send").click();
    await told("add_system_message", "With roman numerals");

    // The connection drops while the agent works. The call goes on, and is
    // told how it ended once it's back.
    ask("Make the hands red");
    await page.locator(".bubble").getByText("Make the hands red").waitFor();
    serving = false;
    await server.close();
    red.resolve();
    for (let tries = 0; (await runtime.studio.hub.getRuns(first.name)).at(-1).status !== "completed" && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(!voice.heard.some(({ system_message }) => String(system_message).includes("The hands are red")));
    server = await listenHub({ origin, token, serve: port => runtime.serve(port) });
    serving = true;
    await button("Settings").click();
    await page.getByRole("tab", { name: "Hub" }).click();
    await connect();
    await told("generate_reply", "The hands are red now.");
    await shot("back");
    await page.keyboard.press("Escape");
    await band.waitFor();

    // Held while another session shows, until it moves there.
    await button("+ New session").click();
    await page.locator("nav").getByRole("img", { name: "Call on hold" }).waitFor();
    await told("add_system_message", "stepped away");
    await shot("held");
    await button("Move here").click();
    await told("add_system_message", "moved the call to another session");
    await page.locator("nav li.current").getByRole("img", { name: "On a call with Grant" }).waitFor();
    ask("Draw a tram");
    await page.getByText("Answer to Voice: I'll get the builder on it.").waitFor();
    await told("generate_reply", "Answer to");

    await page.setViewportSize({ width: 390, height: 780 });
    await shot("phone");
    await page.setViewportSize({ width: 1200, height: 800 });
    const sent = voice.audio;
    assert.ok(sent > 0, "the microphone was never sent");
    await button("Hang up").click();
    await band.waitFor({ state: "detached" });
    await button("Start a call about this session").waitFor();

    // Each session keeps its part, and the next call's voice hears of it.
    const second = (await runtime.studio.hub.listSessions()).find(s => s.name !== first.name);
    const kept = async name => {
        const plane = (await storage.store.resolve(name)).plane("studio");
        const id = await plane.get("calls/last");
        return id && plane.get("calls/" + id);
    };
    for (let tries = 0; !await kept(second.name) && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    const [before, after] = [await kept(first.name), await kept(second.name)];
    assert.equal(before.movedTo, second.name);
    assert.ok(before.lines.some(line => line.who === "you" && line.text === "Make the clock blue"));
    assert.equal(after.ended, "You hung up.");
    assert.equal(after.movedFrom, first.name);
    assert.ok(after.lines.some(line => line.text === "Draw a tram") && !after.lines.some(line => line.text === "Make the clock blue"));

    // The key never left the Hub.
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    assert.ok(!stored.includes(KEY) && !stored.includes("short-lived") && !voice.url.includes(KEY));
    assert.deepEqual(errors, []);
    console.log("calls-check: passed");
} catch (error) {
    if (process.env.SHOT && page) await page.screenshot({ path: join(process.env.SHOT, "failed.png") }).catch(() => {});
    console.error(errors);
    throw error;
} finally {
    await resources.disposeAsync();
}
