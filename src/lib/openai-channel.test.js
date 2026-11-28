import { afterEach, describe, expect, it, vi } from "vitest";
import {
    DEFAULT_MODEL,
    HAND_OFF,
    OpenAIError,
    checkOpenAI,
    fromOpenAI,
    frontInstructions,
    mintSecret,
    noteItems,
    openaiChannel,
    sessionConfig,
    startFailure,
} from "./openai-channel.js";

afterEach(() => {
    vi.useRealTimers();
});

/** A stand-in for the call's data channel: what was sent, and events played by the test. */
function fakeDataChannel() {
    /** @type {Record<string, ((event: any) => void)[]>} */
    const listeners = {};
    /** @type {any[]} */
    const sent = [];
    return {
        readyState: "connecting",
        sent,
        addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ fn) {
            (listeners[type] ??= []).push(fn);
        },
        send: (/** @type {string} */ data) => void sent.push(JSON.parse(data)),
        close: vi.fn(),
        /** @param {string} type @param {any} [event] */
        fire(type, event = {}) {
            for (const fn of listeners[type] ?? []) fn(event);
        },
        open() {
            this.readyState = "open";
            this.fire("open");
        },
        /** @param {any} event */
        message(event) {
            this.fire("message", { data: JSON.stringify(event) });
        },
        /** What was sent, by type. @param {string} type */
        of(type) {
            return sent.filter((e) => e.type === type);
        },
    };
}

/** A call on stand-ins: the microphone, the peer connection, and OpenAI's two endpoints. */
function setup({ secret = () => Response.json({ value: "ek_1" }), answer = () => new Response("v=answer", { status: 201 }) } = {}) {
    const dc = fakeDataChannel();
    const track = { enabled: true, stop: vi.fn() };
    const mic = { getTracks: () => [track], getAudioTracks: () => [track] };
    const pc = {
        /** @type {((event: any) => void) | null} */
        ontrack: null,
        connectionState: "new",
        addTrack: vi.fn(),
        createDataChannel: vi.fn(() => dc),
        createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=offer" })),
        setLocalDescription: vi.fn(async () => {}),
        setRemoteDescription: vi.fn(async () => {}),
        addEventListener: vi.fn(),
        close: vi.fn(),
    };
    const fetch = vi.fn(async (/** @type {string} */ url) => (url.endsWith("/client_secrets") ? secret() : answer()));
    const getUserMedia = vi.fn(async () => /** @type {any} */ (mic));
    const channel = openaiChannel({ key: "sk-test", voice: "cedar", fetch: /** @type {any} */ (fetch), getUserMedia, peer: () => /** @type {any} */ (pc) });
    /** @type {any[]} */
    const heard = [];
    channel.listen((event) => heard.push(event));
    /** Connects, its data channel opening once the answer is in. */
    const connected = async () => {
        const connecting = channel.connect();
        await vi.waitFor(() => expect(pc.setRemoteDescription).toHaveBeenCalled());
        dc.open();
        await connecting;
    };
    return { channel, dc, pc, mic, track, fetch, getUserMedia, heard, connected };
}

