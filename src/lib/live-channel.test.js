import { afterEach, describe, expect, it, vi } from "vitest";
import {
    LIVE_MODEL,
    LIVE_VOICE,
    LIVE_VOICES,
    LiveError,
    SETTLE_PERSONA_MS,
    SETTLE_YOU_MS,
    checkLive,
    endWords,
    liveChannel,
    liveInstructions,
    liveReader,
    sessionConfig,
    startFailure,
    startSession,
} from "./live-channel.js";
import { PersonaBridge } from "./persona-bridge.js";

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
    };
}

const answered = () => Response.json({ session: { id: "live_1" }, transport: { type: "webrtc", sdp: "v=answer" } }, { status: 201 });

/** A call on stand-ins: the microphone, the peer connection and GPT-Live's session endpoint. */
function setup({ answer = answered } = {}) {
    const dc = fakeDataChannel();
    const track = { enabled: true, stop: vi.fn() };
    const mic = { getTracks: () => [track], getAudioTracks: () => [track] };
    /** @type {Record<string, ((event: any) => void)[]>} */
    const listeners = {};
    const pc = {
        iceGatheringState: "complete",
        connectionState: "new",
        localDescription: { type: "offer", sdp: "v=offer-gathered" },
        addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ fn) {
            (listeners[type] ??= []).push(fn);
        },
        removeEventListener: vi.fn(),
        /** @param {string} type @param {any} event */
        fire(type, event) {
            for (const fn of listeners[type] ?? []) fn(event);
        },
        addTrack: vi.fn(),
        createDataChannel: vi.fn(() => dc),
        createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=offer" })),
        setLocalDescription: vi.fn(async () => {}),
        setRemoteDescription: vi.fn(async () => {}),
        close: vi.fn(),
    };
    const fetch = vi.fn(async (/** @type {string} */ _url, /** @type {any} */ _init) => answer());
    const getUserMedia = vi.fn(async () => /** @type {any} */ (mic));
    const channel = liveChannel({ key: "sk-test", voice: "cedar", fetch: /** @type {any} */ (fetch), getUserMedia, peer: () => /** @type {any} */ (pc) });
    /** @type {any[]} */
    const heard = [];
    channel.listen((event) => heard.push(event));
    /** Connects: the answer set, then GPT-Live's session.started. */
    const connected = async () => {
        const connecting = channel.connect();
        await vi.waitFor(() => expect(pc.setRemoteDescription).toHaveBeenCalled());
        dc.open();
        dc.message({ type: "session.started", session: { id: "live_1" } });
        await connecting;
    };
    return { channel, dc, pc, mic, track, fetch, getUserMedia, heard, connected };
}

