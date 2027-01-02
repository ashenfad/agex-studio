import { describe, expect, it, vi } from "vitest";
import { HAND_OFF, configOf, endWords, phonicChannel, phonicReader, resumable } from "./phonic-channel.js";

/** A reader with fake timers, the events it emitted, and its hooks' calls. */
function readerFor() {
    vi.useFakeTimers();
    /** @type {import("./calls.js").ChannelEvent[]} */
    const events = [];
    const hooks = { audio: vi.fn(), interrupted: vi.fn(), handOff: vi.fn(), quiet: vi.fn() };
    const read = phonicReader((event) => events.push(event), hooks);
    return { read, events, hooks };
}

describe("Phonic's messages as the call's events", () => {
    it("reads the person's words as they come, settled once they stop and a hand-off comes", () => {
        const { read, events, hooks } = readerFor();
        read({ type: "user_started_speaking" });
        for (const text of ["Can", "you", "make", "it"]) read({ type: "input_text", language: "en", text });
        read({ type: "user_finished_speaking" });
        // the last word can come just after Phonic says they stopped
        read({ type: "input_text", language: "en", text: "blue?" });
        read({ type: "tool_call", tool_call_id: "t1", tool_name: "hand_off", parameters: { request: "Make it blue." } });
        expect(events).toEqual([
            { type: "speaking", who: "you", speaking: true },
            { type: "you", delta: "Can" },
            { type: "you", delta: " you" },
            { type: "you", delta: " make" },
            { type: "you", delta: " it" },
            { type: "you", delta: " blue?" },
            { type: "you-done", text: "Can you make it blue?" },
            { type: "speaking", who: "you", speaking: false },
            { type: "hand-off", id: "t1" },
        ]);
        expect(hooks.handOff).toHaveBeenCalledWith("t1", "Make it blue.");
        vi.useRealTimers();
    });

    it("settles the person's words shortly after they stop, with no hand-off", () => {
        const { read, events } = readerFor();
        read({ type: "user_started_speaking" });
        read({ type: "input_text", text: "Hello." });
        read({ type: "user_finished_speaking" });
        expect(events.some((e) => e.type === "you-done")).toBe(false);
        vi.advanceTimersByTime(500);
        expect(events.at(-2)).toEqual({ type: "you-done", text: "Hello." });
        vi.useRealTimers();
    });

    it("reads the voice's words with its audio, ended with its turn or cut when spoken over", () => {
        const { read, events, hooks } = readerFor();
        read({ type: "assistant_started_speaking" });
        read({ type: "audio_chunk", audio: "AAAA", text: "Got " });
        read({ type: "audio_chunk", audio: "AAAA", text: "it." });
        read({ type: "audio_chunk", audio: "AAAA", text: "" });
        read({ type: "assistant_finished_speaking" });
        read({ type: "assistant_started_speaking" });
        read({ type: "audio_chunk", audio: "AAAA", text: "All " });
        read({ type: "interrupted_response", text: "All " });
        expect(events).toEqual([
            { type: "speaking", who: "persona", speaking: true },
            { type: "persona", delta: "Got " },
            { type: "persona", delta: "it." },
            { type: "persona-done", cut: false },
            { type: "speaking", who: "persona", speaking: false },
            { type: "speaking", who: "persona", speaking: true },
            { type: "persona", delta: "All " },
            { type: "persona-done", cut: true },
            { type: "speaking", who: "persona", speaking: false },
        ]);
        expect(hooks.audio).toHaveBeenCalledTimes(4);
        expect(hooks.interrupted).toHaveBeenCalledTimes(1);
        expect(hooks.quiet).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it("tells the channel when the voice ends the call", () => {
        const { read, events } = readerFor();
        const ended = vi.fn();
        const withEnd = phonicReader((event) => events.push(event), { ended });
        withEnd({ type: "assistant_ended_conversation" });
        read({ type: "assistant_ended_conversation" });
        expect(ended).toHaveBeenCalledTimes(1);
        expect(events).toEqual([]);
        vi.useRealTimers();
    });

    it("takes only its own tool's calls as hand-offs", () => {
        const { read, events, hooks } = readerFor();
        read({ type: "tool_call", tool_call_id: "x", tool_name: "something_else", parameters: {} });
        expect(events).toEqual([]);
        expect(hooks.handOff).not.toHaveBeenCalled();
        vi.useRealTimers();
    });
});

describe("a Phonic call's setup", () => {
    it("asks for the audio the page sends and plays, the voice, and the one tool", () => {
        const config = configOf({ voice: "grant" });
        expect(config).toMatchObject({ type: "config", voice_id: "grant", input_format: "pcm_16000", output_format: "pcm_24000", tools: [HAND_OFF] });
        expect(config.system_prompt).toMatch(/^You are Grant, the voice of agex studio/);
        expect("model" in config).toBe(false);
        expect(configOf({ voice: "grant", model: "phonic-1" }).model).toBe("phonic-1");
        // the hand-off runs in the background and is announced once, before it
        expect(HAND_OFF).toMatchObject({ execution_mode: "async", require_speech_before_tool_call: true, forbid_speech_after_tool_call: true });
    });

    it("says why a call ended, and which ends can be resumed", () => {
        expect(endWords(1000, "")).toBe("The call ended.");
        expect(endWords(4506, "")).toMatch(/no audio reached Phonic/);
        expect(endWords(4302, "voice_id: unknown")).toBe("Phonic refused the call's settings: voice_id: unknown");
        expect(endWords(1006, "")).toBe("The connection was lost.");
        expect(resumable(1006, "")).toBe(true);
        expect(resumable(1012, "")).toBe(true);
        expect(resumable(1001, "restarting")).toBe(true);
        expect(resumable(1001, "")).toBe(false);
        expect(resumable(1000, "")).toBe(false);
    });
});

vi.mock("./pcm-audio.js", () => ({
    playback: () => ({ resume() {}, busy: () => false, close() {} }),
    startCapture: async () => ({ stop() {} }),
    base64Of: () => "",
}));

it("acknowledges each Phonic tool immediately and never queues a quiet close across reconnect", async () => {
    vi.useFakeTimers();
    const sent = /** @type {any[]} */ ([]);
    class Socket extends EventTarget {
        readyState = WebSocket.OPEN;
        send(/** @type {string} */ data) {
            sent.push(JSON.parse(data));
        }
        close() {}
        receive(/** @type {object} */ data) {
            this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
        }
    }
    const sockets = [new Socket(), new Socket()];
    let next = 0;
    const channel = phonicChannel({
        mint: async () => "token",
        getUserMedia: async () => /** @type {any} */ ({ getTracks: () => [] }),
        socket: () => /** @type {any} */ (sockets[next++]),
    });
    try {
        const connecting = channel.connect();
        await vi.advanceTimersByTimeAsync(0);
        const [first, resumed] = sockets;
        first.receive({ type: "conversation_created", conversation_id: "conv" });
        first.receive({ type: "ready_to_start_conversation" });
        await connecting;
        for (const id of ["a", "b", "c"]) {
            first.receive({ type: "tool_call", tool_name: "hand_off", tool_call_id: id, parameters: { request: "Request " + id } });
        }
        expect(sent.map(m => [m.type, m.tool_call_id])).toEqual([
            ["tool_call_output", "a"],
            ["tool_call_output", "b"],
            ["tool_call_output", "c"],
        ]);
        await channel.note("settled", "", "a");
        first.dispatchEvent(Object.assign(new Event("close"), { code: 1006 }));
        await channel.note("settled", "", "b");
        await vi.advanceTimersByTimeAsync(500);
        resumed.receive({ type: "conversation_reconnected" });
        await vi.advanceTimersByTimeAsync(HAND_OFF.tool_call_output_timeout_ms + 10_000);
        expect(sent).toHaveLength(3);
        await channel.note("answer", "It ticks.", "c");
        expect(sent.filter(m => m.type === "generate_reply")).toEqual([
            expect.objectContaining({ system_message: expect.stringContaining('the request "Request c": It ticks.') }),
        ]);
    } finally {
        await channel.disconnect();
        vi.useRealTimers();
    }
});