describe("an OpenAI Realtime call", () => {
    it("asks for the microphone, mints a short-lived key, and connects on it alone", async () => {
        const { channel, fetch, getUserMedia, pc, dc, heard, connected } = setup();
        expect(channel.hasFace).toBe(false);
        expect(channel.name).toBe("Cedar");
        await connected();
        expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
        const [mintUrl, mint] = fetch.mock.calls[0];
        expect(mintUrl).toBe("https://api.openai.com/v1/realtime/client_secrets");
        expect(mint.headers.Authorization).toBe("Bearer sk-test");
        expect(JSON.parse(mint.body).session).toEqual(sessionConfig({ model: DEFAULT_MODEL, voice: "cedar" }));
        const [callUrl, call] = fetch.mock.calls[1];
        expect(callUrl).toBe("https://api.openai.com/v1/realtime/calls");
        expect(call).toMatchObject({ method: "POST", body: "v=offer", headers: { Authorization: "Bearer ek_1", "Content-Type": "application/sdp" } });
        expect(pc.createDataChannel).toHaveBeenCalledWith("oai-events");
        expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "v=answer" });
        expect(heard).toEqual([{ type: "connected" }]);
        dc.message({ type: "session.created" });
        expect(heard.at(-1)).toEqual({ type: "ready" });
    });

    it("mints nothing when the browser refuses the microphone", async () => {
        const { channel, fetch, getUserMedia } = setup();
        getUserMedia.mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
        const failed = await channel.connect().catch((e) => e);
        expect(fetch).not.toHaveBeenCalled();
        expect(channel.explain(failed)).toMatch(/didn't allow the microphone/);
    });

    it("says why OpenAI wouldn't take the call", async () => {
        const refused = setup({ answer: () => Response.json({ error: { message: "bad offer" } }, { status: 400 }) });
        const failed = await refused.channel.connect().catch((e) => e);
        expect(failed).toBeInstanceOf(OpenAIError);
        expect(refused.channel.explain(failed)).toBe("OpenAI refused the call (400): bad offer");
    });

    it("tells its listeners what was said, and the persona's hand-offs", async () => {
        const { dc, heard, connected } = setup();
        await connected();
        heard.length = 0;
        dc.message({ type: "input_audio_buffer.speech_started" });
        dc.message({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "A clock" });
        dc.message({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "A clock, please." });
        dc.message({ type: "response.output_audio_transcript.delta", delta: "On it." });
        dc.message({ type: "response.function_call_arguments.done", name: HAND_OFF, call_id: "call_1", arguments: "{}" });
        dc.message({ type: "response.function_call_arguments.done", name: "something_else", call_id: "call_2", arguments: "{}" });
        dc.message({ type: "response.output_audio_transcript.done" });
        expect(heard).toEqual([
            { type: "speaking", who: "you", speaking: true },
            { type: "you", delta: "A clock" },
            { type: "you-done", text: "A clock, please.", id: "i1" },
            { type: "persona", delta: "On it." },
            { type: "hand-off", id: "call_1" },
            { type: "persona-done", cut: false },
        ]);
    });

    it("answers a hand-off on its call, and asks for a reply at the next opening", async () => {
        const { channel, dc, connected } = setup();
        await connected();
        // the person is speaking: the reply waits
        dc.message({ type: "input_audio_buffer.speech_started" });
        await channel.note("answer", "The clock is ready.", "call_1");
        expect(dc.of("conversation.item.create").map((e) => e.item)).toEqual([{ type: "function_call_output", call_id: "call_1", output: "The clock is ready." }]);
        expect(dc.of("response.create")).toHaveLength(0);
        // their words start a reply of their own, and ours follows it
        dc.message({ type: "input_audio_buffer.speech_stopped" });
        dc.message({ type: "response.created" });
        expect(dc.of("response.create")).toHaveLength(0);
        dc.message({ type: "response.done", response: { status: "completed" } });
        expect(dc.of("response.create")).toHaveLength(1);
    });

    it("asks for a reply itself when the person's words start none", async () => {
        const { channel, dc, connected } = setup();
        await connected();
        // the wait for a reply the person's words start, in fake time
        vi.useFakeTimers();
        dc.message({ type: "input_audio_buffer.speech_started" });
        await channel.note("tell", "The build is done.");
        dc.message({ type: "input_audio_buffer.speech_stopped" });
        expect(dc.of("response.create")).toHaveLength(0);
        vi.advanceTimersByTime(2000);
        expect(dc.of("response.create")).toHaveLength(1);
    });

    it("asks for one reply at a time", async () => {
        const { channel, dc, connected } = setup();
        await connected();
        await channel.respond("Greet the person.");
        await channel.note("instruct", "Tell them the recap.");
        expect(dc.of("response.create")).toHaveLength(1);
        dc.message({ type: "response.created" });
        dc.message({ type: "response.done", response: { status: "completed" } });
        expect(dc.of("response.create")).toHaveLength(2);
    });

    it("tells quiet notes without asking for a reply", async () => {
        const { channel, dc, connected } = setup();
        await connected();
        await channel.note("context", "The person stepped away.");
        await channel.note("progress", "The builder is writing the page.", "call_1");
        expect(dc.of("response.create")).toHaveLength(0);
        expect(dc.of("conversation.item.create").map((e) => e.item.content[0].text)).toEqual([
            "Note from the studio: The person stepped away.",
            "Progress on the request you handed off: The builder is writing the page.",
        ]);
    });

    it("mutes the microphone, plays the voice where it's shown, and offers both streams", async () => {
        const { channel, pc, mic, track, connected } = setup();
        await connected();
        expect(await channel.setMuted(true)).toBe(true);
        expect(track.enabled).toBe(false);
        expect(await channel.setMuted(false)).toBe(false);
        expect(track.enabled).toBe(true);
        const audio = /** @type {any} */ ({ srcObject: null });
        channel.show({ video: null, audio });
        const remote = /** @type {any} */ ({ id: "remote" });
        pc.ontrack?.({ streams: [remote] });
        expect(audio.srcObject).toBe(remote);
        expect(channel.streams?.()).toEqual({ you: mic, persona: remote });
    });

    it("hangs up once, stopping the microphone", async () => {
        const { channel, pc, dc, track, heard, connected } = setup();
        await connected();
        await channel.disconnect();
        dc.fire("close");
        expect(pc.close).toHaveBeenCalledOnce();
        expect(track.stop).toHaveBeenCalled();
        expect(heard.filter((e) => e.type === "closed")).toHaveLength(1);
    });
});