describe("a GPT-Live call", () => {
    it("asks for the microphone, then starts the session with the gathered offer and the person's key", async () => {
        const { channel, fetch, getUserMedia, pc, heard, connected } = setup();
        expect(channel.hasFace).toBe(false);
        expect(channel.name).toBe("Cedar");
        await connected();
        expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe("https://api.openai.com/v1/live/sessions");
        expect(init.headers.Authorization).toBe("Bearer sk-test");
        expect(JSON.parse(init.body)).toEqual({ session: sessionConfig({ model: LIVE_MODEL, voice: "cedar" }), transport: { type: "webrtc", sdp: "v=offer-gathered" } });
        expect(pc.createDataChannel).toHaveBeenCalledWith("oai-events");
        expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "v=answer" });
        expect(heard).toEqual([{ type: "connected" }, { type: "ready" }]);
    });

    it("starts nothing when the browser refuses the microphone", async () => {
        const { channel, fetch, getUserMedia } = setup();
        getUserMedia.mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
        const failed = await channel.connect().catch((e) => e);
        expect(fetch).not.toHaveBeenCalled();
        expect(channel.explain(failed)).toMatch(/didn't allow the microphone/);
    });

    it("says why OpenAI wouldn't start it", async () => {
        const refused = setup({ answer: () => Response.json({ error: { message: "no access", code: "model_not_found" } }, { status: 403 }) });
        const failed = await refused.channel.connect().catch((e) => e);
        expect(failed).toBeInstanceOf(LiveError);
        expect(refused.channel.explain(failed)).toBe("Your OpenAI key can't use GPT-Live: no access");
    });

    it("leaves nothing open when a start fails after the microphone opened", async () => {
        const refused = setup({ answer: () => Response.json({ error: { message: "bad key", code: "invalid_api_key" } }, { status: 401 }) });
        await refused.channel.connect().catch(() => {});
        expect(refused.track.stop).toHaveBeenCalled();
        expect(refused.pc.close).toHaveBeenCalled();
        expect(refused.dc.close).toHaveBeenCalled();
        expect(refused.heard).toContainEqual({ type: "closed" });

        const unreachable = setup();
        unreachable.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
        await expect(unreachable.channel.connect()).rejects.toThrow();
        expect(unreachable.track.stop).toHaveBeenCalled();
        expect(unreachable.pc.close).toHaveBeenCalled();
    });

    it("gives up on a session request that doesn't answer in time, leaving nothing open", async () => {
        vi.useFakeTimers();
        const { channel, fetch, track, pc } = setup();
        fetch.mockImplementationOnce(
            (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason))),
        );
        const connecting = channel.connect().catch((e) => e);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        await vi.advanceTimersByTimeAsync(20_000);
        const failed = await connecting;
        expect(failed).toBeInstanceOf(LiveError);
        expect(channel.explain(failed)).toMatch(/didn't answer in time/);
        expect(track.stop).toHaveBeenCalled();
        expect(pc.close).toHaveBeenCalled();
        vi.useRealTimers();
    });

    it("stops the session request when the call is hung up while it waits", async () => {
        const { channel, fetch } = setup();
        /** @type {AbortSignal | undefined} */
        let signal;
        fetch.mockImplementationOnce((_url, init) => {
            signal = init.signal;
            return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
        });
        const connecting = channel.connect().catch((e) => e);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        await channel.disconnect();
        expect(signal?.aborted).toBe(true);
        expect(await connecting).toBeInstanceOf(LiveError);
    });

    it("says the connection was lost when the call drops without GPT-Live's word", async () => {
        const dropped = setup();
        await dropped.connected();
        dropped.dc.fire("close");
        expect(dropped.heard.slice(-2)).toEqual([{ type: "ended", why: "The connection was lost." }, { type: "closed" }]);

        const failed = setup();
        await failed.connected();
        failed.pc.connectionState = "failed";
        failed.pc.fire("connectionstatechange", {});
        expect(failed.heard.slice(-2)).toEqual([{ type: "ended", why: "The connection was lost." }, { type: "closed" }]);
    });

    it("starts no session when the call is hung up while the offer gathers", async () => {
        const { channel, fetch, pc, track } = setup();
        pc.iceGatheringState = "gathering";
        const connecting = channel.connect();
        await vi.waitFor(() => expect(pc.setLocalDescription).toHaveBeenCalled());
        await channel.disconnect();
        pc.iceGatheringState = "complete";
        pc.fire("icegatheringstatechange", {});
        await connecting;
        expect(fetch).not.toHaveBeenCalled();
        expect(track.stop).toHaveBeenCalled();
    });

    it("stops a microphone that opens after the call was hung up", async () => {
        const { channel, getUserMedia, track, fetch } = setup();
        /** @type {(mic: any) => void} */
        let grant = () => {};
        const asked = new Promise((resolve) => (grant = resolve));
        getUserMedia.mockImplementationOnce(() => /** @type {any} */ (asked));
        const connecting = channel.connect();
        await channel.disconnect();
        grant({ getTracks: () => [track], getAudioTracks: () => [track] });
        await connecting;
        expect(track.stop).toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    it("sends the studio's notes as Live appends, and has the persona speak by instruction", async () => {
        const { channel, dc, connected } = setup();
        await connected();
        await channel.note("progress", "Writing the page.", "item_1");
        await channel.note("answer", "The timer is ready.", "item_1");
        await channel.note("context", "The person stepped away.");
        await channel.respond("Greet the person.");
        expect(dc.sent).toEqual([
            { type: "session.thinking.append", delegation_id: "item_1", content: "Writing the page." },
            { type: "session.commentary.append", delegation_id: "item_1", content: "The timer is ready." },
            { type: "session.thinking.append", delegation_id: null, content: "The person stepped away." },
            { type: "session.instructions.append", delegation_id: null, content: "Greet the person." },
        ]);
    });

    it("mutes the microphone, plays the voice where it's shown, and offers both streams", async () => {
        const { channel, pc, mic, track, connected } = setup();
        await connected();
        expect(await channel.setMuted(true)).toBe(true);
        expect(track.enabled).toBe(false);
        const audio = /** @type {any} */ ({ srcObject: null });
        channel.show({ video: null, audio });
        const remote = /** @type {any} */ ({ id: "remote" });
        pc.fire("track", { streams: [remote], track: {} });
        expect(audio.srcObject).toBe(remote);
        expect(channel.streams?.()).toEqual({ you: mic, persona: remote });
    });

    it("hangs up by asking GPT-Live to close, and goes on its last word", async () => {
        const { channel, dc, pc, track, heard, connected } = setup();
        await connected();
        const hanging = channel.disconnect();
        expect(dc.sent.at(-1)).toEqual({ type: "session.close" });
        dc.message({ type: "session.closed", reason: "close_requested", usage: { seconds: 12 } });
        await hanging;
        expect(pc.close).toHaveBeenCalledOnce();
        expect(track.stop).toHaveBeenCalled();
        expect(heard.filter((e) => e.type === "closed")).toHaveLength(1);
        expect(heard).toContainEqual({ type: "ended", why: "You hung up." });
    });

    it("hangs up anyway when GPT-Live's last word doesn't come", async () => {
        const { channel, pc, connected } = setup();
        await connected();
        vi.useFakeTimers();
        const hanging = channel.disconnect();
        await vi.advanceTimersByTimeAsync(3000);
        await hanging;
        expect(pc.close).toHaveBeenCalledOnce();
    });
});

