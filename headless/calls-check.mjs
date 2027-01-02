// A voice call about a Hub's session, with a stand-in
// for Phonic: the Hub mints its token, what the person says becomes a
// message, the agent speaks and changes the view, the connection drops while
// it works, the call moves to another session, and both keep their part. Then
// one with GPT-Live, over WebRTC with another page as OpenAI, and one Nuance
// is asked for with the token the Hub got. Loopback only. SHOT=dir keeps screenshots.
import assert from "node:assert/strict";
import { ScriptedProvider } from "agex-ts";
import { step, use } from "./check/scripted.mjs";
import { goTo, shot as shotOf, withStudio } from "./check/studio.mjs";

const KEY = "ph_fake_long_lived";
const [OPENAI, NUANCE] = ["sk-fake-long-lived", "nk_fake_long_lived"];
const VOICE = "[via: voice call]";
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
const minted = [];
/** Whether Phonic lists its voices. */
let listed = false;
/** The page that plays OpenAI. */
let openai;
const offers = [];
const services = async (url, init) => {
    if (String(url).startsWith("https://api.nuancelabs.ai/")) {
        assert.equal(init.headers.authorization, "Bearer " + NUANCE);
        return Response.json({ token: "nuance-short-lived" });
    }
    if (String(url).startsWith("https://api.openai.com/")) {
        assert.equal(init.headers.Authorization, "Bearer " + OPENAI);
        const { session, transport } = JSON.parse(init.body);
        if (!transport.sdp.includes("m=audio")) return Response.json({ error: { code: "invalid_offer" } }, { status: 400 });
        offers.push(session);
        return Response.json({ session: { id: "live_1" }, transport: { sdp: await openai.evaluate(answerCall, transport.sdp) } });
    }
    if (String(url).endsWith("/v1/voices")) {
        assert.equal(init.headers.authorization, "Bearer " + KEY);
        if (!listed) return Response.json({}, { status: 500 });
        return Response.json({ voices: [
            { id: "sabrina", name: "Sabrina", description: null, audio_url: "https://signed.invalid" },
            { id: "grant", name: "Grant", description: "Chill, Casual, Friendly", audio_url: "https://signed.invalid" },
            { id: "ours", name: "Our own voice", description: null, audio_url: "https://signed.invalid" },
        ] });
    }
    minted.push([String(url), init.headers.authorization]);
    return Response.json({ session_token: "short-lived-" + minted.length });
};
/** In OpenAI's page: takes the call, and keeps what it is sent. */
async function answerCall(offer) {
    const peer = window.peer = new RTCPeerConnection();
    window.heard = [];
    peer.addTransceiver("audio");
    peer.ondatachannel = ({ channel }) => {
        window.channel = channel;
        window.send = event => channel.send(JSON.stringify(event));
        channel.onmessage = ({ data }) => {
            const event = JSON.parse(data);
            window.heard.push(event);
            if (event.type === "session.close") window.send({ type: "session.closed", reason: "close_requested" });
        };
        channel.onopen = async () => {
            // Chromium may say so a moment early, and loses what's sent till it is.
            const isOpen = async () => [...(await peer.getStats()).values()].some(({ type, state }) => type === "data-channel" && state === "open");
            while (!await isOpen()) await new Promise(resolve => setTimeout(resolve, 10));
            window.send({ type: "session.started" });
        };
    };
    await peer.setRemoteDescription({ type: "offer", sdp: offer });
    await peer.setLocalDescription(await peer.createAnswer());
    if (peer.iceGatheringState !== "complete") await new Promise(resolve => {
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === "complete") resolve(); };
    });
    return peer.localDescription.sdp;
}

/** In OpenAI's page: how far the call's connection got. */
async function connection() {
    if (!window.peer) return "no call was offered";
    const { iceGatheringState: gathering, iceConnectionState: ice, connectionState: connected } = window.peer;
    const stats = [...(await window.peer.getStats()).values()];
    return {
        gathering, ice, connected, events: window.channel?.readyState ?? "none",
        candidates: stats.filter(({ type }) => /-candidate$/.test(type)).map(({ type, candidateType, protocol }) => [type, candidateType, protocol].join(" ")),
        pairs: stats.filter(({ type }) => type === "candidate-pair").map(({ state, requestsSent, responsesReceived }) => `${state}, ${requestsSent} asked, ${responsesReceived} answered`),
        heard: window.heard.map(({ type }) => type),
    };
}