describe("OpenAI's terms", () => {
    it("give the persona its instructions, voice, transcription and hand-off tool", () => {
        const config = sessionConfig({ model: "gpt-realtime-2.1", voice: "marin" });
        expect(config).toMatchObject({ type: "realtime", model: "gpt-realtime-2.1", instructions: frontInstructions("Marin"), audio: { output: { voice: "marin" } } });
        expect(config.audio.input.transcription.model).toBeTypeOf("string");
        expect(config.tools.map((tool) => tool.name)).toEqual([HAND_OFF]);
        expect(frontInstructions("Marin")).toMatch(/^You are Marin, the voice of agex studio/);
    });

    it("map the notes to conversation items", () => {
        expect(noteItems("answer", "Done.", "call_1")).toEqual({ items: [{ type: "function_call_output", call_id: "call_1", output: "Done." }], speak: true });
        expect(noteItems("answer", "No session.", null).speak).toBe(true);
        expect(noteItems("tell", "Hi.").items[0]).toMatchObject({ type: "message", role: "system" });
        expect(noteItems("instruct", "Greet.").items[0].content).toEqual([{ type: "input_text", text: "Greet." }]);
        expect(noteItems("context", "x").speak).toBe(false);
    });

    it("map a reply spoken over to one cut short, and ignore the rest", () => {
        expect(fromOpenAI({ type: "response.done", response: { status: "cancelled" } })).toEqual([{ type: "persona-done", cut: true }]);
        expect(fromOpenAI({ type: "response.done", response: { status: "completed" } })).toEqual([]);
        expect(fromOpenAI({ type: "output_audio_buffer.started" })).toEqual([{ type: "speaking", who: "persona", speaking: true }]);
        expect(fromOpenAI({ type: "output_audio_buffer.cleared" })).toEqual([{ type: "speaking", who: "persona", speaking: false }]);
        expect(fromOpenAI({ type: "conversation.item.input_audio_transcription.failed", item_id: "i2" })).toEqual([{ type: "you-done", text: "", id: "i2" }]);
        expect(fromOpenAI({ type: "rate_limits.updated" })).toEqual([]);
    });
});

describe("a key for a call", () => {
    it("is minted for the session, and its value given", async () => {
        const fetch = vi.fn(async () => Response.json({ value: "ek_2" }));
        expect(await mintSecret("sk-x", { type: "realtime" }, /** @type {any} */ (fetch))).toBe("ek_2");
        expect(JSON.parse(String(/** @type {any} */ (fetch.mock.calls[0])[1].body))).toEqual({ expires_after: { anchor: "created_at", seconds: 60 }, session: { type: "realtime" } });
    });

    it("isn't minted without a key, and says why OpenAI refused one", async () => {
        await expect(mintSecret("  ", {})).rejects.toThrow(/no OpenAI key/);
        await expect(mintSecret("sk-x", {}, /** @type {any} */ (async () => Response.json({}, { status: 401 })))).rejects.toThrow(/refused the key/);
        await expect(mintSecret("sk-x", {}, /** @type {any} */ (async () => Response.json({ error: { message: "quota" } }, { status: 429 })))).rejects.toThrow(/out of credit.*quota/);
        await expect(
            mintSecret("sk-x", {}, /** @type {any} */ (async () => Promise.reject(new TypeError("Failed to fetch")))),
        ).rejects.toThrow(/couldn't reach OpenAI/);
    });

    it("checks the settings' key, in words for the person", async () => {
        const ok = await checkOpenAI({ key: "sk-x", model: "gpt-realtime-2.1", voice: "marin" }, /** @type {any} */ (async () => Response.json({ value: "ek_3" })));
        expect(ok).toEqual({ ok: true, text: "OpenAI takes the key, for gpt-realtime-2.1." });
        const bad = await checkOpenAI({ key: "sk-x", model: "m", voice: "marin" }, /** @type {any} */ (async () => Response.json({}, { status: 401 })));
        expect(bad.ok).toBe(false);
    });

    it("words a failed start for the person", () => {
        expect(startFailure(new OpenAIError("No key."))).toBe("No key.");
        expect(startFailure(Object.assign(new Error("x"), { name: "NotFoundError" }))).toBe("No microphone found.");
        expect(startFailure(Object.assign(new Error("x"), { name: "NotReadableError" }))).toMatch(/in use/);
        expect(startFailure(new Error("odd"))).toBe("odd");
    });
});