describe("GPT-Live's words", () => {
    /** A reader on fake time, and what it said. */
    function reading() {
        vi.useFakeTimers();
        /** @type {any[]} */
        const out = [];
        const read = liveReader((event) => out.push(event));
        return { read, out };
    }

    it("settle when the speaker pauses", () => {
        const { read, out } = reading();
        read({ type: "session.input_transcript.delta", delta: "A kitchen" });
        read({ type: "session.input_transcript.delta", delta: " timer." });
        vi.advanceTimersByTime(SETTLE_YOU_MS);
        read({ type: "session.output_transcript.delta", delta: "Sure," });
        read({ type: "session.output_transcript.delta", delta: " on it." });
        vi.advanceTimersByTime(SETTLE_PERSONA_MS);
        expect(out).toEqual([
            { type: "speaking", who: "you", speaking: true },
            { type: "you", delta: "A kitchen" },
            { type: "you", delta: " timer." },
            { type: "you-done", text: "A kitchen timer." },
            { type: "speaking", who: "you", speaking: false },
            { type: "speaking", who: "persona", speaking: true },
            { type: "persona", delta: "Sure," },
            { type: "persona", delta: " on it." },
            { type: "persona-done", cut: false },
            { type: "speaking", who: "persona", speaking: false },
        ]);
    });

    it("hand off the client's delegations, and end with GPT-Live's reason", () => {
        const { read, out } = reading();
        read({ type: "session.delegation.created", delegation: { id: "item_1", type: "delegation", target: "client" } });
        read({ type: "session.delegation.created", delegation: { id: "item_2", target: "responses" } });
        read({ type: "session.closed", reason: "content" });
        expect(out).toEqual([
            { type: "hand-off", id: "item_1" },
            { type: "ended", why: "OpenAI's safety filter ended the call." },
        ]);
    });

    it("carry the whole request when the hand-off comes before the person's words settle", async () => {
        vi.useFakeTimers();
        const session = { name: "s1", say: vi.fn(async () => {}), watchTurns: () => () => {} };
        const bridge = new PersonaBridge({ channel: { note: async () => {} }, current: () => /** @type {any} */ (session), replyWait: { startMs: 0, maxMs: 0 } });
        const read = liveReader((event) => bridge.event(event));
        read({ type: "session.input_transcript.delta", delta: "Can you build" });
        // GPT-Live hands off before its transcript of the person is done
        read({ type: "session.delegation.created", delegation: { id: "item_1", target: "client" } });
        read({ type: "session.input_transcript.delta", delta: " me a timer?" });
        expect(session.say).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(SETTLE_YOU_MS);
        expect(session.say).toHaveBeenCalledWith("[via: voice call]\nPerson: Can you build me a timer?");
    });
});