const hub = { phonicKey: KEY, openaiKey: OPENAI, nuanceKey: NUANCE, fetch: services };
// Sound goes nowhere, on a clock of the browser's own: the computer's can
// stall while other checks run, and the microphone with it.
await withStudio({ model, hub, args: ["--disable-audio-output"] }, async ({ origin, storage, runtime, newPage, open, connect: connectPage, listen, hangUp }) => {
    // A microphone that needs no device, nor the system's permission for one.
    // The browser's is granted, as in any call: without it, the two ends of
    // the GPT-Live call are given names for their addresses in place of the
    // addresses, to be looked up on the network.
    const microphone = async context => {
        await context.grantPermissions(["microphone"]);
        await context.addInitScript(() => {
            navigator.mediaDevices.getUserMedia = async () => {
                const audio = new AudioContext();
                const [tone, out] = [audio.createOscillator(), audio.createMediaStreamDestination()];
                tone.connect(out);
                tone.start();
                return out.stream;
            };
        });
    };
    const page = await newPage({
        viewport: { width: 1200, height: 800 },
        async before(context) {
            await microphone(context);
            // Before Studio's page, which stays in front.
            openai = await context.newPage();
        },
    });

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
    const shot = name => shotOf(page, name);
    const message = page.getByLabel("Message", { exact: true });

    const connect = () => connectPage(page);
    await open(page);
    await button("+ New session").click();
    await message.fill("Plan a clock");
    await button("Send").click();
    await page.getByText("Answer to Plan a clock").waitFor();

    // The button is there for the Hub's keys, its service and voice beside it.
    async function choose(service) {
        await button("Call options").click();
        await page.getByRole("radio", { name: service }).check();
    }
    await choose("Phonic");
    // Its standard voices, while it lists none.
    await page.getByText("Phonic’s list couldn’t be loaded").waitFor();
    assert.equal(await page.getByLabel("Voice").locator("option").count(), 39);
    listed = true;
    await page.getByRole("radio", { name: "OpenAI GPT-Live" }).check();
    await page.getByLabel("Voice").locator('optgroup[label="Spanish"]').waitFor({ state: "attached" });
    await page.getByRole("radio", { name: "Phonic" }).check();
    await page.getByLabel("Voice").locator("option", { hasText: "Our own voice" }).waitFor({ state: "attached" });
    assert.deepEqual(await page.getByLabel("Voice").locator("option").allTextContents(), ["Sabrina", "Grant", "Our own voice"]);
    await page.getByLabel("Voice").selectOption("grant");
    await page.getByText("Chill, Casual, Friendly").waitFor();
    await shot("options");
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Call options" }).waitFor({ state: "detached" });

    // The voice opens on where the session stands.
    await button("Start a call about this session").click();
    const band = page.getByRole("region", { name: "Call with Grant" });
    await band.waitFor();
    await told("generate_reply", "Greet the person");
    await told("add_system_message", "Plan a clock");
    assert.match(voice.url, /session_token=short-lived-1/);
    assert.ok(minted.every(([url, key]) => url.startsWith("https://api.phonic.ai/") && key === "Bearer " + KEY));

    // What's asked goes to the Hub. The agent answers aloud, and shows it.
    const app = page.getByRole("tab", { name: "App", exact: true });
    assert.equal(await app.count(), 0, "a session with no app yet showed its side");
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

    // The Hub connection drops while the agent works. Its ordinary reply
    // appears in chat after reconnecting, without prompting speech.
    ask("Make the hands red");
    await page.locator(".bubble").getByText("Make the hands red").waitFor();
    await hangUp();
    red.resolve();
    for (let tries = 0; (await runtime.studio.hub.getRuns(first.name)).at(-1).status !== "completed" && tries < 100; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(!voice.heard.some(({ system_message }) => String(system_message).includes("The hands are red")));
    await listen();
    await button("Settings").click();
    await connect();
    await page.keyboard.press("Escape");
    await band.waitFor();
    await page.getByText("The hands are red now.").waitFor();
    await shot("back");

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
    // Each tool call was already answered once. Neither quiet result nor
    // the reply to the typed request should reach Phonic.
    assert.deepEqual(voice.heard.filter(m => m.type === "tool_call_output").map(m => m.tool_call_id), ["h1", "h2", "h3"]);
    assert.ok(!voice.heard.some(({ system_message }) => /The hands are red|Answer to Voice|Answer to With roman/.test(system_message)));

    // This browser's own sessions show the Hub's call on hold, and the way
    // back to it. Only one on the Hub can take it.
    await goTo(page, /^This browser/);
    const chip = page.getByRole("status").filter({ has: button("Hang up") });
    await chip.getByText("On hold").waitFor();
    await shot("elsewhere");
    assert.equal(await button("Move here").count(), 0);
    assert.equal(await page.locator("nav").getByRole("img", { name: "Call on hold" }).count(), 0);
    await chip.getByRole("button", { name: "Back" }).click();
    await page.locator("nav li.current").getByRole("img", { name: "On a call with Grant" }).waitFor();
    await band.waitFor();

    await page.setViewportSize({ width: 390, height: 780 });
    await shot("phone");
    // Full screen has its controls beside the chat's button, then in the chat's bar.
    await button("Show the app, files and schedules").click();
    await button("Full screen").click();
    const beside = page.locator(".dock");
    await beside.getByRole("button", { name: "Hang up" }).waitFor();
    await shot("phone-full");
    await beside.getByRole("button", { name: /^Show the chat/ }).click();
    await page.locator(".head").getByRole("button", { name: "Hang up" }).waitFor();
    assert.equal(await button("Hang up").count(), 1);
    await shot("phone-full-chat");
    await button("Exit full screen").click();
    await button("Show the chat").click();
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

    // On GPT-Live, whose key the Hub keeps too: the page only has an offer.
    await choose("OpenAI GPT-Live");
    await page.getByLabel("Voice").selectOption("cedar");
    await button("Start a call about this session").click();
    const live = page.getByRole("region", { name: "Call with Cedar" });
    await live.waitFor();
    const heard = words => openai.waitForFunction(words => window.heard?.some(({ content }) => content?.includes(words)), words, { timeout: 15000 })
        .catch(async cause => {
            throw new Error(`GPT-Live never heard “${words}”: ${JSON.stringify(await openai.evaluate(connection), null, 1)}`, { cause });
        });
    await heard("Greet the person");
    await heard("Draw a tram");
    assert.equal(offers.length, 1);
    assert.match(offers[0].instructions, /^You are Cedar/);
    await openai.waitForFunction(async () => [...(await window.peer.getStats()).values()].some(({ type, bytesReceived }) => type === "inbound-rtp" && bytesReceived > 0));
    await openai.evaluate(() => {
        window.send({ type: "session.input_transcript.delta", delta: "Make another clock" });
        window.send({ type: "session.delegation.created", delegation: { id: "d1", target: "client" } });
    });
    await heard("Your clock is ready.");
    assert.ok(await openai.evaluate(() => window.heard.some(({ type, delegation_id, content }) => type === "session.commentary.append" && delegation_id === "d1" && content.includes("Your clock is ready."))));
    await openai.evaluate(() => {
        window.send({ type: "session.input_transcript.delta", delta: "Draw a star" });
        window.send({ type: "session.delegation.created", delegation: { id: "d2", target: "client" } });
    });
    await openai.waitForFunction(() => window.heard.some(event => event.delegation_id === "d2"));
    assert.deepEqual(await openai.evaluate(() => window.heard.filter(event => event.delegation_id === "d2")), [
        { type: "session.thinking.append", delegation_id: "d2", content: "" },
    ]);
    await shot("call-gpt-live");
    await button("Hang up").click();
    await live.waitFor({ state: "detached" });

    // Nuance gets the token the Hub minted. Nobody plays Nuance past that.
    const asked = [];
    await page.route("https://**/*", route => {
        const request = route.request();
        asked.push(JSON.stringify([request.url(), request.headers(), request.postData()]));
        return route.fulfill({ status: 403, json: { detail: "Not here" }, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    });
    await choose("Nuance Live");
    await button("Start a call about this session").click();
    for (let tries = 0; !asked.some(sent => sent.includes("nuance-short-lived")) && tries < 200; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(asked.some(sent => sent.includes("nuance-short-lived")), "Nuance wasn't asked for a call: " + asked.map(sent => JSON.parse(sent)[0]));
    await shot("call-nuance");

    // The keys never left the Hub.
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
    assert.ok(![OPENAI, NUANCE].some(key => stored.includes(key) || asked.join().includes(key)));
    assert.ok(!stored.includes(KEY) && !stored.includes("short-lived") && !voice.url.includes(KEY));

    // Away from the Hub, or before it's back, the button keeps its place.
    await hangUp();
    await page.reload();
    await button("Start a call about this session").waitFor();
    assert.ok(await button("Start a call about this session").isDisabled() && await button("Call options").isDisabled());
    await shot("offline");

    // On this device, it takes a key of its own.
    await goTo(page, /^This browser/);
    await message.waitFor();
    assert.equal(await button("Call options").count(), 0);
    await button("Settings").click();
    await page.getByRole("tab", { name: "Calls" }).click();
    await page.getByLabel("OpenAI API key").fill("sk-mine");
    await shot("local-settings");
    await button("Save changes").click();
    await button("Call options").click();
    await page.getByLabel("Voice").waitFor();
    await shot("local");
    console.log("calls-check: passed");
});