describe("GPT-Live's terms", () => {
    it("give the persona its instructions, by its voice's name, its voice and client delegation", () => {
        expect(sessionConfig({ model: "gpt-live-1.2", voice: "meridian" })).toEqual({
            model: "gpt-live-1.2",
            instructions: liveInstructions("Meridian"),
            audio: { output: { voice: "meridian" } },
            delegation: { type: "client" },
        });
        expect(liveInstructions("Meridian")).toMatch(/^You are Meridian, the voice of agex studio/);
        // OpenAI's template for GPT-Live, and the rule that fixed second requests
        for (const heading of ["Backchannel policy:", "Interruption policy:", "Delegation policy:", "Backend tools:", "Delegate to the backend when:", "Do not delegate when:"]) {
            expect(liveInstructions("Meridian")).toContain(heading);
        }
        expect(liveInstructions("Meridian")).toContain("Each request you hand off is its own task");
    });

    it("start a session, saying why one was refused", async () => {
        const fetch = vi.fn(async () => answered());
        expect(await startSession("sk-x", {}, "v=offer", /** @type {any} */ (fetch))).toEqual({ id: "live_1", answer: "v=answer" });
        await expect(startSession(" ", {}, "v")).rejects.toThrow(/no OpenAI key/);
        await expect(startSession("sk-x", {}, "v", /** @type {any} */ (async () => Response.json({}, { status: 401 })))).rejects.toThrow(/refused the key/);
        await expect(startSession("sk-x", {}, "v", /** @type {any} */ (async () => Promise.reject(new TypeError("Failed"))))).rejects.toThrow(/couldn't reach OpenAI/);
    });

    it("check a key by an empty offer GPT-Live refuses, starting nothing", async () => {
        const invalidOffer = async () => Response.json({ error: { message: "Offer did not have an audio media section.", code: "invalid_offer" } }, { status: 400 });
        expect(await checkLive({ key: "sk-x", model: "gpt-live-1.2", voice: "marin" }, /** @type {any} */ (invalidOffer))).toEqual({
            ok: true,
            text: "OpenAI takes the key, for gpt-live-1.2.",
        });
        const bad = await checkLive({ key: "sk-x", model: "gpt-live-1.2", voice: "marin" }, /** @type {any} */ (async () => Response.json({}, { status: 401 })));
        expect(bad).toEqual({ ok: false, text: "OpenAI refused the key: check it in Settings → Calls." });
    });

    it("word failures and ends for the person", () => {
        expect(startFailure(new LiveError("No key."))).toBe("No key.");
        expect(startFailure(Object.assign(new Error("x"), { name: "NotFoundError" }))).toBe("No microphone found.");
        expect(endWords("expired")).toBe("The call reached its time limit.");
        expect(endWords("something new")).toBe("The call ended.");
    });
});

describe("the voices offered", () => {
    it("each come once, the default first", () => {
        const ids = LIVE_VOICES.flatMap(({ voices }) => voices.map(({ id }) => id));
        expect(ids[0]).toBe(LIVE_VOICE);
        expect(new Set(ids).size).toBe(ids.length);
    });
});
